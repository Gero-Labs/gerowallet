import { MidnightGenerationQueue, clearMidnightNetworkCheckpoints } from '@/chains/midnight/midnightSyncGeneration';
import { checkPendingTx, keptRowsToCheck, keptRowsRetryDelay } from '@/chains/midnight/midnightPendingSends';
/**
 * Midnight Sync Service
 *
 * Bridges the chain-agnostic gero-sync WebSocket (`webSocketService`) into the
 * Midnight-specific store (`midnightStore`). Mirrors the role `sync.service.ts`
 * plays for Cardano — the WS handlers translate `WsSyncMessage` payloads into
 * `midnightActions.*` calls.
 *
 * Lifecycle:
 * - {@link start} on Midnight wallet login — opens a WS connection to gero-sync
 *   with `chain: "MIDNIGHT"`, registers the wallet's unshielded address, and
 *   marks the store active.
 * - {@link stop} on logout / chain switch — closes the WS and clears the store.
 *
 * What flows through this service (per gero-sync's PR #1 wire format):
 * - **SYNC** events with one or more `transactions` plus optional `block` /
 *   `account` / `utxos` fields → `midnightActions.applyTransaction` +
 *   `applyTipUpdate` + `updateBalances` + `setUtxos`
 * - **CATCH_UP_COMPLETE** (handled inside `webSocketService` — combined into a
 *   single SYNC dispatch from there)
 * - **ROLLBACK** — Midnight uses Substrate finality; reorgs are rare. We log
 *   and bump the sync state but don't aggressively delete history; the next
 *   subscription cycle resumes from a corrected `transactionId`.
 * - **FORCE_RESYNC** — admin-triggered; we clear and reconnect from block 0.
 *
 * The wallet's `walletManager.service.ts` is responsible for actually invoking
 * `start()` / `stop()` — see the chain-aware login/logout branch added in the
 * Midnight integration plan. This service intentionally has no knowledge of
 * the wallet's lifecycle; it's a pure bridge.
 */

import webSocketService from './websocket.service';
import { midnightActions, midnightStore } from '@/stores/midnightStore';
import { debugLog } from '@/utils/debug';
import { usageWorker } from '@/services/usageCounters/usageWorker';
import { Network } from '@/models/types';
import { getMidnightApi } from '@/api/midnight-api';
import { blockTimeToMs } from '@/chains/midnight/midnightDataFreshness';
import { MIDNIGHT_STATUS_POLL_MS, refreshMidnightWriteStatus } from '@/chains/midnight/midnightWriteStatus';
import { resolveMidnightChain } from '@/chains/midnight/midnightChainLedger';
import {
  REFRESH_CHECK_MS, hasDataToKeep, refreshProgressOf, refreshReasonOf, refreshTargetOf, refreshVerdict, type MidnightRefreshTracker,
} from '@/chains/midnight/midnightRefresh';
import { isNativeNight } from '@/chains/midnight/midnightTokenBalances';
import type {
  MidnightAddresses,
  MidnightBalances,
  MidnightTransaction,
  MidnightUnshieldedUtxo,
  DustGenerationStatus,
  DustRegistrationStatus,
} from '@/chains/midnight/midnightTypes';

/**
 * Map our project's `Network` constants to gero-sync's Midnight network keys.
 *
 * The wallet sends one of `Network.MAINNET | PREVIEW | PREPROD` ("Mainnet" /
 * "Preview" / "Preprod"); anything gero-sync doesn't list is rejected with WS
 * code 1011. gero-sync accepts `midnight-preview` once its
 * `MidnightSyncProvider.getSupportedNetworks()` lists it again (issue 1453);
 * until it deploys, live tip/tx push on Preview is refused with WS 1011 and
 * the Nexus-backed REST reads are unaffected.
 */
function toGeroSyncMidnightNetwork(network: string): string {
  switch (network) {
    case Network.MAINNET: return 'midnight-mainnet';
    case Network.PREVIEW: return 'midnight-preview';
    case Network.PREPROD: return 'midnight-preprod';
    default:
      // Already in gero-sync form, or an unknown value — pass through and let
      // the backend respond. Logged so failures are easy to diagnose.
      return network;
  }
}

interface WsSyncBlock {
  hash?: string;
  height?: number;
  time?: number;
}

/**
 * Indexer's parsed unshielded UTxO — what the GraphQL `unshieldedCreatedOutputs`
 * / `unshieldedSpentOutputs` arrays carry. gero-sync forwards these inside
 * `TxData.utxo` for Midnight (see PR7 in `MidnightUnshieldedTxSubscriber`).
 */
interface WsMidnightOutput {
  owner: string;
  value: string | number; // base units; NIGHT uses 6 decimals
  tokenType?: string;
  token_type?: string;
  intentHash?: string;
  intent_hash?: string;
  outputIndex?: number;
  output_index?: number;
  registeredForDustGeneration?: boolean;
  registered_for_dust_generation?: boolean;
}

/**
 * Raw entry shape for the CATCH_UP snapshot's `utxos` array — like
 * {@link WsMidnightOutput} but also carries `ctime` / `initialNonce`, which
 * the per-tx created/spent payloads don't. Fields are optional because the
 * payload is unvalidated JSON off the wire; {@link MidnightSyncService.parseUtxos}
 * defends against missing/malformed entries at runtime regardless of this type.
 */
interface WsMidnightUtxoSnapshot {
  owner?: string;
  value?: string | number;
  tokenType?: string;
  token_type?: string;
  intentHash?: string;
  intent_hash?: string;
  outputIndex?: number;
  output_index?: number;
  ctime?: number;
  initialNonce?: string;
  initial_nonce?: string;
  registeredForDustGeneration?: boolean;
  registered_for_dust_generation?: boolean;
}

interface WsSyncTx {
  tx_hash?: string;
  txHash?: string;
  cbor?: string;
  raw?: string;
  block_height?: number;
  blockHeight?: number;
  block_hash?: string;
  blockHash?: string;
  tx_timestamp?: number;
  txTimestamp?: number;
  /**
   * Indexer-side Midnight transactionId (gero-sync emits via SnakeCaseStrategy).
   * Used by the wallet to advance the persisted resume cursor so reconnects
   * skip already-applied history. Null on non-Midnight chains or older
   * gero-sync versions that don't emit it.
   */
  midnight_tx_id?: number;
  midnightTxId?: number;
  /**
   * Carries Midnight's parsed unshielded outputs from PR7+ gero-sync.
   * Snake_case keys come from the indexer; gero-sync re-serializes via
   * Jackson's SnakeCaseStrategy so both forms can appear depending on the
   * indexer schema's casing.
   */
  utxo?: {
    unshieldedCreatedOutputs?: WsMidnightOutput[];
    unshielded_created_outputs?: WsMidnightOutput[];
    unshieldedSpentOutputs?: WsMidnightOutput[];
    unshielded_spent_outputs?: WsMidnightOutput[];
  };
}

// Exported for the DApp Connector (background.ts) to normalize NIGHT balance
// keys against the same canonical zero-tokenType this file already uses to
// recognize NIGHT outputs — avoids a copy/pasted literal silently drifting.
export const NIGHT_TOKEN_TYPE_NULL = '0000000000000000000000000000000000000000000000000000000000000000';

interface WsAccountInfo {
  controlled_amount?: string;
  controlledAmount?: string;
  /** Midnight-specific (added in gero-sync's SyncPayload.AccountInfo). */
  dust_balance?: string;
  dust_generating?: string;
  dust_cap?: string;
  night_shielded?: string;
  night_registered?: string;
  dust_registration_status?: string;
  dust_generation_status?: string;
  dust_time_remaining_seconds?: number;
}

interface WsSyncMessage {
  type: string;
  block?: WsSyncBlock;
  transactions?: WsSyncTx[];
  account?: WsAccountInfo;
  utxos?: WsMidnightUtxoSnapshot[];
  addresses?: string[];
  [key: string]: unknown;
}

/**
 * An output's index within its transaction, or `null` when the payload didn't
 * carry a usable one.
 *
 * Do NOT default a missing index to `0`. The UTxO set is deduped on
 * `${intentHash}:${outputIndex}` (see `applyUtxoDeltas`), so defaulting buckets
 * every index-less output of a transaction under the same key — two genuinely
 * different UTxOs then collapse into one entry and the balance stops matching
 * the set.
 *
 * Skipping cannot drop a legitimate index 0: gero-sync selects `outputIndex`
 * in its GraphQL subscription and forwards the indexer's map verbatim, and the
 * Nexus-bound records serialize it as a boxed `Integer` under
 * `@JsonInclude(NON_NULL)` — so index 0 arrives as `0`, which is an integer and
 * passes this check. Only a missing, null, or non-numeric value returns `null`.
 */
export function resolveOutputIndex(
  o: { outputIndex?: number; output_index?: number },
): number | null {
  const raw = o.outputIndex ?? o.output_index;
  return Number.isInteger(raw) ? (raw as number) : null;
}

class MidnightSyncService {
  private active = false;
  private tipTimer: ReturnType<typeof setInterval> | null = null;
  /** Re-reads the network's write status (midnightWriteGate.ts) while the session lives. */
  private writeStatusTimer: ReturnType<typeof setInterval> | null = null;
  private tipRequest: Promise<void> | null = null;
  private readonly generationQueue = new MidnightGenerationQueue();
  private sessionEpoch = 0;
  private currentNetwork: string | null = null;
  private currentAddresses: MidnightAddresses | null = null;
  /** A rebuild after a reset or a forced resync (midnightRefresh.ts); null when none runs. */
  private refreshTracker: MidnightRefreshTracker | null = null;
  /** Re-checks a running rebuild; armed only while one runs. */
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  /** Looks kept sends up again after a lookup that gave no verdict; armed only then. */
  private keptRowsTimer: ReturnType<typeof setTimeout> | null = null;
  /** Lookups in a row that gave no verdict, for the retry's backoff. */
  private keptRowsAttempts = 0;

  /**
   * Start syncing a Midnight wallet. Idempotent — calling start while already
   * active for the same address is a no-op; switching networks/addresses
   * disconnects + reconnects via {@link webSocketService.connect}'s built-in
   * handover (`close()` → fresh `openConnection()`).
   *
   * @param network        Midnight network identifier (`Network.PREVIEW` etc.)
   * @param addresses      The wallet's three Midnight addresses; `unshielded` is
   *                       the one gero-sync uses to filter `unshieldedTransactions`
   * @param lastSyncedBlock Block height the wallet last saw — gero-sync resumes
   *                       events after this (passes through to the indexer's
   *                       per-address `transactionId` resume mechanism)
   */
  start(
    network: string,
    addresses: MidnightAddresses,
    lastSyncedBlock = 0,
  ): void {
    if (!addresses.unshielded) {
      debugLog('Midnight sync: refusing to start without unshielded address');
      return;
    }

    if (this.tipTimer) clearInterval(this.tipTimer);
    this.tipRequest = null;
    const sessionEpoch = ++this.sessionEpoch;
    this.currentNetwork = network;
    this.currentAddresses = addresses;

    midnightActions.setActive(addresses);
    midnightActions.setNetworkStatus('connecting');

    const geroSyncNetwork = toGeroSyncMidnightNetwork(network);

    // Persisted resume cursor: highest indexer txId the wallet already
    // applied. gero-sync uses it to open the indexer subscription at
    // (cursor + 1), skipping replay of already-known history. Null = fresh
    // install / cleared state → server falls back to full replay.
    //
    // Only trust the cursor when there's a preserved UTxO set to resume ON TOP
    // of. With a cursor but an empty UTxO set, gero-sync is caught up and sends
    // no snapshot, so the wallet would show 0 forever. An empty set means
    // either a genuinely-empty wallet or state an earlier empty-snapshot bug
    // zeroed — a full replay correctly recovers both by rebuilding the UTxO set
    // from transaction deltas. No UX cost: there's no fast balance to render
    // when the preserved set is empty anyway.
    const hasPreservedUtxos = midnightStore.utxos.length > 0;
    const midnightLastTxId = hasPreservedUtxos
      ? (midnightStore.lastMidnightTxId ?? null)
      : null;
    if (!hasPreservedUtxos && midnightStore.lastMidnightTxId != null) {
      debugLog('🌙 Midnight sync: cursor present but no preserved UTxOs — forcing full replay to rebuild balance');
    }
    debugLog(`🌙 Midnight sync start: resume cursor=${midnightLastTxId}`);

    webSocketService.connect(
      'MIDNIGHT',
      geroSyncNetwork,
      addresses.unshielded,
      lastSyncedBlock,
      {
        onSync: (data) => this.handleSync(data, sessionEpoch),
        onRollback: this.handleRollback.bind(this),
        onForceResync: this.handleForceResync.bind(this),
      },
      // No credentials concept for Midnight in v1 — `MidnightSyncProvider.buildAddressesFromCredentials`
      // returns empty by default. When per-address derivation arrives, this
      // is where role-specific public keys would flow.
      [],
      // `addresses` is BTC-only (CONTRACT-btc-wire.md); Midnight sends none.
      // MUST be passed explicitly so `midnightLastTxId` lands in its own slot.
      undefined,
      midnightLastTxId,
      // No shielded viewing key, ever: the server cannot read this wallet's
      // incoming shielded notes. Private balances come from the on-device
      // private sync (midnightPrivateSync), which trial-decrypts the public
      // zswap event stream locally.
    );

    this.active = true;
    debugLog(`🌙 Midnight sync started for ${addresses.unshielded} on ${network} (gero-sync key: ${geroSyncNetwork})`);

    // Keep recovering when startup fails or a generation reset clears the tip.
    // This is display metadata; fetching it must not mark wallet sync complete.
    void this.refreshTipFromNexus(network);
    this.tipTimer = setInterval(() => { void this.refreshTipFromNexus(network); }, 30_000);

    // Whether sends on this network are paused, read when the wallet opens and
    // every few minutes, so Send and Register show it before the password.
    // With it, which ledger the chain runs (its protocol version): the dApp
    // connector's synchronous checks and the pages read the last answer.
    if (this.writeStatusTimer) clearInterval(this.writeStatusTimer);
    const readStatus = () => {
      void refreshMidnightWriteStatus(network, { force: true });
      void resolveMidnightChain(network, { maxAgeMs: 0 }).catch(() => { /* fails closed where it is needed */ });
    };
    readStatus();
    this.writeStatusTimer = setInterval(readStatus, MIDNIGHT_STATUS_POLL_MS);
    // A rebuild that was running when this session last stopped picks up again,
    // also when the worker restarted in between (its snapshot is persisted).
    let restoringRefresh: Promise<unknown> = Promise.resolve();
    if (midnightStore.refreshing && midnightStore.refreshSnapshot) {
      this.trackRefresh(refreshTargetOf(midnightStore.refreshSnapshot.transactions), true);
    } else {
      restoringRefresh = midnightActions.restoreRefreshAfterRestart().then((restored) => {
        if (restored && this.sessionEpoch === sessionEpoch && midnightStore.refreshSnapshot && !this.refreshTracker) {
          this.trackRefresh(refreshTargetOf(midnightStore.refreshSnapshot.transactions), true);
        }
      }).catch(() => undefined);
    }
    // Then the pending sends, which aren't in the replay a restarted worker
    // starts with (midnightPendingSends.ts): put them back, and ask about any
    // that were kept through a reset and have no verdict yet. In this order, so
    // the restored refresh is in place before the pending rows land.
    this.keptRowsAttempts = 0;
    void restoringRefresh.then(() => midnightActions.restorePendingAfterRestart()).then(() => {
      if (this.sessionEpoch === sessionEpoch) void this.checkKeptPendingRows();
    });
  }

  private refreshTipFromNexus(network: string): Promise<void> {
    if (this.tipRequest) return this.tipRequest;
    const sessionEpoch = this.sessionEpoch;
    const identity = midnightStore.chainIdentity;
    const request = Promise.resolve().then(async () => {
      const block = await getMidnightApi(network).getLatestBlock();
      // Neither an old session nor a request spanning a reset may overwrite the
      // current display (the next poll retries after a reset); a newer pushed
      // tip is kept by applyBlockTip, which never moves the tip back.
      if (!this.active || this.currentNetwork !== network || this.sessionEpoch !== sessionEpoch
        || midnightStore.chainIdentity !== identity) return;
      this.applyBlockTip(block, 'latest');
    }).catch((error) => {
      debugLog('Midnight tip refresh from Nexus failed; will retry:', error);
    }).finally(() => {
      if (this.tipRequest === request) this.tipRequest = null;
    });
    this.tipRequest = request;
    return request;
  }

  /**
   * Where a block comes from decides what it may say about the tip:
   * - `sync`: gero-sync's cached chain tip on a frame without transactions
   *   (SYNC_CHECK_OK keep-alives, the SUBSCRIBE answer). The tip, seen now.
   * - `latest`: Nexus `/api/blocks/latest`. The tip, seen now.
   * - `transaction`: the block a transaction on the frame is in, NOT the tip.
   *   When the wallet opens, gero-sync replays its history, so this can be
   *   days old: stamped as seen now, it read as "Paused at block N (2d ago)"
   *   until the next real tip. It only moves the tip forward, and unstamped,
   *   so its age is unknown (never paused) until a tip read confirms it.
   *
   * No source moves the tip back within a chain identity (a reset clears the
   * tip first). A lower block is older news: a Nexus answer that lost a race
   * to a pushed tip, or gero-sync's tip cache while it replays the blocks it
   * missed during an indexer outage (MidnightBlockSubscriber resumes at the
   * last height + 1 and caches each replayed block as the tip). An equal
   * height re-stamps it, so a chain that really stopped still reads as paused.
   */
  private applyBlockTip(
    block: { height?: number; hash?: string | null; time?: number },
    source: 'sync' | 'latest' | 'transaction' = 'sync',
  ): void {
    // Height-only catch-up markers are cursors, not observed chain tips.
    if (!Number.isSafeInteger(block.height) || block.height! < 0
      || typeof block.hash !== 'string' || !block.hash) return;
    const height = block.height!;
    const known = midnightStore.tip.height;
    if (height < known || (source === 'transaction' && height === known)) return;
    midnightActions.applyTipUpdate({
      hash: block.hash,
      height,
      // `/api/blocks/latest` sends epoch seconds, sync frames may send milliseconds.
      timestamp: blockTimeToMs(block.time),
      // When this session saw it as the tip: a tip restored from storage has an
      // old stamp, and a transaction's block none; both read as unknown, not
      // paused (midnightDataFreshness.ts).
      ...(source === 'transaction' ? {} : { observedAt: Date.now() }),
    });
  }

  /**
   * Stop syncing — closes the WS, clears `midnightStore`, resets state.
   * Safe to call when not active (no-op).
   */
  stop(): void {
    if (this.tipTimer) clearInterval(this.tipTimer);
    this.tipTimer = null;
    if (this.writeStatusTimer) clearInterval(this.writeStatusTimer);
    this.writeStatusTimer = null;
    this.tipRequest = null;
    this.stopRefreshTracking();
    this.stopKeptRowsRetry();
    if (!this.active) return;
    webSocketService.close();
    midnightActions.setNetworkStatus('disconnected');
    midnightActions.clear();
    this.active = false;
    this.sessionEpoch += 1;
    this.currentNetwork = null;
    this.currentAddresses = null;
    debugLog('🌙 Midnight sync stopped');
  }

  /**
   * Force a full re-sync from block 0. Triggered when the dashboard's
   * "force resync" admin action fires, OR when the wallet detects local
   * state drift.
   *
   * Clears BOTH halves of the warm state so the resync is genuinely full:
   *   1. the gero-sync WS cursor + store UTxO/tx snapshot (resubscribe(0))
   *   2. the persisted SDK wallet-state blobs (dust/shielded serializeState
   *      snapshots) — otherwise the next send would `restore()` a stale
   *      cursor and the "resync" wouldn't actually re-walk from genesis.
   * Modelled after Dynamic.xyz's `resetWalletCache()` semantics.
   */
  forceResync(): void {
    if (!this.active) return;
    // The rebuild shows "Refreshing" over what was on screen (midnightRefresh.ts);
    // pending sends stay in the history it rebuilds (midnightPendingSends.ts).
    this.beginRefresh();
    midnightActions.clearHistoryKeepingPending();
    midnightActions.setUtxos([]);
    // Fire-and-forget: clearing the SDK state blobs is best-effort and must
    // not block the WS resubscribe. Clear ALL of them (no network scope) —
    // the persistence keys are namespaced by the SDK network id ('preprod'),
    // not the gero-sync slug ('midnight-preprod') we hold here, so scoping by
    // the wrong string would silently match nothing. A full resync clearing
    // every network's SDK cache is safe: the worst case is one extra cold
    // sync on another network's next send.
    void import('@/chains/midnight/midnightWalletStatePersistence')
      .then(({ clearAllWalletState }) => clearAllWalletState())
      .catch(() => { /* non-fatal */ });
    webSocketService.resubscribe(0);
  }

  isActive(): boolean {
    return this.active;
  }

  // ---------------------------------------------------------------- refreshing

  /** Keep what is on screen through a forced resync, and watch for the rebuild's end. */
  private beginRefresh(): void {
    const target = refreshTargetOf(midnightStore.refreshSnapshot?.transactions ?? midnightStore.transactions);
    midnightActions.beginRefresh(null);
    this.trackRefresh(target, true);
  }

  /** Start (or restart) watching a rebuild the store is showing as "Refreshing". */
  private trackRefresh(target: string | null, sameChain: boolean): void {
    if (!midnightStore.refreshing) {
      this.stopRefreshTracking();
      return;
    }
    const now = Date.now();
    this.refreshTracker = { startedAt: now, lastFrameAt: now, lastTxAt: now, target, sameChain };
    this.scheduleRefreshCheck();
    // Kept sends are looked up when this rebuild ends, not before.
    this.stopKeptRowsRetry();
  }

  private stopRefreshTracking(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.refreshTracker = null;
  }

  private scheduleRefreshCheck(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      this.checkRefresh();
    }, REFRESH_CHECK_MS);
  }

  /** Ends the refresh when the rebuild is complete, or marks it stalled; re-arms while it runs. */
  private checkRefresh(): void {
    const tracker = this.refreshTracker;
    if (!tracker) return;
    if (!midnightStore.refreshing) {
      this.stopRefreshTracking();
      return;
    }
    const verdict = refreshVerdict(tracker, midnightStore.transactions, Date.now(), midnightStore.networkStatus === 'connected');
    if (verdict === 'done') {
      this.stopRefreshTracking();
      midnightActions.endRefresh();
      // Only now, with the rebuild done, ask about the sends kept through the reset.
      this.keptRowsAttempts = 0;
      void this.checkKeptPendingRows();
      return;
    }
    // Counted once per stall, when the refresh turns stalled: the code only.
    if (verdict === 'stalled' && midnightStore.refreshing?.stalled !== true) void usageWorker.error('sync_stalled');
    midnightActions.setRefreshStatus({ stalled: verdict === 'stalled' });
    if (!this.refreshTimer) this.scheduleRefreshCheck();
  }

  /**
   * Look up each send kept through a chain reset (midnightPendingSends.ts):
   * confirmed or rejected settles the row; not found by an indexer past the
   * send's time to live marks it "didn't go through". A lookup that gave no
   * verdict (failed, or too early) leaves the row and tries again later, with
   * a backoff, while this session runs; the next session start or rebuild end
   * tries too. Rows keyed by an extrinsic hash can't be looked up and stay
   * "Not confirmed". Never while a rebuild runs.
   */
  private async checkKeptPendingRows(): Promise<void> {
    const network = this.currentNetwork;
    if (!network || midnightStore.refreshing) return;
    const rows = keptRowsToCheck(midnightStore.transactions);
    if (!rows.length) return;
    const epoch = this.sessionEpoch;
    const api = getMidnightApi(network);
    const undecided: typeof rows = [];
    let failed = false;
    for (const tx of rows) {
      const current = () => this.sessionEpoch === epoch && !midnightStore.refreshing;
      const outcome = await checkPendingTx((query, variables) => api.graphql(query, variables), tx, current);
      if (!current()) return;
      if (outcome === 'notFound') midnightActions.markPendingNotIncluded(tx.hash, tx.token);
      else if (outcome === 'confirmed' || outcome === 'failed') midnightActions.settlePendingTx(tx.hash, tx.token, outcome);
      else {
        undecided.push(tx);
        if (outcome === 'unknown') failed = true;
      }
    }
    if (!undecided.length) {
      this.keptRowsAttempts = 0;
      return;
    }
    const delay = keptRowsRetryDelay(undecided, this.keptRowsAttempts, failed, Date.now());
    this.keptRowsAttempts += 1;
    if (delay === null) return;
    this.stopKeptRowsRetry();
    this.keptRowsTimer = setTimeout(() => {
      this.keptRowsTimer = null;
      if (this.sessionEpoch === epoch) void this.checkKeptPendingRows();
    }, delay);
  }

  private stopKeptRowsRetry(): void {
    if (this.keptRowsTimer) clearTimeout(this.keptRowsTimer);
    this.keptRowsTimer = null;
  }

  /** A frame arrived for a running rebuild: any frame shows the connection lives; one with transactions moves it. */
  private noteRefreshFrame(data: WsSyncMessage | null, appliedTransactions: boolean): void {
    const tracker = this.refreshTracker;
    if (!tracker) return;
    const now = Date.now();
    tracker.lastFrameAt = now;
    if (appliedTransactions) tracker.lastTxAt = now;
    const progress = refreshProgressOf(data as Record<string, unknown> | null);
    if (progress !== null) midnightActions.setRefreshStatus({ progress });
    if (appliedTransactions) this.checkRefresh();
  }

  /** The Midnight network this service is currently syncing, or `null` if stopped. */
  getNetwork(): string | null {
    return this.currentNetwork;
  }

  /** The addresses currently being watched, or `null` if stopped. */
  getAddresses(): MidnightAddresses | null {
    return this.currentAddresses;
  }

  // ---------------------------------------------------------------- handlers

  private async handleSync(data: WsSyncMessage, sessionEpoch = this.sessionEpoch): Promise<void> {
    const network = this.currentNetwork;
    if (!network) return;
    const scope = this.currentAddresses?.unshielded;
    const isActive = () => this.active && this.sessionEpoch === sessionEpoch
      && this.currentNetwork === network && this.currentAddresses?.unshielded === scope;
    // Any frame, keep-alives included, shows a running rebuild's connection is alive.
    if (isActive()) this.noteRefreshFrame(data, false);
    await this.generationQueue.enqueue(data, toGeroSyncMidnightNetwork(network),
      () => midnightStore.chainIdentity, isActive,
      async (identity) => {
        await clearMidnightNetworkCheckpoints(identity.network);
        if (!isActive()) return;
        // Taken before the wipe: what the rebuild must bring back before it counts as done.
        // A worker that restarted holds none of the history (its own pending sends at
        // most), so it keeps what the previous worker persisted, read at boot.
        const previous = midnightStore.chainIdentity;
        const inMemory = midnightStore.refreshSnapshot
          || hasDataToKeep(midnightStore.balances, midnightStore.transactions);
        const persisted = inMemory ? null : await midnightActions.persistedRefreshSnapshot();
        if (!isActive()) return;
        const target = refreshTargetOf(midnightStore.refreshSnapshot?.transactions
          ?? (inMemory ? midnightStore.transactions : persisted?.transactions ?? []));
        midnightActions.resetChainState(identity, { reason: refreshReasonOf(data as Record<string, unknown>), persisted });
        this.trackRefresh(target, !previous || previous.genesisHash === identity.genesisHash);
      }, () => this.applySync(data));
    // Once this worker holds the wallet's data itself, the previous worker's
    // record read at boot is no longer needed (midnightStore.ts).
    if (isActive() && hasDataToKeep(midnightStore.balances, midnightStore.transactions)) midnightActions.releaseBootRecord();
    if (isActive() && midnightStore.tip.hash === null) void this.refreshTipFromNexus(network);
  }

  private async applySync(data: WsSyncMessage): Promise<void> {
    // 1) Tip update. A frame with transactions names THEIR block (gero-sync
    // MidnightUnshieldedTxSubscriber), which in a replay is not the tip.
    if (data.block) {
      const carriesTransactions = Array.isArray(data.transactions) && data.transactions.length > 0;
      this.applyBlockTip(data.block, carriesTransactions ? 'transaction' : 'sync');
    }

    // 2) Transactions — UTxO-set model: add created outputs owned by us,
    // remove spent outputs owned by us, idempotently keyed by
    // (intentHash, outputIndex). Balance is then re-derived from the set
    // inside `applyUtxoDeltas` so history replays + reconnects can't drift
    // the balance up or down (was the old delta-running bug class).
    //
    // Deltas are applied PER TRANSACTION (removals first, inside the store).
    // Aggregating across the whole batch collapses tx ordering and broke
    // same-key respends: DUST registration spends and re-creates the SAME
    // (intentHash, outputIndex) — just flagged — and the aggregated
    // adds-first pass zeroed the balance on every registration.
    if (Array.isArray(data.transactions) && data.transactions.length > 0) {
      const myUnshielded = this.currentAddresses?.unshielded ?? '';
      for (const rawTx of data.transactions) {
        // One row per token color moved for us — a tx can carry NIGHT and a
        // custom color (e.g. USDM) at once, and each needs its own amount.
        const txs = this.parseTx(rawTx, myUnshielded);
        for (const tx of txs) midnightActions.applyTransaction(tx);
        // gero-sync's per-tx WS payload carries `midnight_tx_id` (snake-cased
        // from SyncPayload.TxData.midnightTxId). Advancing the cursor per tx
        // is safe — the store only moves it forward.
        const txId = rawTx.midnight_tx_id ?? rawTx.midnightTxId;
        const maxTxId = typeof txId === 'number' ? txId : undefined;
        if (!myUnshielded) {
          if (maxTxId !== undefined) {
            midnightActions.applyUtxoDeltas({ added: [], removed: [], maxTxId });
          }
          continue;
        }
        const added: MidnightUnshieldedUtxo[] = [];
        const removed: Array<{ intentHash: string; outputIndex: number }> = [];
        for (const o of this.readOutputs(rawTx, 'created')) {
          if (o.owner !== myUnshielded) continue;
          // Mirrors the removal loop's guard below: a created output with no
          // intentHash would key into the store's byKey map as `":<index>"`,
          // sharing that bucket with every other intentHash-less output at
          // the same index — and since the removal loop also refuses to
          // enqueue a removal without an intentHash, that entry could never
          // be targeted for removal again.
          const intentHash = o.intentHash ?? o.intent_hash ?? '';
          if (!intentHash) {
            // Unproven premise: no in-repo fixture confirms `intent_hash` is
            // always present in the wire payload. Log so a real drop is
            // observable instead of silent — owner truncated, no key material.
            debugLog(`🌙 Midnight delta: created output missing intentHash, skipped — owner=${o.owner.slice(0, 12)}… tokenType=${o.tokenType ?? o.token_type ?? ''}`);
            continue;
          }
          // The index half of that same key, guarded the same way. Defaulting a
          // missing index to 0 buckets every index-less output of this tx under
          // `<intentHash>:0`, and the store's dedup then collapses genuinely
          // different UTxOs into one entry. With every color admitted below,
          // that silently swaps a NIGHT holding for a token one and leaves the
          // NIGHT value stranded in `nightUnshielded`. See resolveOutputIndex.
          const outputIndex = resolveOutputIndex(o);
          if (outputIndex === null) {
            debugLog(`🌙 Midnight delta: created output missing outputIndex, skipped — owner=${o.owner.slice(0, 12)}… tokenType=${o.tokenType ?? o.token_type ?? ''}`);
            continue;
          }
          // Admit every token color, matching the CATCH_UP snapshot path
          // (parseUtxos applies no token filter). Without this the delta path
          // removed spent token UTxOs but never re-added received ones, so
          // token balances decayed toward zero over a live session.
          //
          // `nightUnshielded` stays native-only: the delta path filters via
          // isNight() before touching balanceDelta, and the snapshot re-sum
          // below applies its own native check.
          added.push(this.outputToUtxo(o, outputIndex));
        }
        for (const o of this.readOutputs(rawTx, 'spent')) {
          if (o.owner !== myUnshielded) continue;
          // tokenType filter not needed for removal — the created loop above
          // now admits every color too, so any owned UTxO we could spend has
          // a matching key to remove; if we somehow never saw it created,
          // the remove is a no-op against an absent key.
          const intentHash = o.intentHash ?? o.intent_hash ?? '';
          const outputIndex = resolveOutputIndex(o);
          // Same reasoning as the created loop: a fabricated index would target
          // an unrelated UTxO for removal. The matching add was skipped for the
          // same reason, so there is nothing in the set to remove anyway.
          if (intentHash && outputIndex !== null) removed.push({ intentHash, outputIndex });
        }
        if (added.length > 0 || removed.length > 0 || maxTxId !== undefined) {
          midnightActions.applyUtxoDeltas({ added, removed, maxTxId });
        }
      }
    }

    // 3) UTXOs — bulk-replace path used by CATCH_UP_COMPLETE's absolute
    // snapshot. Re-derive balance from the new set to keep nightUnshielded
    // consistent with the UTxO source of truth.
    //
    // ONLY when the snapshot actually carries UTxOs. A caught-up keep-alive
    // (SYNC_CHECK_OK) is forwarded here as `{...data, type:'SYNC'}` with
    // `utxos: []`; `[]` is truthy and passes the websocket-layer guard, so it
    // reached this branch and `setUtxos([])` + a from-scratch re-sum zeroed the
    // preserved NIGHT balance on every same-wallet re-login (the "0 tNIGHT but
    // history/graph still show" bug). The genuinely-emptied-to-zero case is
    // already handled by the per-transaction deltas in section 2, so skipping
    // the empty snapshot here loses nothing.
    if (Array.isArray(data.utxos) && data.utxos.length > 0) {
      const parsed = this.parseUtxos(data.utxos);
      midnightActions.setUtxos(parsed);
      let night = 0n;
      for (const u of parsed) {
        const tt = u.tokenType ?? '';
        if (isNativeNight(tt)) night += u.value;
      }
      midnightActions.updateBalances({ nightUnshielded: night });
    }

    // 4) Account info — pull out DUST/registered/shielded fields. We DON'T
    // accept `nightUnshielded` from this path (gero-sync's MidnightSyncProvider
    // already leaves `controlledAmount` unset for exactly this reason — the
    // sync-events-derived UTxO set is authoritative for that field).
    if (data.account) {
      this.applyAccountInfo(data.account);
    }

    midnightActions.markSynced();
    midnightActions.setNetworkStatus('connected');
    this.noteRefreshFrame(data, Array.isArray(data.transactions) && data.transactions.length > 0);
  }

  private async handleRollback(data: WsSyncMessage): Promise<void> {
    debugLog('🌙 Midnight rollback received', data);
    // Substrate uses GRANDPA finality; reorgs before finalization are possible
    // but rare. Conservative response: mark connection as connecting, wait for
    // the next SYNC to bring us back. Detailed rollback handling (drop affected
    // txs from history) is a follow-up — for v1, the per-address subscription's
    // resume mechanism on the gero-sync side replays correct state.
    midnightActions.setNetworkStatus('connecting');
  }

  private async handleForceResync(): Promise<void> {
    debugLog('🌙 Midnight force resync triggered');
    this.beginRefresh();
    midnightActions.clearHistoryKeepingPending();
    midnightActions.setUtxos([]);
    midnightActions.setNetworkStatus('connecting');
  }

  // ---------------------------------------------------------------- parsers

  /**
   * One row PER TOKEN COLOR moved for our address in this tx — a single tx
   * can carry NIGHT and a custom color (e.g. USDM) at once, and each needs
   * its own net amount, its own send/receive classification and its own
   * counterparty. (Previously this hardcoded `token: 'NIGHT'` and summed
   * only native outputs, so a USDM-only tx rendered as "Received +0.00
   * NIGHT" — wrong token AND wrong amount.)
   *
   * A tx that doesn't touch our address on either side (created or spent)
   * yields no rows at all, rather than a phantom net-zero "receive".
   */
  private parseTx(raw: WsSyncTx, myUnshielded: string): MidnightTransaction[] {
    const hash = raw.txHash ?? raw.tx_hash;
    if (!hash) return [];

    const created = this.readOutputs(raw, 'created');
    const spent = this.readOutputs(raw, 'spent');

    // Every color touched by an output we own, on either side. Canonicalized
    // through isNativeNight so an all-zero color of non-canonical length and
    // an empty string collapse into the SAME "NIGHT" bucket instead of
    // spuriously splitting into two rows.
    const colors = new Set<string>();
    for (const o of created) {
      if (o?.owner === myUnshielded) colors.add(this.canonicalColor(o));
    }
    for (const o of spent) {
      if (o?.owner === myUnshielded) colors.add(this.canonicalColor(o));
    }
    if (colors.size === 0) return [];

    const timestamp = raw.txTimestamp ?? raw.tx_timestamp ?? 0;
    const blockHeight = raw.blockHeight ?? raw.block_height;
    const rawHex = raw.raw ?? raw.cbor;

    const rows: MidnightTransaction[] = [];
    for (const color of colors) {
      const isNight = isNativeNight(color);

      // Categorize as send / receive from outputs of THIS color: if any
      // matching output's owner is us, it's a receive (or self-send change).
      // If there are spent outputs of this color owned by us but no created
      // ones, it's a pure send.
      const receivedAmount = this.sumOutputsForOwnerAndColor(created, myUnshielded, color);
      const spentAmount = this.sumOutputsForOwnerAndColor(spent, myUnshielded, color);
      const netAmount = receivedAmount - spentAmount;

      let type: MidnightTransaction['type'] = 'receive';
      if (netAmount < 0n) type = 'send';
      // Net zero with value spent: everything of this color we put in came
      // back to us, i.e. a transfer to our own address. Not a send — nothing
      // left the wallet — and the row cannot name the amount: the payment and
      // the change are both just outputs we own, in canonical order.
      // applyTransaction keeps the amount the pending row recorded at send
      // time, which is the one thing that does know it.
      else if (netAmount === 0n && spentAmount > 0n) type = 'self';

      // DUST registration: net-zero NIGHT self-respend where every created
      // NIGHT output we own comes back flagged registeredForDustGeneration.
      // Without this it would render as a plain self-transfer. Registration
      // only ever concerns NIGHT (the mapping validator), so this never
      // fires for a custom color's row.
      if (isNight && netAmount === 0n && spentAmount > 0n) {
        const ownCreated = created.filter(
          (o) => o?.owner === myUnshielded && this.canonicalColor(o) === color,
        );
        const allRegistered = ownCreated.length > 0 && ownCreated.every(
          (o) => (o.registeredForDustGeneration ?? o.registered_for_dust_generation) === true,
        );
        if (allRegistered) type = 'register_dust';
      }

      // For sends, surface the recipient (largest output of THIS color NOT
      // owned by us) so history can render "To: mn_addr_…". Picking from the
      // matching color, not always NIGHT, is what keeps a USDM send from
      // showing whatever NIGHT change output happened to be largest. A
      // receive can't reliably name the sender from a per-address unshielded
      // subscription — the spent inputs aren't ours to inspect — so
      // counterparty stays empty there.
      let counterparty = '';
      if (type === 'send') {
        let best = 0n;
        for (const o of created) {
          if (!o || o.owner === myUnshielded) continue;
          if (this.canonicalColor(o) !== color) continue;
          const v = this.toBig(o.value);
          if (v > best) { best = v; counterparty = o.owner; }
        }
      }

      rows.push({
        hash,
        type,
        token: isNight ? 'NIGHT' : color,
        // Net amount in base units. Positive = received, negative = sent.
        // The UI displays absolute value with a +/- sign based on `type`.
        amount: netAmount < 0n ? -netAmount : netAmount,
        counterparty,
        timestamp,
        status: 'confirmed',
        // Midnight fees are paid in DUST, not NIGHT/other colors, and the
        // unshielded subscription doesn't carry the DUST fee — leave 0 until
        // gero-sync forwards it (tracked as a tx-history followup).
        fee: 0n,
        blockHeight,
        isShielded: false, // gero-sync's per-address subscription delivers unshielded only
        raw: rawHex,
      });
    }
    return rows;
  }

  /** Canonical color key for an output: NIGHT_TOKEN_TYPE_NULL for any native-NIGHT
   * spelling (see isNativeNight), the raw color hex otherwise. */
  private canonicalColor(o: WsMidnightOutput): string {
    const tt = o.tokenType ?? o.token_type ?? '';
    return isNativeNight(tt) ? NIGHT_TOKEN_TYPE_NULL : tt;
  }

  /**
   * Map a gero-sync WS output payload to the wallet's UTxO record.
   *
   * `outputIndex` is resolved and validated by the caller (see
   * `resolveOutputIndex`), which skips the output entirely when it has none —
   * so the record this builds always carries a real dedup key rather than a
   * fabricated `0`.
   */
  private outputToUtxo(o: WsMidnightOutput, outputIndex: number): MidnightUnshieldedUtxo {
    return {
      owner: o.owner,
      tokenType: o.tokenType ?? o.token_type ?? '',
      value: this.toBig(o.value),
      intentHash: o.intentHash ?? o.intent_hash ?? '',
      outputIndex,
      ctime: undefined,
      initialNonce: '',
      registeredForDustGeneration:
        o.registeredForDustGeneration ?? o.registered_for_dust_generation ?? false,
    };
  }

  private readOutputs(raw: WsSyncTx, kind: 'created' | 'spent'): WsMidnightOutput[] {
    const u = raw.utxo;
    if (!u) return [];
    if (kind === 'created') {
      return u.unshieldedCreatedOutputs ?? u.unshielded_created_outputs ?? [];
    }
    return u.unshieldedSpentOutputs ?? u.unshielded_spent_outputs ?? [];
  }

  /** Sum outputs owned by `owner` whose canonical color matches `color` (see {@link canonicalColor}). */
  private sumOutputsForOwnerAndColor(outputs: WsMidnightOutput[], owner: string, color: string): bigint {
    let sum = 0n;
    for (const o of outputs) {
      if (!o || o.owner !== owner) continue;
      if (this.canonicalColor(o) !== color) continue;
      sum += this.toBig(o.value);
    }
    return sum;
  }

  private parseUtxos(raw: WsMidnightUtxoSnapshot[]): MidnightUnshieldedUtxo[] {
    return raw
      .map((u): MidnightUnshieldedUtxo | null => {
        if (!u || typeof u !== 'object') return null;
        return {
          owner: u.owner ?? '',
          tokenType: u.token_type ?? u.tokenType ?? '',
          value: this.toBig(u.value),
          intentHash: u.intent_hash ?? u.intentHash ?? '',
          outputIndex: u.output_index ?? u.outputIndex ?? 0,
          ctime: u.ctime,
          initialNonce: u.initial_nonce ?? u.initialNonce ?? '',
          registeredForDustGeneration:
            !!(u.registered_for_dust_generation ?? u.registeredForDustGeneration),
        };
      })
      .filter((u): u is MidnightUnshieldedUtxo => u !== null);
  }

  private applyAccountInfo(account: WsAccountInfo): void {
    // Map snake_case (from gero-sync's JsonNaming) to Midnight balance fields.
    //
    // NOTE: `controlledAmount` is intentionally NOT mapped to nightUnshielded.
    // gero-sync's MidnightSyncProvider also doesn't set it for the same reason:
    // nightUnshielded is the wallet's sync-events-derived UTxO sum (full set,
    // not just registered ones), so an account-info override would clobber it
    // with a different / partial value.
    const balances: Partial<MidnightBalances> = {};

    const dust = account.dust_balance;
    if (dust !== undefined) balances.dust = this.toBig(dust);

    const dustGen = account.dust_generating;
    if (dustGen !== undefined) balances.dustGenerating = this.toBig(dustGen);

    const nightShielded = account.night_shielded;
    if (nightShielded !== undefined) balances.nightShielded = this.toBig(nightShielded);

    const nightRegistered = account.night_registered;
    if (nightRegistered !== undefined) balances.nightRegistered = this.toBig(nightRegistered);

    if (Object.keys(balances).length > 0) {
      midnightActions.updateBalances(balances);
    }

    // Optional dust state — only build it if all the relevant fields are present.
    const dustGenStatus = account.dust_generation_status;
    const dustRegStatus = account.dust_registration_status;
    if (dustGenStatus || dustRegStatus) {
      midnightActions.setDustState({
        status: (dustGenStatus as DustGenerationStatus) ?? 'empty',
        current: this.toBig(account.dust_balance),
        cap: this.toBig(account.dust_cap),
        generationRate: this.toBig(account.dust_generating),
        timeRemainingSeconds: account.dust_time_remaining_seconds ?? null,
        registrationStatus: (dustRegStatus as DustRegistrationStatus) ?? 'Unregistered',
      });
    }
  }

  private toBig(value: unknown): bigint {
    if (typeof value === 'bigint') return value;
    if (typeof value === 'number') return BigInt(Math.trunc(value));
    if (typeof value === 'string' && value.length > 0) {
      try { return BigInt(value); } catch { return 0n; }
    }
    return 0n;
  }
}

const midnightSyncService = new MidnightSyncService();
export default midnightSyncService;
