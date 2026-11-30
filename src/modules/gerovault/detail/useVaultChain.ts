/**
 * The vault address's UTxOs and history from the chain reader (`VaultChainReader`). Provider
 * answers are a display only: the balance is never used to build or sign anything.
 */
import { computed, getCurrentScope, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue';
import type { Cardano } from '@cardano-sdk/core';
import type { VaultChainReader, VaultHistoryEntry } from '@/modules/gerovault/contracts';
import type { VaultNetwork } from '@/shared/gerovault';
import { summarizeVaultUtxos, type VaultBalance } from './balance';
import { useVaultChainReaderFactory, useVaultChainTick } from './context';

/** `unavailable`: no reader for this network in this build. */
export type ChainReadState = 'idle' | 'loading' | 'ready' | 'error' | 'unavailable';

export const HISTORY_PAGE_SIZE = 20;

/** How long after a new block the vault is read again: Nexus indexes the block a little after the tip moves. */
export const TIP_SETTLE_MS = 3000;

export interface VaultChainTarget {
  readonly network: VaultNetwork;
  /** The vault's base address, bech32. */
  readonly address: string;
}

export function useVaultChain(target: Ref<VaultChainTarget | undefined>, options: { readonly history?: boolean } = {}) {
  const withHistory = options.history !== false;
  const factory = useVaultChainReaderFactory();
  const reader = computed<VaultChainReader | undefined>(() => (target.value ? factory(target.value.network) : undefined));

  const balanceState = ref<ChainReadState>('idle');
  const utxos = shallowRef<readonly Cardano.Utxo[]>([]);
  const balance = shallowRef<VaultBalance | undefined>(undefined);

  const historyState = ref<ChainReadState>('idle');
  const history = shallowRef<readonly VaultHistoryEntry[]>([]);
  const historyPage = ref(0);
  /** A full page came back, so there may be more. */
  const historyMore = ref(false);
  const loadingMore = ref(false);

  let controller: AbortController | undefined;

  function abort(): void {
    controller?.abort();
    controller = undefined;
  }

  /** `quiet`: a read after a new block, which keeps what is on screen until it answers, and on a failure. */
  async function loadBalance(r: VaultChainReader, address: string, signal: AbortSignal, quiet = false): Promise<void> {
    if (!quiet) balanceState.value = 'loading';
    try {
      const rows = await r.utxos(address, { signal });
      if (signal.aborted) return;
      utxos.value = rows;
      balance.value = summarizeVaultUtxos(rows);
      balanceState.value = 'ready';
    } catch {
      if (signal.aborted || quiet) return;
      utxos.value = [];
      balance.value = undefined;
      balanceState.value = 'error';
    }
  }

  async function loadHistory(r: VaultChainReader, address: string, signal: AbortSignal, quiet = false): Promise<void> {
    if (!quiet) historyState.value = 'loading';
    try {
      let rowsRead = -1;
      const rows = await r.history(address, { signal, page: 1, pageSize: HISTORY_PAGE_SIZE, onPage: n => { rowsRead = n; } });
      if (signal.aborted) return;
      history.value = rows;
      historyPage.value = 1;
      historyMore.value = fullPage(rowsRead, rows.length);
      historyState.value = 'ready';
    } catch {
      if (signal.aborted || quiet) return;
      history.value = [];
      historyMore.value = false;
      historyState.value = 'error';
    }
  }

  /**
   * Reads both again for the current target. `quiet` (after a new block): no loading state, the last
   * answer stays on a failure, and history is left alone once more than its first page is shown.
   */
  async function refresh(options: { readonly quiet?: boolean } = {}): Promise<void> {
    const quiet = options.quiet === true;
    abort();
    const t = target.value;
    const r = reader.value;
    if (!t) {
      balanceState.value = 'idle';
      historyState.value = 'idle';
      return;
    }
    if (!r) {
      balanceState.value = 'unavailable';
      historyState.value = withHistory ? 'unavailable' : 'idle';
      utxos.value = [];
      balance.value = undefined;
      history.value = [];
      historyMore.value = false;
      return;
    }
    const own = new AbortController();
    controller = own;
    const readHistory = withHistory && !(quiet && historyPage.value > 1);
    await Promise.all([loadBalance(r, t.address, own.signal, quiet), readHistory ? loadHistory(r, t.address, own.signal, quiet) : Promise.resolve()]);
  }

  /**
   * Whether a page may have a next one: by the provider's rows when the reader told them (entries are
   * merged by transaction, so a full page of rows can make fewer entries), else by the entries.
   */
  const fullPage = (rowsRead: number, entries: number): boolean => (rowsRead >= 0 ? rowsRead : entries) >= HISTORY_PAGE_SIZE;

  /** The next page of history, appended. Entries already shown are not repeated. */
  async function loadMoreHistory(): Promise<void> {
    const t = target.value;
    const r = reader.value;
    const signal = controller?.signal;
    if (!t || !r || !signal || loadingMore.value || !historyMore.value) return;
    loadingMore.value = true;
    try {
      const next = historyPage.value + 1;
      let rowsRead = -1;
      const rows = await r.history(t.address, { signal, page: next, pageSize: HISTORY_PAGE_SIZE, onPage: n => { rowsRead = n; } });
      if (signal.aborted) return;
      const seen = new Set(history.value.map(h => h.txHash));
      history.value = [...history.value, ...rows.filter(h => !seen.has(h.txHash))];
      historyPage.value = next;
      historyMore.value = fullPage(rowsRead, rows.length);
    } catch {
      if (!signal.aborted) historyMore.value = false;
    } finally {
      loadingMore.value = false;
    }
  }

  watch(() => (target.value ? `${target.value.network}|${target.value.address}` : ''), () => void refresh(), { immediate: true });

  // A new block: read again, quietly, once Nexus has had a moment to index it.
  const tick = useVaultChainTick();
  let settle: ReturnType<typeof setTimeout> | undefined;
  watch(tick, (next, previous) => {
    if (!next || next === previous || previous === undefined) return;
    clearTimeout(settle);
    settle = setTimeout(() => {
      settle = undefined;
      // A first read still running is left to finish; it reads after this block anyway.
      if (balanceState.value === 'loading' || historyState.value === 'loading') return;
      void refresh({ quiet: true });
    }, TIP_SETTLE_MS);
  });

  if (getCurrentScope()) onScopeDispose(() => {
    clearTimeout(settle);
    abort();
  });

  return {
    reader,
    balanceState,
    utxos,
    balance,
    historyState,
    history,
    historyMore,
    loadingMore,
    refresh,
    loadMoreHistory,
  };
}
