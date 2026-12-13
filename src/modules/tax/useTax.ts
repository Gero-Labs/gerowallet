/**
 * The Tax view's read: every page of the chosen window for the chosen wallets, through
 * `readTaxWindow`, with its waits shown and "Try now" / "Stop" in the user's hands. Mainnet only: on
 * another network nothing is asked.
 *
 * Nexus's limits are shared by every Gero wallet (one key, 4 requests in flight), so:
 * - a change of country, year, currency or wallets waits `DEBOUNCE_MS` for the next one before it
 *   reads, and the read it replaces is aborted, request included;
 * - a finished read is kept for this page's life, but not for ever: a year still running for
 *   `RUNNING_TTL_MS`, a finished one for `FINISHED_TTL_MS` (Nexus revises prices and labels), and
 *   "Read again" (`reload`) always asks.
 *
 * An account's key stake address is read only with a grant (`taxGrants.ts`). Without one the read
 * does not start (`needsProof`), and nothing kept is shown either; a grant the backend no longer
 * holds stops it there, keeping the cursor. Once every named address holds a grant the read goes on
 * by itself. Grants and kept reads are dropped when the wallet locks or another logs in
 * (`taxSession.ts`).
 */
import { computed, getCurrentScope, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue';
import { fetchTaxPage, type TaxFetchOutcome, type TaxTransport } from './taxClient';
import { endsEarly } from './taxDisplay';
import type { TaxPage } from './taxPage';
import { clearTaxGrants, forgetGrants, grantsFor, needsGrant, readable } from './taxGrants';
import { readTaxWindow, type TaxResume, type TaxStopReason, type TaxWaitInfo } from './taxReader';
import { taxWindowParams } from './taxPresets';
import { watchTaxSession } from './taxSession';

export type TaxState =
  | { readonly kind: 'mainnetOnly' }
  | { readonly kind: 'reading'; readonly pages: number; readonly events: number }
  | { readonly kind: 'waiting'; readonly info: TaxWaitInfo; readonly pages: number; readonly events: number }
  | { readonly kind: 'done'; readonly pages: readonly TaxPage[]; readonly readAt: number }
  | { readonly kind: 'stopped'; readonly reason: TaxStopReason; readonly pages: number }
  /** These key stake addresses need a proof of their stake key before anything is read. */
  | { readonly kind: 'needsProof'; readonly stakeAddresses: readonly string[]; readonly pages: number };

export interface TaxOptions {
  /** The wallet's network: only `mainnet` is read. */
  readonly network: Ref<string | undefined>;
  readonly stakeAddresses: Ref<readonly string[]>;
  readonly country: Ref<string>;
  readonly year: Ref<number>;
  readonly currency: Ref<string>;
  readonly transport?: TaxTransport;
  readonly now?: () => number;
  /** Tests set 0. */
  readonly debounceMs?: number;
}

export const DEBOUNCE_MS = 500;
export const RUNNING_TTL_MS = 10 * 60_000;
export const FINISHED_TTL_MS = 6 * 60 * 60_000;

/** Finished reads, by wallets and window, for this page's life. */
const done = new Map<string, { readonly pages: readonly TaxPage[]; readonly at: number }>();
const MAX_KEPT = 20;

export function clearTaxCache(): void {
  done.clear();
}

/** Forgets every grant and every finished read this page holds (`taxSession.ts` calls it). */
export function resetTaxSession(): void {
  clearTaxGrants();
  clearTaxCache();
}

function fresh(entry: { pages: readonly TaxPage[]; at: number }, now: number): boolean {
  const running = entry.pages.length > 0 && endsEarly(entry.pages[0].window);
  return now - entry.at < (running ? RUNNING_TTL_MS : FINISHED_TTL_MS);
}

export function useTax(options: TaxOptions) {
  watchTaxSession(resetTaxSession);
  const now = options.now ?? Date.now;
  const debounceMs = options.debounceMs ?? DEBOUNCE_MS;
  const state = shallowRef<TaxState>({ kind: 'reading', pages: 0, events: 0 });
  const key = computed(() => JSON.stringify([
    [...options.stakeAddresses.value].sort(),
    taxWindowParams(options.country.value, options.year.value, options.currency.value),
  ]));
  let generation = 0;
  let resume: TaxResume | undefined;
  let wake: (() => void) | null = null;
  let abort: AbortController | null = null;
  let pending: ReturnType<typeof setTimeout> | null = null;
  const busy = ref(false);

  function wakeUp(): void {
    const w = wake;
    wake = null;
    w?.();
  }

  /** Ends whatever read is going: its wait, its request, its result. */
  function supersede(): number {
    generation += 1;
    wakeUp();
    abort?.abort();
    abort = null;
    return generation;
  }

  async function read(mode: 'cached' | 'force' | 'resume'): Promise<void> {
    const mine = supersede();
    if (options.network.value !== 'mainnet') {
      state.value = { kind: 'mainnetOnly' };
      return;
    }
    // No address yet (the wallet's keys still loading): nothing is asked; the address arriving reads.
    if (options.stakeAddresses.value.length === 0) {
      busy.value = false;
      state.value = { kind: 'reading', pages: 0, events: 0 };
      return;
    }
    if (mode !== 'resume') resume = undefined;
    const query = {
      stakeAddresses: [...options.stakeAddresses.value],
      window: taxWindowParams(options.country.value, options.year.value, options.currency.value),
    };
    // Before anything kept is shown: a read of an account is shown only to a page that holds its grant.
    const missing = grantsFor(query.stakeAddresses).missing;
    if (missing.length > 0) {
      busy.value = false;
      state.value = { kind: 'needsProof', stakeAddresses: missing, pages: resume?.pages.length ?? 0 };
      return;
    }
    const k = key.value;
    const kept = done.get(k);
    if (mode === 'cached' && kept && fresh(kept, now())) {
      state.value = { kind: 'done', pages: kept.pages, readAt: kept.at };
      return;
    }
    const controller = new AbortController();
    abort = controller;
    const count = (pages: readonly TaxPage[]) => ({ pages: pages.length, events: pages.reduce((n, p) => n + p.events.length, 0) });
    let progress = count(resume?.pages ?? []);
    state.value = { kind: 'reading', ...progress };
    busy.value = true;
    try {
      const result = await readTaxWindow({
        fetchPage: cursor => {
          // A grant that ended since the last page is asked for again, not sent without.
          const { grants, missing: lapsed } = grantsFor(query.stakeAddresses);
          if (lapsed.length > 0) return Promise.resolve<TaxFetchOutcome>({ kind: 'grantRequired', stakeAddresses: lapsed });
          return fetchTaxPage({ ...query, grants }, cursor, options.transport, controller.signal);
        },
        now,
        cancelled: () => mine !== generation,
        resume,
        onPage: pages => {
          if (mine !== generation) return;
          // Kept as it comes, so a stop in the middle goes on from the last page read.
          resume = { cursor: pages[pages.length - 1].nextCursor, pages };
          progress = count(pages);
          state.value = { kind: 'reading', ...progress };
        },
        wait: (ms, info) => new Promise<void>(resolve => {
          if (mine !== generation) return resolve();
          state.value = { kind: 'waiting', info, ...progress };
          const timer = setTimeout(() => {
            wake = null;
            resolve();
          }, ms);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        }).then(() => {
          if (mine === generation) state.value = { kind: 'reading', ...progress };
        }),
      });
      if (mine !== generation) return;
      if (result.kind === 'done') {
        resume = undefined;
        const at = now();
        done.delete(k);
        if (done.size >= MAX_KEPT) done.delete(done.keys().next().value as string);
        done.set(k, { pages: result.pages, at });
        state.value = { kind: 'done', pages: result.pages, readAt: at };
      } else {
        resume = result.resume;
        // Only this read's own key stake addresses: the answer cannot widen what is asked for.
        const named = result.reason === 'grantRequired'
          ? (result.stakeAddresses ?? []).filter(a => query.stakeAddresses.includes(a) && needsGrant(a))
          : [];
        if (named.length > 0) {
          forgetGrants(named);
          state.value = { kind: 'needsProof', stakeAddresses: named, pages: result.resume.pages.length };
        } else {
          const reason = result.reason === 'grantRequired' ? 'failed' : result.reason;
          state.value = { kind: 'stopped', reason, pages: result.resume.pages.length };
        }
      }
    } finally {
      if (mine === generation) {
        busy.value = false;
        abort = null;
      }
    }
  }

  /** Stops a read; what was read is kept, and "Try again" goes on from there. */
  function stop(): void {
    if (state.value.kind !== 'reading' && state.value.kind !== 'waiting') return;
    const pages = state.value.pages;
    supersede();
    busy.value = false;
    state.value = { kind: 'stopped', reason: 'cancelled', pages };
  }

  /** Ends the current wait at once. */
  function tryNow(): void {
    wakeUp();
  }

  /** After a stop: goes on from the cursor it stopped at. */
  function tryAgain(): void {
    void read('resume');
  }

  /** Reads the window again from Nexus, whatever is kept. */
  function reload(): void {
    void read('force');
  }

  // A proof made for every address the read waits on lets it go on from where it stopped.
  watch(() => {
    const s = state.value;
    return s.kind === 'needsProof' && s.stakeAddresses.every(a => readable(a));
  }, ready => {
    if (ready) void read('resume');
  });

  // The first read goes at once; a change waits for the next one, the read it replaces stopped now.
  let first = true;
  watch([key, options.network], () => {
    if (pending !== null) clearTimeout(pending);
    pending = null;
    if (first || debounceMs === 0) {
      first = false;
      void read('cached');
      return;
    }
    supersede();
    busy.value = true;
    state.value = { kind: 'reading', pages: 0, events: 0 };
    pending = setTimeout(() => {
      pending = null;
      void read('cached');
    }, debounceMs);
  }, { immediate: true });
  if (getCurrentScope()) onScopeDispose(() => {
    if (pending !== null) clearTimeout(pending);
    supersede();
  });

  return { state, busy, stop, tryNow, tryAgain, reload };
}
