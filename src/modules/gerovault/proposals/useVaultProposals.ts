/**
 * The proposals of one vault for the inbox: what the background holds (shown at once), then what
 * the vault's room on gero-sync holds (pulled), kept fresh by a `vault_proposal` push and a slow
 * timer. The state of each is worked out here (`proposalModel.ts`) from the views, this wallet's
 * record of the vault and what the chain reader says; a row's "what leaves" comes from reviewing
 * its bundle exactly as a bundle file is reviewed.
 */
import { computed, getCurrentInstance, getCurrentScope, onActivated, onDeactivated, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue';
import type { Cardano } from '@cardano-sdk/core';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { parseUnsignedBundle, transactionIdOf } from '@/modules/gerovault/spend/bundle';
import { reviewBundle } from '@/modules/gerovault/spend/review';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { useVaultChainReaderFactory, useVaultChainTick } from '@/modules/gerovault/detail/context';
import { TIP_SETTLE_MS } from '@/modules/gerovault/detail/useVaultChain';
import { bundleExpirySlot } from '@/services/vaultProposals/proposalChecks';
import { notifyInboxStore, type NotifyInboxItem } from '@/stores/notifyInboxStore';
import { useProposalClient, type ProposalListing, type ProposalView, type RoomView } from './proposalClient';
import { proposalRow, rollbackRechecks, rowSummary, summarySlot, type ProposalRow, type RowSummary, type VaultChainFacts, trackSpentInputs } from './proposalModel';

/** How often an open inbox pulls its room without a push, and while one of its own uploads is still going. */
export const PROPOSAL_POLL_MS = 60_000;
export const PROPOSAL_UPLOAD_POLL_MS = 15_000;
/** A proposal sent and not seen on chain yet: how often the chain is asked again. */
export const SUBMITTED_CHAIN_POLL_MS = 15_000;
/** Rows whose bundle is fetched and reviewed for the "what leaves" line. */
const MAX_SUMMARIES = 40;

const isProposalRow = (i: NotifyInboxItem): boolean => i.t === 'vault_proposal';

/** The proposals this device holds, then the records of those it let go (GV-112): the inbox lists both. */
const viewsOf = (listing: Pick<ProposalListing, 'proposals' | 'records'>): ProposalView[] => [...listing.proposals, ...(listing.records ?? [])];

/** Calls `onPush` for every `vault_proposal` push that arrives from now on (a new or repeated bell row). */
export function useProposalPush(onPush: () => void, source: { items(): readonly NotifyInboxItem[]; loaded(): boolean } = inboxSource()): void {
  const marks = (items: readonly NotifyInboxItem[]) => new Map(items.filter(isProposalRow).map(i => [i.e, i.ts]));
  let seen: Map<string, number> | null = source.loaded() ? marks(source.items()) : null;
  const stop = watch(() => [source.loaded(), source.items()] as const, ([loaded, items]) => {
    if (!loaded) return;
    const next = marks(items);
    const fresh = seen !== null && [...next].some(([e, ts]) => (seen as Map<string, number>).get(e) !== ts);
    seen = next;
    if (fresh) onPush();
  });
  if (getCurrentScope()) onScopeDispose(stop);
}

function inboxSource() {
  notifyInboxStore.init();
  return { items: () => notifyInboxStore.state.items, loaded: () => notifyInboxStore.state.loaded };
}

export interface VaultProposalsOptions {
  readonly walletId: Ref<number | undefined>;
  readonly record: Ref<VaultRecord | undefined>;
  /** The vault's UTxOs as the chain reader gave them, and whether that read answered. */
  readonly utxos: Ref<readonly Cardano.Utxo[]>;
  readonly utxosKnown: Ref<boolean>;
  /** Injected in tests: the clock, the timers and the push source. */
  readonly now?: () => number;
  readonly timers?: boolean;
}

export function useVaultProposals(options: VaultProposalsOptions) {
  const client = useProposalClient();
  const readerFactory = useVaultChainReaderFactory();
  const now = options.now ?? (() => Date.now());

  const state = ref<'loading' | 'ready' | 'failed'>('loading');
  const syncing = ref(false);
  const listing = shallowRef<ProposalListing | undefined>(undefined);
  const context = shallowRef<VaultSpendContext | undefined>(undefined);
  const confirmed = shallowRef<ReadonlySet<string> | undefined>(undefined);
  const summaries = shallowRef<ReadonlyMap<string, RowSummary>>(new Map());
  const nowMs = ref(now());

  const room = computed<RoomView | undefined>(() => listing.value?.room);
  /**
   * When this page saw a proposal's inputs go from all unspent to spent, by transaction id. Only a
   * change watched here counts: a proposal already spent when the page opened is judged at once.
   */
  const seenUnspent = new Set<string>();
  const spentSince = shallowRef<ReadonlyMap<string, number>>(new Map());
  watch([() => options.utxos.value, () => options.utxosKnown.value, () => listing.value], () => {
    if (!options.utxosKnown.value || !listing.value) return;
    const refs = new Set(options.utxos.value.map(([input]) => `${String(input.txId)}#${input.index}`));
    const next = trackSpentInputs(viewsOf(listing.value), refs, seenUnspent, spentSince.value, now());
    if (next) spentSince.value = next;
  });
  const chain = computed<VaultChainFacts>(() => ({
    ...(options.utxosKnown.value ? { utxoRefs: new Set(options.utxos.value.map(([input]) => `${String(input.txId)}#${input.index}`)) } : {}),
    ...(confirmed.value ? { confirmed: confirmed.value } : {}),
    ...(spentSince.value.size > 0 ? { spentSince: spentSince.value, nowMs: nowMs.value } : {}),
  }));
  const rows = computed<ProposalRow[]>(() => {
    const ctx = context.value;
    if (!ctx || !listing.value) return [];
    return viewsOf(listing.value).map(view => proposalRow(view, ctx, nowMs.value, chain.value));
  });

  let generation = 0;
  /** Transactions this page found on chain for the current vault: never asked about again. */
  let found = new Set<string>();
  /**
   * Records (GV-112) past their validity whose transaction the chain did not hold when asked: it can
   * never get there now, so it is not asked about again on this page (review finding: the batch grew
   * with every record).
   */
  let absent = new Set<string>();
  /** One lookup at a time: a block, a push and the timer asking together make one request. */
  let lookingUp = false;

  /**
   * Which of the proposals' transactions the chain holds, kept only when the bytes hash to the id.
   * Asked only where the answer can change what is shown (review finding: a lookup for every proposal,
   * every 15 seconds, became one request per id once one of them was not on chain): a proposal said to
   * be sent, or one whose inputs are no longer all in the vault. While every input is still there its
   * transaction cannot be on chain. A transaction found once is not asked about again on this page,
   * unless one of its inputs is back in the vault (a rollback): then it stays confirmed only while the
   * chain still serves it.
   */
  async function lookUpConfirmed(views: readonly ProposalView[], mine: number): Promise<void> {
    const record = options.record.value;
    if (!record || lookingUp) return;
    const refs = options.utxosKnown.value ? new Set(options.utxos.value.map(([input]) => `${String(input.txId)}#${input.index}`)) : undefined;
    const mayBeOnChain = (v: ProposalView): boolean => v.submitted || !refs || !(v.inputs ?? []).every(ref => refs.has(`${ref.txId}#${ref.index}`));
    // Found before, with an input back in the vault: asked about again (`rollbackRechecks`); it stays
    // confirmed only while the chain still serves it.
    const recheck = rollbackRechecks(views, found, refs);
    const ids = [...new Set([
      ...views.filter(mayBeOnChain).map(v => v.txId).filter((id): id is string => typeof id === 'string' && !found.has(id) && !absent.has(id)),
      ...recheck,
    ])];
    const pastValidity = new Set(views.filter(v => v.archived && v.expiresAt !== undefined && now() >= v.expiresAt * 1000).map(v => v.txId));
    if (ids.length === 0) {
      if (!confirmed.value) confirmed.value = new Set(found);
      return;
    }
    const reader = readerFactory(record.network);
    if (!reader) return;
    lookingUp = true;
    try {
      const served = await reader.txCbor(ids);
      if (mine !== generation) return;
      for (const id of ids) {
        const cbor = served.get(id);
        if (typeof cbor === 'string' && transactionIdOf(cbor.toLowerCase()) === id) found.add(id);
        else if (recheck.has(id)) found.delete(id);
        else if (pastValidity.has(id)) absent.add(id);
      }
      confirmed.value = new Set(found);
    } catch {
      // Not known: a proposal then shows what its frames say, never "confirmed".
    } finally {
      lookingUp = false;
    }
  }

  async function summarize(views: readonly ProposalView[], mine: number): Promise<void> {
    const ctx = context.value;
    const walletId = options.walletId.value;
    if (!ctx || walletId === undefined) return;
    // A record (GV-112) has no bundle: its row is named by its note, or by its state.
    for (const view of views.filter(v => v.status === 'open' && !v.archived && !summaries.value.has(v.proposalId)).slice(0, MAX_SUMMARIES)) {
      try {
        const detail = await client.get(walletId, view.vaultId, view.proposalId);
        if (mine !== generation || !detail.bundleText) continue;
        const bundle = parseUnsignedBundle(detail.bundleText);
        const review = await reviewBundle(bundle, ctx, { currentSlot: summarySlot(bundleExpirySlot(bundle), null), knownVaults: [] });
        const summary = rowSummary(review);
        if (summary && mine === generation) summaries.value = new Map(summaries.value).set(view.proposalId, summary);
      } catch {
        // No line for this row; its own page says why.
      }
    }
  }

  function take(next: ProposalListing, mine: number): void {
    if (mine !== generation) return;
    listing.value = next;
    state.value = 'ready';
    void lookUpConfirmed(viewsOf(next), mine);
    void summarize(next.proposals, mine);
  }

  /** Pulls the room and shows what it holds. `quiet` keeps the list on screen while it runs. */
  async function refresh(): Promise<void> {
    const walletId = options.walletId.value;
    const record = options.record.value;
    if (walletId === undefined || !record || syncing.value) return;
    const mine = generation;
    syncing.value = true;
    try {
      take(await client.sync(walletId, record.vaultId), mine);
    } catch {
      if (mine === generation && !listing.value) state.value = 'failed';
    } finally {
      syncing.value = false;
    }
  }

  async function load(): Promise<void> {
    const mine = ++generation;
    const walletId = options.walletId.value;
    const record = options.record.value;
    listing.value = undefined;
    context.value = undefined;
    confirmed.value = undefined;
    found = new Set();
    absent = new Set();
    summaries.value = new Map();
    state.value = 'loading';
    if (walletId === undefined || !record) return;
    try {
      context.value = await spendContextOf(record);
    } catch {
      // A wallet that is not an owner sees no proposals here; the tab says so through the room's reason.
      context.value = undefined;
    }
    try {
      // What this device holds first, so the tab is not empty while gero-sync answers.
      take(await client.list(walletId, record.vaultId), mine);
    } catch {
      if (mine === generation) state.value = 'failed';
      return;
    }
    await refresh();
  }

  watch([options.walletId, () => options.record.value?.vaultId, () => options.record.value?.manifest?.hash], () => { void load(); }, { immediate: true });
  useProposalPush(() => { void refresh(); });

  // A kept-alive tab (GerovaultTabPanel): hidden, it neither polls nor asks the chain; a push still
  // refreshes it. Shown again, one quiet refresh, without the loading state.
  let hidden = false;
  if (getCurrentInstance()) {
    onDeactivated(() => { hidden = true; });
    onActivated(() => {
      if (!hidden) return;
      hidden = false;
      nowMs.value = now();
      void refresh();
      if (listing.value) void lookUpConfirmed(viewsOf(listing.value), generation);
    });
  }

  if (options.timers !== false) {
    const uploading = computed(() => (listing.value?.proposals ?? []).some(p => p.unsent > 0));
    let last = now();
    let lastChainCheck = now();
    const timer = setInterval(() => {
      if (hidden) return;
      nowMs.value = now();
      // Sent and not seen on chain yet: ask the chain again every 15 seconds, apart from the room's pace.
      // A record's transaction is asked about on a block and on load only: one never seen would be asked forever.
      if (listing.value && rows.value.some(r => r.state === 'submitted' && !r.view.archived) && now() - lastChainCheck >= SUBMITTED_CHAIN_POLL_MS) {
        lastChainCheck = now();
        void lookUpConfirmed(viewsOf(listing.value), generation);
      }
      const due = uploading.value ? PROPOSAL_UPLOAD_POLL_MS : PROPOSAL_POLL_MS;
      if (now() - last >= due && room.value?.available) {
        last = now();
        void refresh();
      }
    }, 5000);
    if (getCurrentScope()) onScopeDispose(() => clearInterval(timer));
  }

  // A new block: ask the chain again a moment later, whatever the room did.
  const chainTick = useVaultChainTick();
  let settle: ReturnType<typeof setTimeout> | undefined;
  watch(chainTick, (next, previous) => {
    if (!next || next === previous || previous === undefined || hidden) return;
    clearTimeout(settle);
    settle = setTimeout(() => {
      settle = undefined;
      if (listing.value) void lookUpConfirmed(viewsOf(listing.value), generation);
    }, TIP_SETTLE_MS);
  });
  if (getCurrentScope()) onScopeDispose(() => clearTimeout(settle));

  return { state, syncing, room, rows, summaries, context, nowMs, refresh, reload: load };
}
