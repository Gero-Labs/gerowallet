/**
 * The only network calls Payjoin makes, all from the worker: no cookies or credentials, no
 * redirects, no cache, no referrer, a time limit, and a body read in pieces and dropped past its
 * size limit (never `arrayBuffer()` on an unbounded answer).
 */

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export class PayjoinTransportError extends Error {
  constructor(readonly kind: 'timeout' | 'network' | 'tooLarge' | 'status', message: string, readonly status?: number) {
    super(message);
    this.name = 'PayjoinTransportError';
  }
}

export interface LimitedResponse {
  readonly status: number;
  readonly body: Uint8Array;
}

/** Reads at most `maxBytes` of a response body; throws `tooLarge` past it. */
async function readLimited(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new PayjoinTransportError('tooLarge', 'Payjoin answer too large');
  }
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new PayjoinTransportError('tooLarge', 'Payjoin answer too large');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/** One POST (or GET) with the Payjoin fetch rules; `signal` aborts it early (the overall deadline). */
export async function payjoinFetch(
  fetchImpl: FetchLike,
  url: string,
  options: { method: 'POST'; contentType: string; body: Uint8Array; timeoutMs: number; maxBytes: number; signal?: AbortSignal },
): Promise<LimitedResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  const onOuterAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onOuterAbort, { once: true });
  try {
    // OX Agent: [javascript-ssrf] only endpoints parsePayjoinEndpoint accepted or the built-in relays; no credentials, no redirects
    const response = await fetchImpl(url, {
      method: options.method,
      headers: { 'Content-Type': options.contentType },
      body: options.body as BodyInit,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    const body = await readLimited(response, options.maxBytes);
    return { status: response.status, body };
  } catch (error) {
    if (error instanceof PayjoinTransportError) throw error;
    if (controller.signal.aborted) throw new PayjoinTransportError('timeout', 'Payjoin request timed out');
    throw new PayjoinTransportError('network', 'Payjoin request failed');
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onOuterAbort);
  }
}
