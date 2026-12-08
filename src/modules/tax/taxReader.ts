/**
 * Reads every page of a tax window, one after another, as the add-on's docs ask ("Limits and
 * retries"): follow `nextCursor` until it is absent, never until a page is short; on a refusal wait
 * `Retry-After` and send the same request with the same cursor. Pure: the page fetch, the clock and
 * the wait are handed in.
 *
 * - `busy` (429 concurrency / read slots): keep asking for up to `BUSY_BUDGET_MS` in a row.
 * - `timeout` (429 `TAX_READ_TIMEOUT`): three tries, at least a minute apart.
 * - `chainNotReady` (503): three tries.
 * - `pending` (202, prices not ready): six tries.
 * - `unavailable` and `failed` stop at once.
 * - `grantRequired` (a key stake address with no valid grant) stops at once, naming the addresses,
 *   so the wallet can get their grants and go on with the same cursor.
 * Each reason keeps its own count while one page is asked for, whatever comes between (202 and 429
 * taking turns still runs out), and no page waits more than `MAX_WAIT_PER_PAGE_MS` in all. The counts
 * start again only when a page arrives.
 * A stop keeps what was read and the cursor, so "Try again" goes on from there. Every page of one
 * read must carry the same window and currency (the cursor fixes them); one that does not fails the
 * read rather than mix two windows.
 */
import type { TaxFetchOutcome } from './taxClient';
import type { TaxPage } from './taxPage';

export type TaxWaitReason = 'pending' | 'busy' | 'timeout' | 'chainNotReady';
export type TaxStopReason = TaxWaitReason | 'unavailable' | 'failed' | 'cancelled' | 'tooLong' | 'grantRequired';

export interface TaxWaitInfo {
  readonly reason: TaxWaitReason;
  /** Milliseconds since the epoch when the next try goes out. */
  readonly until: number;
  /** The try about to be made, 2 or more, and how many are allowed (null: limited by time). */
  readonly attempt: number;
  readonly of: number | null;
}

export interface TaxResume {
  readonly cursor: string | null;
  readonly pages: readonly TaxPage[];
}

export type TaxReadResult =
  | { readonly kind: 'done'; readonly pages: readonly TaxPage[] }
  | {
    readonly kind: 'stopped';
    readonly reason: TaxStopReason;
    readonly resume: TaxResume;
    /** For `grantRequired`: the key stake addresses that need a grant. */
    readonly stakeAddresses?: readonly string[];
  };

export interface TaxReadOptions {
  readonly fetchPage: (cursor: string | null) => Promise<TaxFetchOutcome>;
  /** Waits until the next try; may end early (the user's "Try now", or a stop). */
  readonly wait: (ms: number, info: TaxWaitInfo) => Promise<void>;
  readonly now: () => number;
  readonly cancelled?: () => boolean;
  readonly onPage?: (pages: readonly TaxPage[]) => void;
  readonly resume?: TaxResume;
}

export const BUSY_BUDGET_MS = 180_000;
export const TIMEOUT_TRIES = 3;
export const TIMEOUT_MIN_WAIT_MS = 60_000;
export const CHAIN_TRIES = 3;
export const PENDING_TRIES = 6;
/** The longest one page is waited for, whatever the reasons. */
export const MAX_WAIT_PER_PAGE_MS = 600_000;
/** A vault with more pages than this is not read here (200 transactions a page). */
export const MAX_TAX_PAGES = 500;

function sameWindow(a: TaxPage, b: TaxPage): boolean {
  return a.currency === b.currency && a.window.from === b.window.from && a.window.toExclusive === b.window.toExclusive && a.window.timezone === b.window.timezone;
}

export async function readTaxWindow(options: TaxReadOptions): Promise<TaxReadResult> {
  const pages: TaxPage[] = [...(options.resume?.pages ?? [])];
  let cursor = options.resume?.cursor ?? null;
  const stop = (reason: TaxStopReason): TaxReadResult => ({ kind: 'stopped', reason, resume: { cursor, pages: [...pages] } });
  const cancelled = (): boolean => options.cancelled?.() === true;

  const fresh = (): Record<TaxWaitReason, number> => ({ pending: 0, busy: 0, timeout: 0, chainNotReady: 0 });
  let tries = fresh();
  let busySince: number | null = null;
  let waited = 0;

  for (;;) {
    if (cancelled()) return stop('cancelled');
    if (pages.length >= MAX_TAX_PAGES) return stop('tooLong');
    const outcome = await options.fetchPage(cursor);
    if (cancelled()) return stop('cancelled');

    if (outcome.kind === 'page') {
      const page = outcome.page;
      if (pages.length > 0 && !sameWindow(pages[0], page)) return stop('failed');
      // A cursor that does not move would ask for the same page for ever.
      if (page.nextCursor !== null && page.nextCursor === cursor) return stop('failed');
      pages.push(page);
      cursor = page.nextCursor;
      tries = fresh();
      busySince = null;
      waited = 0;
      options.onPage?.([...pages]);
      if (cursor === null) return { kind: 'done', pages: [...pages] };
      continue;
    }
    if (outcome.kind === 'unavailable' || outcome.kind === 'failed') return stop(outcome.kind);
    if (outcome.kind === 'grantRequired') {
      return { kind: 'stopped', reason: 'grantRequired', resume: { cursor, pages: [...pages] }, stakeAddresses: [...outcome.stakeAddresses] };
    }

    const reason: TaxWaitReason = outcome.kind;
    tries[reason] += 1;
    const now = options.now();
    let delay = outcome.retryAfterMs;
    let of: number | null;
    if (reason === 'busy') {
      busySince ??= now;
      if (now - busySince + delay > BUSY_BUDGET_MS) return stop('busy');
      of = null;
    } else {
      of = reason === 'timeout' ? TIMEOUT_TRIES : reason === 'chainNotReady' ? CHAIN_TRIES : PENDING_TRIES;
      if (tries[reason] >= of) return stop(reason);
      if (reason === 'timeout') delay = Math.max(delay, TIMEOUT_MIN_WAIT_MS);
    }
    if (waited + delay > MAX_WAIT_PER_PAGE_MS) return stop(reason);
    waited += delay;
    await options.wait(delay, { reason, until: now + delay, attempt: tries[reason] + 1, of });
  }
}
