/**
 * The Tax view's read: every page of the chosen window for the chosen vaults, through
 * `readTaxWindow`, with its waits shown and "Try now" / "Stop" in the user's hands. A finished read
 * is kept for the page's life (per vaults and window), so moving between Ledger and Tax does not ask
 * Nexus again. Mainnet only: on another network nothing is asked.
 */
import { computed, getCurrentScope, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue';
import type { VaultNetwork } from '@/shared/gerovault/types';
import { fetchTaxPage, type TaxTransport } from './taxClient';
import type { TaxPage } from './taxPage';
import { readTaxWindow, type TaxResume, type TaxStopReason, type TaxWaitInfo } from './taxReader';
import { taxWindowParams } from './taxPresets';

export type VaultTaxState =
  | { readonly kind: 'mainnetOnly' }
  | { readonly kind: 'reading'; readonly pages: number; readonly events: number }
  | { readonly kind: 'waiting'; readonly info: TaxWaitInfo; readonly pages: number; readonly events: number }
  | { readonly kind: 'done'; readonly pages: readonly TaxPage[] }
  | { readonly kind: 'stopped'; readonly reason: TaxStopReason; readonly pages: number };

export interface VaultTaxOptions {
  readonly network: Ref<VaultNetwork | undefined>;
  readonly stakeAddresses: Ref<readonly string[]>;
  readonly country: Ref<string>;
  readonly year: Ref<number>;
  readonly currency: Ref<string>;
  readonly transport?: TaxTransport;
  readonly now?: () => number;
}

/** Finished reads, by vaults and window, for this page's life. */
const done = new Map<string, readonly TaxPage[]>();
const MAX_KEPT = 20;

export function clearVaultTaxCache(): void {
  done.clear();
}

export function useVaultTax(options: VaultTaxOptions) {
  const now = options.now ?? Date.now;
  const state = shallowRef<VaultTaxState>({ kind: 'reading', pages: 0, events: 0 });
  const key = computed(() => JSON.stringify([
    [...options.stakeAddresses.value].sort(),
    taxWindowParams(options.country.value, options.year.value, options.currency.value),
  ]));
  let generation = 0;
  let resume: TaxResume | undefined;
  let wake: (() => void) | null = null;
  const busy = ref(false);

  function wakeUp(): void {
    const w = wake;
    wake = null;
    w?.();
  }

  async function read(fresh = true): Promise<void> {
    const mine = ++generation;
    wakeUp();
    if (options.network.value !== 'mainnet') {
      state.value = { kind: 'mainnetOnly' };
      return;
    }
    const k = key.value;
    const kept = done.get(k);
    if (fresh && kept) {
      state.value = { kind: 'done', pages: kept };
      return;
    }
    if (fresh) resume = undefined;
    const query = {
      stakeAddresses: [...options.stakeAddresses.value],
      window: taxWindowParams(options.country.value, options.year.value, options.currency.value),
    };
    const count = (pages: readonly TaxPage[]) => ({ pages: pages.length, events: pages.reduce((n, p) => n + p.events.length, 0) });
    let progress = count(resume?.pages ?? []);
    state.value = { kind: 'reading', ...progress };
    busy.value = true;
    try {
      const result = await readTaxWindow({
        fetchPage: cursor => fetchTaxPage(query, cursor, options.transport),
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
        if (done.size >= MAX_KEPT) done.delete(done.keys().next().value as string);
        done.set(k, result.pages);
        state.value = { kind: 'done', pages: result.pages };
      } else {
        resume = result.resume;
        state.value = { kind: 'stopped', reason: result.reason, pages: result.resume.pages.length };
      }
    } finally {
      if (mine === generation) busy.value = false;
    }
  }

  /** Stops a read; what was read is kept, and "Try again" goes on from there. */
  function stop(): void {
    if (state.value.kind !== 'reading' && state.value.kind !== 'waiting') return;
    const pages = state.value.pages;
    generation += 1;
    wakeUp();
    busy.value = false;
    state.value = { kind: 'stopped', reason: 'cancelled', pages };
  }

  /** Ends the current wait at once. */
  function tryNow(): void {
    wakeUp();
  }

  /** After a stop: goes on from the cursor it stopped at. */
  function tryAgain(): void {
    void read(false);
  }

  watch([key, options.network], () => void read(true), { immediate: true });
  if (getCurrentScope()) onScopeDispose(() => {
    generation += 1;
    wakeUp();
  });

  return { state, busy, stop, tryNow, tryAgain, reload: () => read(true) };
}
