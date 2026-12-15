/**
 * Asks Nexus for one page of a wallet's tax data (a vault's or an account's), through gero-backend's
 * Nexus proxy (`VITE_NEXUS_URL` = `<backend>/api/nexus`), which adds the Nexus API key on the
 * server. One wallet is `GET /api/tax/cardano/{stakeAddress}/events`; several, read as one set
 * (moves between them become internal transfers), `POST /api/tax/cardano/events`. Always JSON: the wallet writes
 * the CSV itself from the pages (`taxCsv.ts`).
 *
 * Every answer becomes one of a few outcomes, and Nexus's own text is never passed on:
 * - 200: the page, read strictly (`taxPage.ts`); unreadable is `failed`.
 * - 202: prices not ready (`pending`), with `Retry-After`.
 * - 429: `busy` (`TAX_ORG_CONCURRENCY`, `TAX_READ_BUSY`) or `timeout` (`TAX_READ_TIMEOUT`).
 * - 503 `TAX_CHAIN_NOT_READY`: `chainNotReady`.
 * - 401 `TAX_GRANT_REQUIRED`: `grantRequired`, naming the key stake addresses of the request
 *   with no valid grant (`taxGrants.ts`). gero-backend sent nothing on to Nexus.
 * - 402 (no add-on), 403 (no API key), 404 (switched off, or no such route on the proxy):
 *   `unavailable`. The wallet's ledger is unaffected.
 * - anything else, a network error and 503 `TAX_AUTH_UNAVAILABLE` included: `failed`.
 *
 * A key stake address (`stake1u…`, an account) is read only with a grant for it, sent in one
 * `X-Tax-Grant` header; a script stake address (`stake17…`, a vault) needs none.
 *
 * Nexus serves 4 tax requests at a time per organization, and every wallet shares gero-backend's
 * one key, so a page sends one tax request at a time (`TAX_REQUESTS_IN_FLIGHT`) and a request no
 * longer wanted (another year chosen, the screen left) is aborted, not left to run.
 */
import axios from 'axios';
import { readTaxPage, TaxPageError, type TaxPage } from './taxPage';

export interface TaxQuery {
  /** The wallets' mainnet stake addresses (`stake17…`, `stake1u…`), at least one, at most 20. */
  readonly stakeAddresses: readonly string[];
  /** The window: `country` + `taxYear`, or `from` / `to` / `timezone`, and maybe `currency`. */
  readonly window: Readonly<Record<string, string>>;
  /** One grant per key stake address of the request, in their order; none for a vault. */
  readonly grants?: readonly string[];
}

export type TaxFetchOutcome =
  | { readonly kind: 'page'; readonly page: TaxPage }
  | { readonly kind: 'pending'; readonly retryAfterMs: number }
  | { readonly kind: 'busy'; readonly retryAfterMs: number }
  | { readonly kind: 'timeout'; readonly retryAfterMs: number }
  | { readonly kind: 'chainNotReady'; readonly retryAfterMs: number }
  | { readonly kind: 'grantRequired'; readonly stakeAddresses: readonly string[] }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'failed'; readonly status: number | null };

export interface TaxTransportResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly data: unknown;
}

export interface TaxTransportRequest {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
}

/** Sends one request and answers whatever came back, any status; throws only when nothing did. */
export type TaxTransport = (request: TaxTransportRequest) => Promise<TaxTransportResponse>;

/** Transactions per page. Smaller pages time out less often on a long history. */
export const TAX_PAGE_LIMIT = 200;
/** Nexus reads at most this many wallets in one request. */
export const TAX_MAX_WALLETS = 20;

const DEFAULT_RETRY_MS: Readonly<Record<'pending' | 'busy' | 'timeout' | 'chainNotReady', number>> = {
  pending: 30_000,
  busy: 7_000,
  timeout: 60_000,
  chainNotReady: 60_000,
};
const MIN_RETRY_MS = 1_000;
const MAX_RETRY_MS = 300_000;

/** `Retry-After` in whole seconds, bounded; the default when absent or unreadable. */
export function retryAfterMs(header: string | undefined, fallback: number): number {
  const seconds = typeof header === 'string' && /^\d{1,6}$/.test(header.trim()) ? Number(header.trim()) * 1000 : fallback;
  return Math.min(MAX_RETRY_MS, Math.max(MIN_RETRY_MS, seconds));
}

export function errorCode(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const code = (data as Record<string, unknown>)['errorCode'];
  return typeof code === 'string' ? code : undefined;
}

/** What one answer means, without its text. */
export function taxOutcome(response: TaxTransportResponse): TaxFetchOutcome {
  const { status, headers, data } = response;
  const retry = (kind: keyof typeof DEFAULT_RETRY_MS): number => retryAfterMs(headers['retry-after'], DEFAULT_RETRY_MS[kind]);
  if (status === 200) {
    try {
      return { kind: 'page', page: readTaxPage(data) };
    } catch (e) {
      if (e instanceof TaxPageError) return { kind: 'failed', status };
      throw e;
    }
  }
  if (status === 202) return { kind: 'pending', retryAfterMs: retry('pending') };
  if (status === 429) {
    return errorCode(data) === 'TAX_READ_TIMEOUT'
      ? { kind: 'timeout', retryAfterMs: retry('timeout') }
      : { kind: 'busy', retryAfterMs: retry('busy') };
  }
  if (status === 503 && errorCode(data) === 'TAX_CHAIN_NOT_READY') return { kind: 'chainNotReady', retryAfterMs: retry('chainNotReady') };
  if (status === 401 && errorCode(data) === 'TAX_GRANT_REQUIRED') {
    const listed = (data as Record<string, unknown>)['stakeAddresses'];
    const stakeAddresses = Array.isArray(listed) ? listed.filter((a): a is string => typeof a === 'string') : [];
    return stakeAddresses.length > 0 ? { kind: 'grantRequired', stakeAddresses } : { kind: 'failed', status };
  }
  if (status === 402 || status === 403 || status === 404) return { kind: 'unavailable' };
  return { kind: 'failed', status };
}

/** The request for one page. */
export function taxRequest(query: TaxQuery, cursor: string | null): TaxTransportRequest {
  const common: Record<string, string> = { ...query.window, limit: String(TAX_PAGE_LIMIT), format: 'json', ...(cursor ? { cursor } : {}) };
  const grants = query.grants && query.grants.length > 0 ? { headers: { 'X-Tax-Grant': query.grants.join(',') } } : {};
  if (query.stakeAddresses.length === 1) {
    return { method: 'GET', path: `/api/tax/cardano/${encodeURIComponent(query.stakeAddresses[0])}/events`, params: common, ...grants };
  }
  // The multi-wallet read takes the same names in its body; taxYear is a number there.
  const body: Record<string, unknown> = { ...common, stakeAddresses: [...query.stakeAddresses] };
  if (typeof common['taxYear'] === 'string') body['taxYear'] = Number(common['taxYear']);
  body['limit'] = TAX_PAGE_LIMIT;
  return { method: 'POST', path: '/api/tax/cardano/events', body, ...grants };
}

/** Tax requests one page has in flight at once. */
export const TAX_REQUESTS_IN_FLIGHT = 1;
let inFlight = 0;
const queue: (() => void)[] = [];

/** Waits for a free slot; false when the request was aborted while it waited. */
async function takeSlot(signal: AbortSignal | undefined): Promise<boolean> {
  if (signal?.aborted) return false;
  if (inFlight < TAX_REQUESTS_IN_FLIGHT) {
    inFlight += 1;
    return true;
  }
  return new Promise<boolean>(resolve => {
    const go = (): void => {
      signal?.removeEventListener('abort', give);
      inFlight += 1;
      resolve(true);
    };
    const give = (): void => {
      const i = queue.indexOf(go);
      if (i >= 0) queue.splice(i, 1);
      resolve(false);
    };
    queue.push(go);
    signal?.addEventListener('abort', give, { once: true });
  });
}

function giveSlot(): void {
  inFlight -= 1;
  queue.shift()?.();
}

const http = axios.create({
  baseURL: import.meta.env['VITE_NEXUS_URL'],
  timeout: 120_000,
  headers: { 'Content-Type': 'application/json' },
  // Every status is an answer here: `taxOutcome` decides what it means.
  validateStatus: () => true,
});

export const axiosTaxTransport: TaxTransport = async request => {
  const response = await http.request({
    method: request.method, url: request.path, params: request.params, data: request.body, signal: request.signal,
    ...(request.headers ? { headers: { ...request.headers } } : {}),
  });
  const headers: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(response.headers ?? {})) headers[k.toLowerCase()] = typeof v === 'string' ? v : undefined;
  return { status: response.status, headers, data: response.data };
};

/** One page, as an outcome. A request that got no answer at all, or was aborted, is `failed`. */
export async function fetchTaxPage(
  query: TaxQuery,
  cursor: string | null,
  transport: TaxTransport = axiosTaxTransport,
  signal?: AbortSignal,
): Promise<TaxFetchOutcome> {
  // A read of nobody is never sent: it would only take the page's one slot and fail.
  if (query.stakeAddresses.length === 0) return { kind: 'failed', status: null };
  if (!(await takeSlot(signal))) return { kind: 'failed', status: null };
  let response: TaxTransportResponse;
  try {
    response = await transport({ ...taxRequest(query, cursor), ...(signal ? { signal } : {}) });
  } catch {
    return { kind: 'failed', status: null };
  } finally {
    giveSlot();
  }
  const outcome = taxOutcome(response);
  // Every event is one of the wallets asked about: a page that says otherwise is not this read's.
  if (outcome.kind === 'page' && outcome.page.events.some(e => !query.stakeAddresses.includes(e.wallet))) {
    return { kind: 'failed', status: response.status };
  }
  return outcome;
}
