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
/**
 * And once more this long after the block reached the page: Nexus may not have indexed it at the first
 * read (seen on preprod: the first read 3 s after the tip still answered the old outputs, the new ones
 * were there 18 to 19 s after the block). Without it the page waited for the next block.
 */
export const TIP_RECHECK_MS = 20_000;
/**
 * How long after a quiet read that only took UTxOs away the vault is read once more, before the
 * smaller set is believed (see `holdsBackShrink`).
 */
export const SHRINK_CONFIRM_MS = 4000;

const utxoRef = ([input]: Cardano.Utxo): string => `${String(input.txId)}#${input.index}`;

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

  /** The shown UTxOs a quiet read did not return, while the read that confirms it is awaited. */
  let unconfirmedGone: ReadonlySet<string> | undefined;
  let confirm: ReturnType<typeof setTimeout> | undefined;

  function dropShrink(): void {
    clearTimeout(confirm);
    confirm = undefined;
    unconfirmedGone = undefined;
  }

  /**
   * Whether a quiet answer is held back: it shows no UTxO that is not on screen already and lacks
   * some that are. That is what a spend of everything looks like, and also what an OLDER answer
   * looks like after a deposit: the provider is a cache in front of several servers, and one that
   * has not caught up answers the outputs from before (the balance went 0, X, 0, X for a minute
   * after a vault was funded). So the smaller set is believed only when a second read, a moment
   * later, lacks the same UTxOs or more and still shows nothing new. An answer with anything new
   * (a deposit, a spend with change) is newer than the screen and is applied at once.
   *
   * Others read this list too (the proposals tab judges from it whether a proposal's inputs are
   * still unspent), so a real spend must reach them, and it does: `SHRINK_CONFIRM_MS` plus one read
   * later. The wait is acceptable because the provider's answer is a display source (see the top of
   * this file), and a UTxO shown as gone for a moment is the worse error for those readers too.
   */
  function holdsBackShrink(rows: readonly Cardano.Utxo[]): boolean {
    const shown = utxos.value.map(utxoRef);
    const known = new Set(shown);
    const answered = new Set(rows.map(utxoRef));
    const gone = new Set(shown.filter(ref => !answered.has(ref)));
    const addsNothing = rows.every(row => known.has(utxoRef(row)));
    const awaited = unconfirmedGone;
    dropShrink();
    if (gone.size === 0 || !addsNothing) return false;
    if (awaited && [...awaited].every(ref => gone.has(ref))) return false;
    // The first sighting, or other UTxOs are missing than last time: ask once more.
    unconfirmedGone = gone;
    confirm = setTimeout(() => {
      confirm = undefined;
      quietRead();
    }, SHRINK_CONFIRM_MS);
    return true;
  }

  /** `quiet`: a read after a new block, which keeps what is on screen until it answers, and on a failure. */
  async function loadBalance(r: VaultChainReader, address: string, signal: AbortSignal, quiet = false): Promise<void> {
    if (!quiet) balanceState.value = 'loading';
    try {
      const rows = await r.utxos(address, { signal });
      if (signal.aborted) return;
      if (quiet && holdsBackShrink(rows)) return;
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
      if (quiet && isOlderHistory(rows)) return;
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
   * Whether a quiet first page is older than the one on screen: entries shown are missing from it
   * and its newest row is not a new one. An answer from a server that has not caught up looks so
   * (with a full page it also brings back an entry that had moved to the second page). What is
   * shown then stays, in its order and with its paging; a first page that starts with a new
   * transaction replaces it as before. A transaction a rollback removed therefore stays listed
   * until the next new one or a reload; the balance does not wait for that (`holdsBackShrink`).
   */
  function isOlderHistory(rows: readonly VaultHistoryEntry[]): boolean {
    const answered = new Set(rows.map(h => h.txHash));
    if (history.value.every(h => answered.has(h.txHash))) return false;
    const newest = rows[0];
    return !newest || history.value.some(h => h.txHash === newest.txHash);
  }

  /**
   * Reads both again for the current target. `quiet` (after a new block): no loading state, the last
   * answer stays on a failure, and history is left alone once more than its first page is shown.
   */
  async function refresh(options: { readonly quiet?: boolean } = {}): Promise<void> {
    const quiet = options.quiet === true;
    abort();
    // A read is starting, so the confirming one is not needed as well: a quiet one confirms in its
    // place, any other is believed as it is.
    clearTimeout(confirm);
    confirm = undefined;
    if (!quiet) unconfirmedGone = undefined;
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

  // A new block: read again, quietly, once Nexus has had a moment to index it, and once more later in
  // case it had not yet. The next block replaces both.
  const tick = useVaultChainTick();
  let settle: ReturnType<typeof setTimeout> | undefined;
  let recheck: ReturnType<typeof setTimeout> | undefined;
  function quietRead(): void {
    // A first read still running is left to finish; it reads after this block anyway.
    if (balanceState.value === 'loading' || historyState.value === 'loading') return;
    void refresh({ quiet: true });
  }
  watch(tick, (next, previous) => {
    if (!next || next === previous || previous === undefined) return;
    clearTimeout(settle);
    clearTimeout(recheck);
    // A smaller set is confirmed by two reads after the same block, never across a new one.
    dropShrink();
    settle = setTimeout(() => {
      settle = undefined;
      quietRead();
    }, TIP_SETTLE_MS);
    recheck = setTimeout(() => {
      recheck = undefined;
      quietRead();
    }, TIP_RECHECK_MS);
  });

  if (getCurrentScope()) onScopeDispose(() => {
    clearTimeout(settle);
    clearTimeout(recheck);
    dropShrink();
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
