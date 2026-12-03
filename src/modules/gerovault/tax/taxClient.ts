/**
 * Asks Nexus for one page of a vault's tax data, through gero-backend's Nexus proxy
 * (`VITE_NEXUS_URL` = `<backend>/api/nexus`), which adds the Nexus API key on the server. One
 * vault is `GET /api/tax/cardano/{stakeAddress}/events`; several, read as one set (moves between
 * them become internal transfers), `POST /api/tax/cardano/events`. Always JSON: the wallet writes
 * the CSV itself from the pages (`taxCsv.ts`).
 *
 * Every answer becomes one of a few outcomes, and Nexus's own text is never passed on:
 * - 200: the page, read strictly (`taxPage.ts`); unreadable is `failed`.
 * - 202: prices not ready (`pending`), with `Retry-After`.
 * - 429: `busy` (`TAX_ORG_CONCURRENCY`, `TAX_READ_BUSY`) or `timeout` (`TAX_READ_TIMEOUT`).
 * - 503 `TAX_CHAIN_NOT_READY`: `chainNotReady`.
 * - 402 (no add-on), 403 (no API key), 404 (switched off, or no such route on the proxy):
 *   `unavailable`. The vault's ledger is unaffected.
 * - anything else, a network error included: `failed`.
 */
import axios from 'axios';
import { readTaxPage, TaxPageError, type TaxPage } from './taxPage';

export interface TaxQuery {
  /** The vaults' mainnet stake addresses (`stake17…`), at least one, at most 20. */
  readonly stakeAddresses: readonly string[];
  /** The window: `country` + `taxYear`, or `from` / `to` / `timezone`, and maybe `currency`. */
  readonly window: Readonly<Record<string, string>>;
}

export type TaxFetchOutcome =
  | { readonly kind: 'page'; readonly page: TaxPage }
  | { readonly kind: 'pending'; readonly retryAfterMs: number }
  | { readonly kind: 'busy'; readonly retryAfterMs: number }
  | { readonly kind: 'timeout'; readonly retryAfterMs: number }
  | { readonly kind: 'chainNotReady'; readonly retryAfterMs: number }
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

function errorCode(data: unknown): string | undefined {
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
  if (status === 402 || status === 403 || status === 404) return { kind: 'unavailable' };
  return { kind: 'failed', status };
}

/** The request for one page. */
export function taxRequest(query: TaxQuery, cursor: string | null): TaxTransportRequest {
  const common: Record<string, string> = { ...query.window, limit: String(TAX_PAGE_LIMIT), format: 'json', ...(cursor ? { cursor } : {}) };
  if (query.stakeAddresses.length === 1) {
    return { method: 'GET', path: `/api/tax/cardano/${encodeURIComponent(query.stakeAddresses[0])}/events`, params: common };
  }
  // The multi-wallet read takes the same names in its body; taxYear is a number there.
  const body: Record<string, unknown> = { ...common, stakeAddresses: [...query.stakeAddresses] };
  if (typeof common['taxYear'] === 'string') body['taxYear'] = Number(common['taxYear']);
  body['limit'] = TAX_PAGE_LIMIT;
  return { method: 'POST', path: '/api/tax/cardano/events', body };
}

const http = axios.create({
  baseURL: import.meta.env['VITE_NEXUS_URL'],
  timeout: 120_000,
  headers: { 'Content-Type': 'application/json' },
  // Every status is an answer here: `taxOutcome` decides what it means.
  validateStatus: () => true,
});

export const axiosTaxTransport: TaxTransport = async request => {
  const response = await http.request({ method: request.method, url: request.path, params: request.params, data: request.body });
  const headers: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(response.headers ?? {})) headers[k.toLowerCase()] = typeof v === 'string' ? v : undefined;
  return { status: response.status, headers, data: response.data };
};

/** One page, as an outcome. A request that got no answer at all is `failed`. */
export async function fetchTaxPage(query: TaxQuery, cursor: string | null, transport: TaxTransport = axiosTaxTransport): Promise<TaxFetchOutcome> {
  let response: TaxTransportResponse;
  try {
    response = await transport(taxRequest(query, cursor));
  } catch {
    return { kind: 'failed', status: null };
  }
  return taxOutcome(response);
}
