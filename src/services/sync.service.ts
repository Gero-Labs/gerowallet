import { readMusashiRegistration } from '@/utils/musashiHistory';
import Dexie, { IndexableType, Table } from 'dexie';
import { Api } from '@/api/api';
import { Tip, Blockchain, Provider, Network } from '@/models/types';
import LoadingState from '@/stores/loading';
import NetworkStore from '@/stores/networkStore';
import { chunkArray } from 'array-chunk-by-size';
import type { Cardano } from '@cardano-sdk/core';
import { AxiosResponse } from 'axios';
import { parseHttpError } from '@/shared/utils/parser';
import { WalletBg } from '@/chrome/walletBg';
import type { LegacyTxRecord, TransactionConfirmation } from '@/chrome/serialization';
import { debugLog } from '@/utils/debug';
import { notifyHooks } from '@/services/notify/notifyHooks';
import { historyCheckpoint } from '@/services/historyCheckpoint';
import blockchainApi from '@/api/blockchain-api';
import webSocketService, { type WsSyncMessage } from '@/services/websocket.service';
import { isBitcoinCursorFrame } from '@/chains/bitcoin/bitcoinWire';
import {
  BITCOIN_WATCHED_TYPE_COUNT,
  requiredBitcoinWatchDepth,
  usedBitcoinDerivations,
} from '@/chains/bitcoin/bitcoinWatchDepth';
import { convertNexusUtxos } from '@/services/nexusUtxo';
import WalletStore, {
  dappStakedLockedLovelace,
  emptySolanaState,
  flushWalletStorePersistence,
  totalListedLockedLovelace,
  totalUnconfirmedLovelace,
  walletStore,
  withdrawableRewards,
  type SolanaWalletState,
} from '@/stores/walletStore';
import { mergeSolanaTransactions, parseSolanaSyncMessage, type SolanaWireMessage } from '@/chains/solana/solanaWireSync';
import { SOLANA_NFT_BATCH, solanaNftCandidates, solanaNftMintsToRead, type SolanaNft } from '@/chains/solana/solanaNfts';
import { SolanaApi } from '@/api/solana-api';
import type { BitcoinTip } from '@/stores/networkStore';
import {
  convertBtcUtxos,
  convertBtcTransactions,
  mergeBtcTransactions,
  type BtcTx,
  type BtcUtxo,
  type BtcAccount,
} from '@/chains/bitcoin/bitcoinWireSync';
import { forgetConfirmedSends } from '@/chains/bitcoin/sendRecords';
import type { UnifiedTransaction } from '@/chains/bitcoin/bitcoinTransactionParser';
import { getStakeRegistrationState, StakeAccountError } from '@/shared/utils/stakeRegistration';
import { decodeConfirmedTransaction } from '@/shared/utils/confirmedTransaction';
import { StakeAccountExpectations } from '@/services/stakeAccountExpectations';

/** A Solana message that changes nothing but the sync time rewrites the store at most this often. */
export const SOLANA_LAST_SYNC_MIN_INTERVAL_MS = 30_000;

/**
 * SyncService handles all wallet synchronization operations
 * Manages blockchain sync, account info, transactions, assets, and rewards
 */
export class SyncService {
  private decodeHistory(cbor: string, hash: string) {
    const decoded = decodeConfirmedTransaction(cbor, hash);
    if (this.walletBg.network !== Network.MUSASHI || 'body' in decoded) return decoded;
    // The confirmed decoder already checked the exact body hash. Enrich only the
    // registration shape we know. Other unknown certificates keep the verified ID.
    try {
      return readMusashiRegistration(cbor, hash);
    } catch {
      return decoded;
    }
  }

  private walletBg: WalletBg | null = null;
  private api: Api;
  // Track when each unresolved confirmation is due. Frequent tip pushes share the global throttle.
  private cborHealAttempted = new Map<string, { block: string; retryAt: number; delay: number }>();
  private lastCborHealAt = 0;
  private rewardsRefreshInFlight: Promise<void> | null = null;
  private lastRewardsAttemptAt: number | null = null;
  private lastRewardsRefreshAt: number | null = null;
  private lastRewardsEpoch: number | undefined;
  private lastRewardsSum: string | undefined;
  private stakeAccountRefreshInFlight: Promise<unknown> | null = null;
  private lastStakeAccountRepairAt: number | null = null;
  private lastStakeAccountRefreshAt: number | null = null;
  private readonly stakeAccountExpectations = new StakeAccountExpectations();
  private stakeCertificateRefreshRunning = false;

  constructor(walletBg: WalletBg) {
    this.walletBg = walletBg;
    this.api = walletBg.api;
  }

  private rebuilding: Promise<void> | null = null;

  private historyAddress(): string {
    return this.walletBg.isEnterpriseAddress() || this.walletBg.type === 'Google'
      ? this.walletBg.baseAddress
      : this.walletBg.stakeAddress;
  }

  private async requestRest(tip: Tip, from: number, account?: Awaited<ReturnType<WalletBg['getAccountInfo']>>) {
    await this.syncGenesis();
    return blockchainApi.syncRest({
      chain: Object.keys(Blockchain).find(key => Blockchain[key] === this.walletBg.chain),
      network: Object.keys(Network).find(key => Network[key] === this.walletBg.network),
      provider: Provider[this.walletBg.provider],
      from,
      to: tip,
      address: this.historyAddress(),
      rewards_sum: account?.rewards_sum || '0',
      controlled_amount: account?.controlled_amount || '0',
      withdrawable_amount: account?.withdrawable_amount || '0',
      epoch: await this.walletBg.getEpochProtocolIfNotExists(tip.epoch),
    });
  }

  /**
   * Perform a fast REST sync to get latest blockchain data immediately
   * This is useful during wallet login to prevent tip-related errors
   * @param tip - Optional blockchain tip to sync to
   */
  async syncViaRest(tip?: Tip) {
    // Bitcoin and Solana wallets don't use the Gero backend (Cardano) sync service
    if (this.walletBg?.chain === Blockchain.BITCOIN || this.walletBg?.chain === Blockchain.SOLANA) {
      return;
    }

    try {
      if (!tip) {
        tip = await this.api.getTip();
      }

      const lastSyncInfo = await this.walletBg.getLastSyncInfo();
      if (!lastSyncInfo) {
        LoadingState.setRestoring(true);
        try {
          await this.walletBg.restore(tip);
        } finally {
          LoadingState.setRestoring(false);
        }
        return;
      }

      // Only sync if tip is newer
      if (tip.height <= lastSyncInfo['height']) {
        debugLog('syncViaRest: Tip is not newer, skipping sync');

        // IMPORTANT: Even if we skip sync, we MUST set the tip in NetworkStore
        // to prevent "Cannot read properties of null (reading 'slot')" errors
        NetworkStore.setTip({
          blockNo: tip.height,
          slot: tip.slot,
          hash: tip.hash,
          time: tip.time ? tip.time * 1000 : undefined,
          epoch: tip.epoch,
          epoch_slot: tip.epoch_slot || 0,
        });
        return;
      }

      const account = await this.walletBg.getAccountInfo();
      const from = (await this.getLatestTransactionBlockHeight()) + 1 || 0;
      const syncResponse = await this.requestRest(tip, from, account);
      // Process the sync response
      if (syncResponse && syncResponse.success) {
        await this.setSync(syncResponse);
      } else {
        console.warn('REST sync returned unsuccessful response:', syncResponse);
      }
    } catch (err) {
      console.error('syncViaRest error:', err);
      debugLog(err);
    }
  }

  /** Explicit refreshes may run at the current tip. Never discard history while fetching. */
  resync(): Promise<void> {
    if (!this.rebuilding) {
      this.rebuilding = this.rebuildHistory().finally(() => { this.rebuilding = null; });
    }
    return this.rebuilding;
  }

  private async rebuildHistory(): Promise<void> {
    const startTime = Date.now();
    LoadingState.setRestoring(true);
    LoadingState.setProgress(5);
    LoadingState.setText('Syncing wallet data...');
    try {
      if (webSocketService.isConnected()) {
        webSocketService.pauseSyncCheck();
        try {
          if (this.walletBg.chain === Blockchain.CARDANO) {
            await webSocketService.rebuildCardanoHistory();
          } else {
            const synced = webSocketService.waitForSync();
            webSocketService.resubscribe(0);
            await synced;
          }
        } finally {
          if (webSocketService.isConnected()) webSocketService.resumeSyncCheck();
        }
        const elapsed = Date.now() - startTime;
        if (elapsed < 1500) await new Promise(r => setTimeout(r, 1500 - elapsed));
      } else if (this.walletBg.chain === Blockchain.CARDANO) {
        await this.rebuildViaRest();
      }
    } finally {
      LoadingState.setProgress(0);
      LoadingState.setRestoring(false);
      LoadingState.setText('');
    }
  }

  private async rebuildViaRest(): Promise<void> {
    const generation = webSocketService.subscriptionGeneration;
    const current = () => generation === webSocketService.subscriptionGeneration && !webSocketService.isConnected();
    const tip = await this.api.getTip();
    // Sending the cached balance would let /sync2 skip fetching unchanged history.
    const response = await this.requestRest(tip, 0);
    // /sync2 sends no `transactions` at all when it has none to send: an address that
    // never transacted, and equally one whose reads all failed. Only a value that is
    // there and is not a list is malformed.
    const transactions = response?.transactions ?? [];
    if (response?.success !== true || response.block?.height !== tip.height ||
        response.block?.hash !== tip.hash || !Array.isArray(transactions)) {
      throw new Error('Incomplete REST history');
    }
    // /sync2 can omit a failed CBOR chunk even on success. Check the independent
    // transaction list before accepting a destructive replacement, including none.
    if (!current() || walletStore.loggedWallet?.id !== this.walletBg.id) throw new Error('Resync superseded');
    const history = await this.api.getAccountTransactions(this.historyAddress(), 0, true);
    const hashes = new Set(transactions.map(tx => tx?.tx_hash || tx?.id || tx?.hash));
    if (!Array.isArray(history) || history.length !== hashes.size || history.some(tx => !hashes.delete(tx.tx_hash))) {
      throw new Error('Incomplete REST transaction batch');
    }
    await this.applyHistory({ ...response, transactions }, current);
  }

  /** The socket caller holds the same tip mutex used by incremental updates. */
  async applyHistory(snapshot: WsSyncMessage, current: () => boolean): Promise<void> {
    const { transactions, block, history_truncated, totalTransactions } = snapshot;
    if (!block?.hash || !Number.isSafeInteger(block.height) || block.height < 0 || history_truncated ||
        !Array.isArray(transactions) || (totalTransactions != null && totalTransactions !== transactions.length)) {
      throw new Error('Incomplete history snapshot');
    }
    const isCurrent = () => current() && walletStore.loggedWallet?.id === this.walletBg.id;
    await this.walletBg.replaceHistory(transactions, block, isCurrent);
    if (isCurrent()) await this.setSync(snapshot, true);
  }

  /**
   * Handle a chain rollback by deleting transactions above the rollback point
   * and resetting the sync checkpoint.
   */
  async handleRollback(rollbackToSlot: number, rollbackToHeight?: number): Promise<void> {
    if (!Number.isSafeInteger(rollbackToSlot) || rollbackToSlot < 0) return;
    debugLog(`Handling rollback to slot ${rollbackToSlot}`);

    const db = await this.walletBg.getDb();

    // Cardano catch-up can supply a real block height but zero for the slot.
    // Prefer the slot whenever known. Never treat an omitted height as genesis.
    const aboveFork = (slot?: number, height?: number): boolean => {
      if (slot != null && Number.isSafeInteger(slot) && slot > 0) return slot > rollbackToSlot;
      return this.walletBg.chain === Blockchain.CARDANO && rollbackToHeight != null
        && Number.isSafeInteger(rollbackToHeight) && rollbackToHeight >= 0
        && height != null && Number.isSafeInteger(height) && height > rollbackToHeight;
    };
    const withdrawn = (point: TransactionConfirmation) => aboveFork(point.absolute_slot, point.block_height);
    // A later duplicate can be withdrawn while its original confirmation survives.
    const txTable = db.table('transactions');
    await db.transaction('rw', txTable, async () => {
      const removed = [];
      const surviving = [];
      for (const tx of await txTable.toArray()) {
        if (tx.pending) continue;
        if (withdrawn(tx)) {
          removed.push(tx.id);
        } else if (tx.otherConfirmations?.some(withdrawn)) {
          tx.otherConfirmations = tx.otherConfirmations.filter((point: TransactionConfirmation) => !withdrawn(point));
          if (!tx.otherConfirmations.length) delete tx.otherConfirmations;
          surviving.push(tx);
        } else {
          continue;
        }
        this.cborHealAttempted.delete(tx.tx_hash || tx.id);
      }
      if (removed.length) await txTable.bulkDelete(removed);
      if (surviving.length) await txTable.bulkPut(surviving);
    });

    // Reset sync checkpoint to before the rollback point
    // gero-sync will push new fork blocks via normal SYNC flow
    const syncInfo = await this.walletBg.getLastSyncInfo();
    if (syncInfo && aboveFork(syncInfo.slot, syncInfo.height)) {
      await db.table('sync').put({
        id: 1,
        height: 0,
        hash: '',
        slot: rollbackToSlot,
        time: syncInfo.time,
        epoch: syncInfo.epoch,
        epoch_slot: 0,
      });
      debugLog(`Reset sync checkpoint to slot ${rollbackToSlot}`);
    }
  }

  /**
   * Process sync object received from sync channel
   * @param syncObject - Sync data object containing various blockchain data
   */
  async setSync(syncObject, historyCommitted = false) {
    if (syncObject && (syncObject.success || syncObject.type === 'SYNC')) {
      const promises: Promise<unknown>[] = [];
      // gero-sync sends a zero-filled account object (controlled_amount "0", not
      // `null`) for undelegated/unregistered stake. Applying it blanks a funded
      // wallet's balance until the next reconcile. Treat a 0-controlled account the
      // same as a null one: skip it and recompute controlled_amount from the applied
      // UTxOs below, which reflects the real on-chain funds.
      const accountIsEmpty =
        !syncObject.account || Number(syncObject.account.controlled_amount ?? 0) === 0;
      if (syncObject.account && !accountIsEmpty) {
        promises.push(this.walletBg.setAccountInfo(syncObject.account));
      }
      if (syncObject.assets) {
        const sample = syncObject.assets[0] as { asset?: string; metadata?: { decimals?: number } } | undefined;
        debugLog(`🔬 setSync: server pushed ${syncObject.assets.length} asset rows; sample asset=${sample?.asset} hasMetadata=${!!sample?.metadata} decimals=${sample?.metadata?.decimals}`);
        promises.push(this.walletBg.setAssets2(syncObject.assets));
      }
      if (syncObject.rewards) {
        promises.push(this.walletBg.setAccountRewards(syncObject.rewards));
      }
      const historyWrite = !historyCommitted && syncObject.transactions
        ? this.walletBg.setAccountTransactions(syncObject.transactions)
        : undefined;
      if (historyWrite) {
        promises.push(historyWrite);
        // A history write that fails is told to the history checkpoint (historyCheckpoint.ts)
        // whatever else this frame does: the tip and the stored cursor move past its block all
        // the same, as they always did, so its transactions will not come again.
        const lost = (): void => {
          void historyCheckpoint.applied(this.walletBg.id, { slot: syncObject.block?.slot, stored: false, answer: false, rebuilt: false }, syncObject);
        };
        void historyWrite.then((written) => { if (written !== true) lost(); }, lost);
      }
      if (syncObject.epoch_params) {
        promises.push(this.walletBg.setEpochParams(syncObject.epoch_params));
      }
      if (!historyCommitted && syncObject.block) {
        promises.push(this.walletBg.setLastSyncInfo(syncObject.block));
      }
      // Wire server-provided addresses from CATCH_UP_COMPLETE for key derivation
      if (syncObject.addresses && Array.isArray(syncObject.addresses) && syncObject.addresses.length > 0) {
        promises.push(this.syncKeys(syncObject.addresses));
      }
      // Every answer to a SUBSCRIBE names the wallet's used addresses. One past the credential
      // range grows it, once and for good: the range is stored, so later worker starts
      // subscribe with it from the outset instead of growing and re-subscribing again.
      if (syncObject.addresses && Array.isArray(syncObject.addresses)) {
        const expanded = this.walletBg.expandCredentialsIfNeeded(syncObject.addresses);
        if (expanded) {
          // The payment keys the CIP-113 addresses are built from grew with the range.
          const programmable = this.walletBg.programmableSubscriptionAddresses();
          const changed = webSocketService.subscriptionDiffers(expanded, programmable);
          // The added addresses' history comes only from a replay from block 0: owed, and
          // asked for once this set's answer is in (below), so a worker that dies first
          // still asks on a later start.
          await this.walletBg.saveCredentialRange(changed);
          notifyHooks.credentialsChanged(); // the push registration's credential set grew too (§8.2 step 4)
          if (changed) {
            debugLog(`🔄 Resubscribing with expanded credentials (${expanded.length})`);
            // From the same cursor: gero-sync answers with the grown set's UTxOs and the gap.
            webSocketService.resubscribe(webSocketService.getLastSyncedBlock(), expanded, programmable);
            return;
          }
        }
        // The answer to a back-fill (historyBackfill) and a rebuild's (historyCommitted) start none.
        if (!historyCommitted && !syncObject.historyBackfill && this.walletBg.historyBackfillDue() &&
            webSocketService.backfillHistory()) {
          // Counted as its SUBSCRIBE goes out: a worker killed mid-replay has used this try.
          await this.walletBg.noteHistoryBackfillStarted();
        }
      }
      // Apply server-provided UTxOs — set on store, resolve assets, persist to DB
      if (syncObject.utxos && Array.isArray(syncObject.utxos)) {
        const converted = convertNexusUtxos(syncObject.utxos);
        debugLog(`Applying ${converted.length} server UTxOs`);
        // Gero Sync omits an unavailable snapshot. An explicit empty array withdraws every outpoint.
        if (syncObject.type === 'SYNC' && syncObject.utxos.length === 0) {
          promises.push(this.walletBg.applyUtxos([], true, true, { replaceEmpty: true }));
        } else {
          promises.push(this.walletBg.applyUtxos(converted, true));
        }
      }
      if (promises.length > 0) {
        await Promise.all(promises);
      }
      // Empty replays need no write. Keep the retry marker if storage failed.
      if (syncObject.historyBackfill === true && (!historyWrite || await historyWrite)) {
        await this.walletBg.completeHistoryBackfill();
      }
      // And a frame whose history is stored (or that had none to store). The checkpoint only
      // records: nothing here waits for it.
      if (historyCommitted || !historyWrite || (await historyWrite) === true) {
        void historyCheckpoint.applied(this.walletBg.id, {
          slot: syncObject.block?.slot, stored: true, answer: Array.isArray(syncObject.addresses), rebuilt: historyCommitted,
        }, syncObject);
      }
      // Fallback for unregistered stake addresses: gero-sync sends either `account:
      // null` OR a zero-filled account object (controlled_amount "0") until the stake
      // key is registered, so `controlled_amount` would otherwise never reflect
      // freshly-received funds and the dashboard stays on the empty "Add tADA" state.
      // Recompute it from the just-applied UTxO set. Registered wallets receive a real
      // non-zero `account` and skip this. Gate on the wallet's OWN chain (always known)
      // rather than a `chain` field on the payload — CATCH_UP_COMPLETE rebuilds its
      // message without one, so keying off syncObject.chain would silently never fire.
      if (accountIsEmpty && this.walletBg?.chain === Blockchain.CARDANO) {
        await this.reconcileControlledAmountFromUtxos();
      }
      // A UTxO-derived balance does not tell us whether the stake key is registered.
      // Repair thin push records through REST without delaying block processing.
      if (accountIsEmpty || getStakeRegistrationState(syncObject.account) === undefined) {
        this.repairStakeAccountInfo();
      }
      void this.refreshAfterStakeCertificates();
      debugLog('setSync', syncObject);
      // Heal any "thin" tx records (stored without CBOR) in the background —
      // deliberately not awaited so it never delays tip/sync processing.
      void this.healMissingTxCbor();
      if (syncObject.block) {
        NetworkStore.setTip({
          blockNo: syncObject.block.height,
          slot: syncObject.block.slot,
          hash: syncObject.block.hash,
          time: syncObject.block.time ? syncObject.block.time * 1000 : undefined,
          epoch: syncObject.block.epoch,
          epoch_slot: syncObject.block.epoch_slot || 0,
        });
      }
      // gero-sync pushes the reward balance, but no reward history. Refresh
      // independently of transactions and the persisted account balance so
      // wallets with already-stale history also recover on their next sync.
      void this.refreshAccountRewards(syncObject.block?.epoch, syncObject.account?.rewards_sum);
    }
  }

  /**
   * Apply a gero-sync Bitcoin WS payload to the wallet stores (Phase 3).
   *
   * BTC analog of {@link setSync} — a SEPARATE method so the Cardano path stays
   * byte-identical. Runs ONLY for BTC wallets (guarded) and is wired from the BTC
   * onSync handler in walletManager. Post Phase-5 cutover this is the DEFAULT BTC
   * sync path (kill-switch `isBitcoinGeroSyncEnabled`=false falls back to the
   * poller). Produces the SAME internal shapes the poller feeds `WalletStore`, so
   * the UI renders WS-fed data identically:
   *   - transactions → convertBtcTransactions + mergeBtcTransactions → setTransactions
   *   - utxos        → convertBtcUtxos → setUtxos (recomputes bitcoinBalance, poller path)
   *   - tip          → NetworkStore.setTip({ chain:'BITCOIN', height, hash, time })
   *
   * Catch-up batching is handled upstream by websocket.service (it accumulates
   * SYNC batches during catch-up and delivers ONE combined payload on
   * CATCH_UP_COMPLETE, re-tagged `type:'SYNC'`); SYNC_CHECK_OK is likewise
   * re-tagged. So this method always sees a single already-combined payload and
   * merges it into the in-memory set — pending→confirmed upgrades by txid, and
   * existing txs are never dropped on a partial real-time batch.
   *
   * Note on balance/account: the confirmed/total balance is derived from the full
   * UTxO set via setUtxos (identical to the poller). The raw `BtcAccount` is NOT
   * written to `walletStore.account` — that slot is the Cardano AccountInfo shape,
   * and writing a BtcAccount there would corrupt Cardano-shared consumers. It is
   * only logged here; the contract guarantees `utxos` is the full current set, so
   * the UTxO-derived balance already matches `account.balance`.
   *
   * @param payload - WS SYNC-family message (SYNC / CATCH_UP_COMPLETE / SYNC_CHECK_OK).
   */
  async applyBitcoinSync(payload: WsSyncMessage): Promise<void> {
    if (this.walletBg?.chain !== Blockchain.BITCOIN) {
      return;
    }
    if (!payload || (payload.type !== 'SYNC' && payload['success'] !== true)) {
      return;
    }

    const tipHeight = typeof payload.block?.height === 'number' ? payload.block.height : undefined;
    const account = payload['account'] as BtcAccount | undefined;

    // 1) Transactions — convert + merge (pending→confirmed by txid; keep history).
    if (Array.isArray(payload['transactions'])) {
      const converted = convertBtcTransactions(payload['transactions'] as BtcTx[], tipHeight);
      // Every list but a catch-up batch holds the wallet's whole mempool.
      const merged = mergeBtcTransactions(
        walletStore.transactions as UnifiedTransaction[],
        converted,
        { mempoolComplete: payload['catch_up_total'] == null },
      );
      WalletStore.setTransactions(merged);
      forgetConfirmedSends(this.walletBg.id, merged);
    }

    // 2) UTxOs — full current set per contract; replace + recompute bitcoinBalance
    //    through the same setUtxos path the poller uses (calculateBitcoinBalance).
    //    Each carries its address's chain/index, as the poller's do, so signing
    //    uses that address's key.
    if (Array.isArray(payload['utxos'])) {
      const convertedUtxos = convertBtcUtxos(
        payload['utxos'] as BtcUtxo[],
        this.walletBg.deriveBitcoinAddressSet().derivationMap,
      );
      await WalletStore.setUtxos(convertedUtxos);
    }

    // 3) Tip — height-only BitcoinTip. `time` stored in ms for consistency with the
    //    Cardano tip.time convention (no BTC consumer reads it yet).
    // A catch-up batch's block is its last transaction's, not the tip: it is neither a
    // display tip nor a cursor (gero-sync docs/bitcoin-wire.md, "Cursor").
    if (payload.block && typeof payload.block.height === 'number' && isBitcoinCursorFrame(payload)) {
      // Only update the DISPLAY tip when the block carries a real timestamp. SYNC_CHECK_OK /
      // catch-up carry the chain tip with `time`; the realtime tx-push carries a height-only
      // block (the tx's own block, no time/hash). Applying the latter would blank "Last Sync"
      // (time → 0 → N/A) and overwrite the good tip — so keep the last good tip in that case.
      if (payload.block.time) {
        const tip: BitcoinTip = {
          chain: 'BITCOIN',
          height: payload.block.height,
          hash: payload.block.hash || '',
          time: payload.block.time * 1000,
        };
        NetworkStore.setTip(tip);
      }

      // Persist the height checkpoint (monotonic) regardless of whether a timestamp was
      // present, so reconnects resume from here and rollbacks can rewind it. Post Phase-5
      // cutover the Esplora poller no longer runs when WS is on, so the WS apply owns this.
      const syncInfo = await this.walletBg.getLastSyncInfo();
      const currentHeight = syncInfo && typeof syncInfo.height === 'number' ? syncInfo.height : 0;
      if (payload.block.height > currentHeight) {
        const db = await this.walletBg.getDb();
        await db.table('sync').put({ ...(syncInfo || {}), id: 1, height: payload.block.height, hash: payload.block.hash || '' });
      }
    }

    // 4) Truncated history. Set by any frame that hit a ceiling; cleared only by the answer to
    //    a SUBSCRIBE (it carries `addresses`), which for the extension is always a full read.
    if (payload['history_truncated'] === true) {
      WalletStore.setBitcoinHistoryTruncated(true);
    } else if (Array.isArray(payload['addresses'])) {
      WalletStore.setBitcoinHistoryTruncated(false);
    }

    // 5) Grow the watched set when history reaches within a gap limit of its end.
    await this.growBitcoinWatchedSet(payload);

    debugLog('🔶 [BTC gero-sync] applyBitcoinSync applied', {
      txs: Array.isArray(payload['transactions']) ? (payload['transactions'] as unknown[]).length : 0,
      utxos: Array.isArray(payload['utxos']) ? (payload['utxos'] as unknown[]).length : 0,
      block: payload.block?.height,
      account: account
        ? {
            balance: account.balance,
            unconfirmed: account.unconfirmed_balance,
            tx_count: account.tx_count,
          }
        : undefined,
    });
  }

  /**
   * Handle a Bitcoin reorg (Phase 4). BTC transactions live in-memory only (no DB
   * `transactions` table), so drop confirmed txs above the rollback height and keep
   * pending (mempool) txs. Reset the persisted height checkpoint so a later reconnect
   * resumes from the fork point; gero-sync re-pushes the new canonical chain via SYNC.
   */
  async handleBitcoinRollback(rollbackToHeight: number): Promise<void> {
    if (this.walletBg?.chain !== Blockchain.BITCOIN) return;
    if (typeof rollbackToHeight !== 'number') return;
    debugLog(`🔶 [BTC gero-sync] rollback to height ${rollbackToHeight}`);

    const current = (walletStore.transactions as UnifiedTransaction[]) || [];
    const kept = current.filter((tx) => {
      if (!tx) return false; // drop malformed
      if (tx.pending || tx.block_height == null) return true; // keep mempool/pending
      return tx.block_height <= rollbackToHeight; // keep at/below the rollback point
    });
    if (kept.length !== current.length) {
      WalletStore.setTransactions(kept);
      debugLog(`🔶 [BTC gero-sync] dropped ${current.length - kept.length} tx(s) above height ${rollbackToHeight}`);
    }

    // Reset the persisted checkpoint (mirror Cardano handleRollback's direct sync-table write).
    const syncInfo = await this.walletBg.getLastSyncInfo();
    if (syncInfo && typeof syncInfo.height === 'number' && syncInfo.height > rollbackToHeight) {
      const db = await this.walletBg.getDb();
      await db.table('sync').put({ ...syncInfo, id: 1, height: rollbackToHeight });
      debugLog(`🔶 [BTC gero-sync] reset checkpoint to height ${rollbackToHeight}`);
    }
  }

  /**
   * Deepen the watched address set when the wallet's history or coins reach within
   * {@link DEFAULT_BITCOIN_GAP_LIMIT} addresses of its end, and SUBSCRIBE again on the same
   * connection with the larger set: gero-sync back-fills the added addresses' older
   * history only for a re-SUBSCRIBE on the connection it already serves (docs/bitcoin-wire.md).
   * The depth is persisted, so the next session subscribes with the whole set at once.
   */
  private async growBitcoinWatchedSet(payload: WsSyncMessage): Promise<void> {
    if (this.walletBg?.chain !== Blockchain.BITCOIN) return;
    // Not mid catch-up: a re-SUBSCRIBE would restart it from its first batch. The frame
    // that ends it (or any later one) sees every batch in the store and grows then.
    if (payload['catch_up_total'] != null) return;
    const current = this.walletBg.getBitcoinWatchDepth();
    const { derivationMap } = this.walletBg.deriveBitcoinAddressSet();
    const utxoAddresses = Array.isArray(payload['utxos'])
      ? (payload['utxos'] as BtcUtxo[]).map((utxo) => utxo?.address)
      : [];
    const used = usedBitcoinDerivations(
      derivationMap,
      (walletStore.transactions as UnifiedTransaction[] | undefined) ?? [],
      utxoAddresses,
    );
    const next = requiredBitcoinWatchDepth(current, used, BITCOIN_WATCHED_TYPE_COUNT);
    if (!(await this.walletBg.growBitcoinWatchDepth(next))) return;
    const grown = this.walletBg.deriveBitcoinAddressSet();
    debugLog(`🔶 [BTC gero-sync] watched set grew to ${grown.addresses.length} addresses; re-subscribing`);
    webSocketService.setBitcoinAddresses(grown.addresses);
    webSocketService.resubscribe(webSocketService.getLastSyncedBlock());
  }

  /**
   * The Bitcoin cursor to SUBSCRIBE with, after resetting a stale checkpoint: this
   * WRITES the `sync` row. A checkpoint may only claim history the transaction store
   * holds, and logout clears the store but not the per-wallet `sync`
   * row, so after a login or a wallet switch the old height would ride every
   * SYNC_CHECK while the catch-up rebuilds a history the store does not have.
   * With an empty store the checkpoint is reset to 0 (a full catch-up).
   */
  async resetStaleBitcoinCheckpoint(): Promise<number> {
    if (this.walletBg?.chain !== Blockchain.BITCOIN) return 0;
    const syncInfo = await this.walletBg.getLastSyncInfo();
    const height = syncInfo && !Array.isArray(syncInfo) && typeof syncInfo.height === 'number' ? syncInfo.height : 0;
    const held = (walletStore.transactions as UnifiedTransaction[] | undefined)?.length ?? 0;
    if (height > 0 && held === 0) {
      const db = await this.walletBg.getDb();
      await db.table('sync').put({ ...syncInfo, id: 1, height: 0, hash: '' });
      debugLog('🔶 [BTC gero-sync] no transactions held; checkpoint reset to 0');
      return 0;
    }
    return height;
  }

  /**
   * Full BTC re-sync (Phase 4), triggered by FORCE_RESYNC (a reorg deeper than the
   * server's window). Clear in-memory transactions and reset the checkpoint to 0; the
   * caller resubscribes from 0 so gero-sync replays the wallet. UTxOs are replaced
   * wholesale by the ensuing catch-up, so they need no explicit clear.
   */
  async handleBitcoinForceResync(): Promise<void> {
    if (this.walletBg?.chain !== Blockchain.BITCOIN) return;
    debugLog('🔶 [BTC gero-sync] force resync — clearing in-memory transactions');
    WalletStore.setTransactions([]);
    WalletStore.setBitcoinHistoryTruncated(false);
    const syncInfo = await this.walletBg.getLastSyncInfo();
    if (syncInfo) {
      const db = await this.walletBg.getDb();
      await db.table('sync').put({ ...syncInfo, id: 1, height: 0 });
    }
  }

  /**
   * Apply a Gero Sync SOLANA message (SYNC, or CATCH_UP_COMPLETE / SYNC_CHECK_OK re-tagged as
   * SYNC by websocket.service). Contract: gero-sync docs/solana-wire.md.
   *
   * - Transactions merge into `solanaTransactions`, deduped by signature.
   * - Balance and tokens replace the snapshot only when present: an absent field means Nexus
   *   didn't answer, and must not read as an empty wallet.
   * - The slot cursor persisted in the `sync` table is the newest delivered transaction's slot
   *   (monotonic), never the tip.
   */
  async applySolanaSync(payload: WsSyncMessage): Promise<void> {
    if (this.walletBg?.chain !== Blockchain.SOLANA) return;
    if (!payload || (payload.type !== 'SYNC' && payload['success'] !== true)) return;

    const update = parseSolanaSyncMessage(payload as SolanaWireMessage);

    if (update.transactions.length > 0) {
      WalletStore.setSolanaTransactions(mergeSolanaTransactions(walletStore.solanaTransactions ?? [], update.transactions));
    }

    const snapshot: Partial<SolanaWalletState> = {};
    if (update.lamports !== undefined) snapshot.lamports = update.lamports.toString();
    if (update.tokens !== undefined) {
      snapshot.tokens = update.tokens.map((t) => ({
        mint: t.mint,
        amount: t.amount.toString(),
        decimals: t.decimals,
        ...(t.tokenAccount ? { tokenAccount: t.tokenAccount } : {}),
        ...(t.programId ? { programId: t.programId } : {}),
      }));
    }
    if (update.tipSlot !== undefined) snapshot.tipSlot = update.tipSlot;
    // Sticky on purpose: once older history was cut off it stays missing here until a
    // FORCE_RESYNC rebuilds it, whatever later pushes say.
    if (update.historyTruncated) snapshot.historyTruncated = true;
    // Every applied message is a sync, changed or not: the network popup's "Last Sync". The
    // `solana` record lives in chrome.storage.local, whose every write reaches each tab's
    // listeners, so a message that changes nothing else rewrites it at most every 30 s.
    const now = Date.now();
    const lastSyncAt = walletStore.solana?.lastSyncAt ?? 0;
    if (Object.keys(snapshot).length > 0 || now - lastSyncAt >= SOLANA_LAST_SYNC_MIN_INTERVAL_MS) {
      WalletStore.setSolanaState({ ...snapshot, lastSyncAt: now });
    }

    if (update.cursorSlot !== undefined) {
      // The history goes to IndexedDB through the debounced persister; write it before the
      // cursor so a worker killed in between re-receives those slots instead of losing them.
      if (update.transactions.length > 0) await flushWalletStorePersistence();
      const syncInfo = await this.walletBg.getLastSyncInfo();
      const current = syncInfo && typeof syncInfo.height === 'number' ? syncInfo.height : 0;
      if (update.cursorSlot > current) {
        const db = await this.walletBg.getDb();
        await db.table('sync').put({ ...(syncInfo || {}), id: 1, height: update.cursorSlot, hash: '' });
      }
    }

    if (snapshot.tokens) void this.syncSolanaNfts(snapshot.tokens);
    // Compressed and Core NFTs are not token accounts: read them again when anything moved, and
    // once per wallet the first time it syncs.
    if (update.transactions.length > 0 || snapshot.tokens || this.solanaAssetsLoadedFor !== this.walletBg.id) {
      void this.syncSolanaAssets();
    }

    debugLog('◎ [SOL gero-sync] applied', {
      txs: update.transactions.length,
      lamports: update.lamports?.toString(),
      tokens: update.tokens?.length,
      cursor: update.cursorSlot,
      tip: update.tipSlot,
    });
  }

  private solanaAssetsInFlight = false;
  private solanaAssetsPending = false;
  /** The wallet whose compressed and Core NFTs were last read. */
  private solanaAssetsLoadedFor: number | null = null;

  /**
   * Keeps `walletStore.solanaAssets` to the account's compressed and Core NFTs, from Nexus's DAS
   * index. Never blocks the sync: a failed read (Nexus without a DAS URL answers 503) keeps what
   * is known. A request that arrives while one runs is read once that one ends.
   */
  async syncSolanaAssets(api?: Pick<SolanaApi, 'getAssets'>): Promise<void> {
    if (this.walletBg?.chain !== Blockchain.SOLANA) return;
    if (this.solanaAssetsInFlight) {
      this.solanaAssetsPending = true;
      return;
    }
    this.solanaAssetsInFlight = true;
    const walletId = this.walletBg.id;
    try {
      const assets = await (api ?? new SolanaApi(this.walletBg.network)).getAssets(this.walletBg.publicKey);
      if (this.walletBg?.id !== walletId) return;
      this.solanaAssetsLoadedFor = walletId;
      const known = walletStore.solanaAssets ?? [];
      const same = known.length === assets.length
        && assets.every((a, i) => JSON.stringify({ ...a, fetchedAt: 0 }) === JSON.stringify({ ...known[i], fetchedAt: 0 }));
      if (!same) WalletStore.setSolanaAssets(assets);
    } catch (error) {
      debugLog('◎ [SOL assets] read failed', error instanceof Error ? error.message : String(error));
    } finally {
      this.solanaAssetsInFlight = false;
    }
    if (this.solanaAssetsPending) {
      this.solanaAssetsPending = false;
      if (this.walletBg?.id === walletId) await this.syncSolanaAssets(api);
    }
  }

  private solanaNftsInFlight = false;
  /** The newest token snapshot that arrived while a read was running: read once that one ends. */
  private solanaNftsPending: { walletId: number; tokens: ReadonlyArray<{ mint: string; amount: string; decimals: number }> } | null = null;

  /**
   * Keeps `walletStore.solanaNfts` to the account's held NFTs (as syncAssets does for Cardano):
   * entries for mints no longer held are dropped, and Nexus is asked only about mints Gero does
   * not know yet (or whose JSON could not be read an hour ago). Never blocks the sync: a failed
   * read keeps what is known and is tried again with the next token update.
   */
  async syncSolanaNfts(tokens: ReadonlyArray<{ mint: string; amount: string; decimals: number }>, api?: Pick<SolanaApi, 'getNftMetadata'>): Promise<void> {
    if (this.walletBg?.chain !== Blockchain.SOLANA) return;
    if (this.solanaNftsInFlight) {
      this.solanaNftsPending = { walletId: this.walletBg.id, tokens };
      return;
    }
    this.solanaNftsInFlight = true;
    const walletId = this.walletBg.id;
    try {
      const candidates = solanaNftCandidates(tokens);
      const known = walletStore.solanaNfts ?? {};
      const kept: Record<string, SolanaNft | false> = {};
      for (const mint of candidates) if (known[mint] !== undefined) kept[mint] = known[mint];
      const toRead = solanaNftMintsToRead(candidates, kept, Date.now());
      const client = toRead.length ? api ?? new SolanaApi(this.walletBg.network) : null;
      for (let i = 0; client && i < toRead.length; i += SOLANA_NFT_BATCH) {
        const batch = toRead.slice(i, i + SOLANA_NFT_BATCH);
        try {
          const rows = await client.getNftMetadata(batch);
          batch.forEach((mint, j) => { if (rows[j] !== undefined) kept[mint] = rows[j] as SolanaNft | false; });
        } catch (error) {
          debugLog('◎ [SOL NFTs] metadata read failed', error instanceof Error ? error.message : String(error));
          break;
        }
      }
      // The wallet may have changed while Nexus answered.
      if (this.walletBg?.id !== walletId) return;
      const changed = Object.keys(kept).length !== Object.keys(known).length
        || Object.entries(kept).some(([mint, entry]) => known[mint] !== entry);
      if (changed) WalletStore.setSolanaNfts(kept);
    } finally {
      this.solanaNftsInFlight = false;
    }
    const pending = this.solanaNftsPending;
    this.solanaNftsPending = null;
    // Another wallet's tokens are never read into this one's NFTs.
    if (pending && pending.walletId === this.walletBg?.id) await this.syncSolanaNfts(pending.tokens, api);
  }

  /**
   * FORCE_RESYNC for Solana: the network's confirmed tip really went backwards (a devnet
   * reset). Drop the Solana history and snapshot and rewind the cursor to 0; the caller
   * re-subscribes with lastSyncedBlock 0.
   */
  async handleSolanaForceResync(): Promise<void> {
    if (this.walletBg?.chain !== Blockchain.SOLANA) return;
    debugLog('◎ [SOL gero-sync] force resync — clearing Solana history');
    WalletStore.setSolanaTransactions([]);
    WalletStore.setSolanaState(emptySolanaState());
    const syncInfo = await this.walletBg.getLastSyncInfo();
    const db = await this.walletBg.getDb();
    await db.table('sync').put({ ...(syncInfo || {}), id: 1, height: 0, hash: '' });
  }

  /**
   * Recompute `controlled_amount` from the applied UTxO set and merge it into the
   * stored account. Used when a SYNC push omits `account` (unregistered stake), so
   * balance + empty-state reflect on-chain funds immediately instead of waiting for
   * delegation. Preserves rewards/withdrawable/pool/drep from the previous account.
   *
   * The `account` row holds the stake-level total the provider would report, which the
   * store then reduces by the CIP-113 locked share and by the deposits of the wallet's own
   * Gero listings, by outputs still waiting for proof, and by every dApp-staked UTxO's lovelace.
   * `utxos` is already the spendable, proven partition, so all four are added back here to keep
   * the row on that meaning.
   *
   * The provider's total also counts the withdrawable rewards, and the store takes those off
   * too (spendableControlledAmount). So the row's own `withdrawable_amount` is added back as
   * well. Without it this path wrote a total short of the rewards while every push and REST
   * read wrote one with them, and the balance moved by the rewards with each keep-alive
   * (a SYNC_CHECK_OK that carries no account lands here). The same figure is added here and
   * taken off in the store, so the spendable balance is the UTxO sum however stale it is.
   */
  private async reconcileControlledAmountFromUtxos(): Promise<void> {
    try {
      const utxos = (WalletStore.state.utxos || []) as Cardano.Utxo[];
      let sum = 0n;
      for (const u of utxos) {
        const coins = u?.[1]?.value?.coins;
        if (coins != null) sum += BigInt(coins);
      }
      // Snapshot all UTxO partitions together. Rewards come from the account transaction.
      const base = (
        sum
        + BigInt(WalletStore.state.programmableLockedLovelace || '0')
        + totalListedLockedLovelace()
        + totalUnconfirmedLovelace()
        + dappStakedLockedLovelace()
      );
      const totalWith = (row: { withdrawable_amount?: string | null } | undefined) =>
        (base + withdrawableRewards(row?.withdrawable_amount)).toString();
      // A cheap look first, so a keep-alive that changes nothing opens no write transaction.
      // Skipping on this read is safe even when it is stale: it is the same as the rebuild
      // having run before the write that made it stale.
      const prev = await this.walletBg.getAccountInfo();
      if (prev?.controlled_amount === totalWith(prev)) return; // no change — skip a redundant write
      // A REST refresh can commit after the cheap read above. Recompute from the
      // latest rewards inside the write transaction, preserving all delegation fields.
      let controlled: string | undefined;
      await this.walletBg.setAccountInfo((stored) => {
        const total = totalWith(stored);
        if (stored?.controlled_amount === total) return undefined;
        controlled = total;
        return {
          controlled_amount: total,
          rewards_sum: stored?.rewards_sum ?? '0',
          withdrawable_amount: stored?.withdrawable_amount ?? '0',
        };
      });
      if (controlled === undefined) return;
      debugLog('🧮 Recomputed controlled_amount from UTxOs (push account was null):', controlled);
    } catch (e) {
      debugLog('reconcileControlledAmountFromUtxos failed:', e);
    }
  }

  /**
   * Sync genesis block information
   */
  async syncGenesis(): Promise<void> {
    if (this.walletBg.chain == Blockchain.CARDANO) {
      const blockchainDB: Dexie = await this.walletBg.getBlockchainDb();
      const genesisTable = blockchainDB.table('genesis_info');
      const genesisArray = await genesisTable.toArray();
      if (genesisArray.length === 0) {
        try {
          const res = await this.api.getGenesis();
          if (res.status === 200) {
            await genesisTable.put({ id: 0, ...res.data });
            NetworkStore.setGenesis(res.data)
          } else {
            debugLog(res.status)
            console.warn(parseHttpError(res))
          }
        } catch (error) {
          console.error(error);
        }
      }
    }
  }

  /**
   * Sync account information
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- legacy public signature; callers consume the raw account payload
  async syncAccountInfo(): Promise<any> {
    try {
      let res;
      if (this.walletBg.isEnterpriseAddress()) {
        res = await this.api.getAccountInfo(this.walletBg.baseAddress);
      } else {
        res = await this.api.getAccountInfo(this.walletBg.stakeAddress);
      }
      if (res) {
        return this.walletBg.setAccountInfo(res);
      }
    } catch (e) {
      // console.log(e);
    }
  }

  /** Authoritative preflight shared by pool delegation, voting and unstaking. */
  async refreshStakeAccountInfo(): Promise<unknown> {
    if (!this.walletBg?.stakeAddress || this.walletBg.isEnterpriseAddress()) {
      throw new Error(StakeAccountError.NoStakeAddress);
    }
    if (this.stakeAccountRefreshInFlight) return this.stakeAccountRefreshInFlight;
    const refresh = async () => {
      const account = await this.api.getAccountInfo(this.walletBg.stakeAddress, true);
      if (getStakeRegistrationState(account) === undefined) {
        throw new Error(StakeAccountError.RegistrationUnavailable);
      }
      const saved = await this.walletBg.setAccountInfo(account);
      this.lastStakeAccountRefreshAt = Date.now();
      return saved;
    };
    this.stakeAccountRefreshInFlight = refresh();
    try {
      return await this.stakeAccountRefreshInFlight;
    } finally {
      this.stakeAccountRefreshInFlight = null;
    }
  }

  /**
   * Expect a submitted transaction of this wallet that carries a certificate. Once Gero Sync
   * confirms it, the account is read again through REST (see stakeAccountExpectations.ts),
   * since the push never names the DRep or pool the certificate changed.
   */
  expectStakeAccountChange(txId: string): void {
    if (this.walletBg?.chain !== Blockchain.CARDANO || this.walletBg.isEnterpriseAddress()) return;
    this.stakeAccountExpectations.expect(txId, Date.now());
  }

  private async refreshAfterStakeCertificates(): Promise<void> {
    // One run at a time: a slow read must not let a later push start a second attempt
    // for the same ids and count one read twice.
    if (this.stakeAccountExpectations.size === 0 || this.stakeCertificateRefreshRunning) return;
    this.stakeCertificateRefreshRunning = true;
    try {
      const db = await this.walletBg.getDb();
      const rows: Array<{ id?: string; pending?: boolean } | undefined> = await db
        .table('transactions')
        .where('id')
        .anyOf(this.stakeAccountExpectations.ids())
        .toArray();
      const confirmed = new Set(rows.filter(row => row?.id && !row.pending).map(row => row!.id as string));
      const due = this.stakeAccountExpectations.onPush(confirmed, Date.now());
      if (due.length === 0) return;
      // A read already in flight may have started before the block was indexed: let it
      // finish, then read again, rather than join it.
      await this.stakeAccountRefreshInFlight?.catch(() => undefined);
      await this.refreshStakeAccountInfo();
      this.stakeAccountExpectations.refreshed(due);
    } catch (error) {
      debugLog('Could not refresh the stake account after a certificate:', error);
    } finally {
      this.stakeCertificateRefreshRunning = false;
    }
  }

  private repairStakeAccountInfo(): void {
    if (this.walletBg?.chain !== Blockchain.CARDANO || this.walletBg.isEnterpriseAddress()) return;
    const now = Date.now();
    // Thin pushes omit registration even after a successful REST repair. Recheck
    // hourly, while failed attempts can retry after a minute. Explicit transaction
    // preflight always fetches, regardless of this background-only throttle.
    if (this.lastStakeAccountRefreshAt !== null && now - this.lastStakeAccountRefreshAt < 3_600_000) return;
    if (this.lastStakeAccountRepairAt !== null && now - this.lastStakeAccountRepairAt < 60_000) return;
    this.lastStakeAccountRepairAt = now;
    void this.refreshStakeAccountInfo().catch(error => {
      debugLog('Could not repair stake account info:', error);
    });
  }

  /**
   * Refresh history on first sync, epoch/reward changes, and hourly while open.
   * The periodic check covers providers whose reward indexing trails the epoch
   * boundary. Failed requests retry after a minute; block pushes share one fetch.
   */
  private async refreshAccountRewards(epoch?: number, rewardsSum?: string): Promise<void> {
    if (
      this.walletBg.chain !== Blockchain.CARDANO
      || !this.walletBg.stakeAddress
      || this.walletBg.isEnterpriseAddress()
    ) return;
    if (this.rewardsRefreshInFlight) return this.rewardsRefreshInFlight;

    const now = Date.now();
    if (this.lastRewardsAttemptAt !== null && now - this.lastRewardsAttemptAt < 60_000) return;
    const needsRefresh = this.lastRewardsRefreshAt === null
      || now - this.lastRewardsRefreshAt >= 3_600_000
      || (epoch !== undefined && epoch !== this.lastRewardsEpoch)
      || (rewardsSum !== undefined && rewardsSum !== this.lastRewardsSum);
    if (!needsRefresh) return;

    this.lastRewardsAttemptAt = now;
    this.rewardsRefreshInFlight = (async () => {
      if (await this.syncAccountRewards()) {
        this.lastRewardsRefreshAt = Date.now();
        this.lastRewardsEpoch = epoch ?? this.lastRewardsEpoch;
        this.lastRewardsSum = rewardsSum ?? this.lastRewardsSum;
      }
    })();
    try {
      await this.rewardsRefreshInFlight;
    } finally {
      this.rewardsRefreshInFlight = null;
    }
  }

  /**
   * Sync account rewards
   */
  async syncAccountRewards(): Promise<boolean> {
    try {
      if (this.walletBg.isEnterpriseAddress()) {
        return false;
      }
      const res = await this.api.getAccountRewards(this.walletBg.stakeAddress);
      if (Array.isArray(res)) {
        await this.walletBg.setAccountRewards(res);
        return true;
      }
    } catch (e) {
      console.warn('Failed to refresh account reward history; a later sync will retry.');
    }
    return false;
  }

  /**
   * Sync account transactions from a specific height
   * @param height - Block height to sync from
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- legacy public signature; callers consume the raw tx payload
  async syncAccountTransactions(height: number): Promise<any> {
    try {
      let res;
      if (this.walletBg.isEnterpriseAddress()) {
        res = await this.api.getAccountTransactions(this.walletBg.baseAddress, height);
      } else {
        res = await this.api.getAccountTransactions(this.walletBg.stakeAddress, height);
      }
      if (res && Array.isArray(res)) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw tx payload from the API, consumed field-by-field below
        const txMap: Map<string, any> = res.reduce((map, tx: any) => {
          map.set(tx.tx_hash, tx);
          return map;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw tx payload from the API
        }, new Map<string, any>());
        const promises = [];
        const txHashes: string[] = res.map(tx => tx.tx_hash);
        const smallerArrays: string[][] = chunkArray({ input: txHashes, bytesSize: 4000 });
        smallerArrays.forEach(smallerArray => {
          promises.push(this.api.getTransactionsCbor(smallerArray).then(txCborsResult => {
            if (txCborsResult.status == 200) {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw cbor row from the API
              return txCborsResult.data.map((txCbor: any) => {
                let txDeserialized: Cardano.Tx | {} = {};
                if (txCbor.cbor) {
                  txDeserialized = this.decodeHistory(txCbor.cbor, txCbor.tx_hash);
                }
                const tx = txMap.get(txCbor.tx_hash);
                return {
                  tx_hash: txCbor.tx_hash,
                  utxo: txCbor.utxo,
                  block_hash: txCbor.block_hash,
                  block_height: txCbor.block_height || tx.block_height,
                  epoch_no: txCbor.epoch_no,
                  absolute_slot: txCbor.absolute_slot,
                  tx_timestamp: txCbor.tx_timestamp || tx.block_time,
                  tx_size: txCbor.tx_size,
                  cbor: txCbor.cbor,
                  pending: false, // Transactions from blockchain are confirmed (not pending)
                  ...txDeserialized,
                }
              })
            }
          }))
        })
        const txsCborResults = (await Promise.all(promises)).flat();
        await this.walletBg.setAccountTransactions(txsCborResults);
        return txsCborResults;
      }
    } catch (e) {
      debugLog(e);
    }
  }

  /**
   * Recover missing signed bytes and reconcile confirmations seen in more than one block.
   *
   * A wallet synced seconds after a block (gero-sync tip push) can race the
   * backend's async transaction_cbor writer, which typically runs 30s-10min
   * behind the tip: the sync payload then carries `cbor: null` and the record
   * is stored "thin" - no `body`, so isCardanoTx() is false and tx-type
   * detection (Internal / DEX venue chips), metadata and the detail view all
   * degrade. Fetch one bounded batch per pass. Try new rows first and back
   * off on omitted bytes while the observed confirmations remain unchanged.
   */
  async healMissingTxCbor(): Promise<void> {
    if (this.walletBg?.chain !== Blockchain.CARDANO) return;
    const now = Date.now();
    if (now - this.lastCborHealAt < 120_000) return;
    this.lastCborHealAt = now;
    try {
      const db = await this.walletBg.getDb();
      const txsTable = db.table('transactions');
      if (!txsTable) return;
      const unresolved = await txsTable
        .filter((tx) => (!tx.cbor || tx.otherConfirmations?.length) && !tx.pending && !!(tx.tx_hash || tx.id))
        .toArray();
      const inclusion = (tx: LegacyTxRecord) =>
        [tx.block_hash ?? tx.absolute_slot ?? '', ...(tx.otherConfirmations ?? []).map(point => point.block_hash)].join('/');
      const candidates = unresolved
        .map(tx => {
          const hash = tx.tx_hash || tx.id;
          const block = inclusion(tx);
          const previous = this.cborHealAttempted.get(hash);
          return { hash, block, height: tx.block_height || 0, attempt: previous?.block === block ? previous : undefined };
        })
        .filter(tx => (tx.attempt?.retryAt ?? 0) <= now)
        .sort((a, b) => (a.attempt?.retryAt ?? 0) - (b.attempt?.retryAt ?? 0) || b.height - a.height)
        .slice(0, 40);
      if (candidates.length === 0) return;
      const requested = new Map<string, string>(candidates.map(tx => [tx.hash, tx.block]));
      const hashes = [...requested.keys()];
      for (const { hash, block, attempt } of candidates) {
        const delay = Math.min(attempt ? 2 * attempt.delay : 120_000, 3_600_000);
        this.cborHealAttempted.set(hash, { block, retryAt: now + delay, delay });
      }
      const res = await this.api.getTransactionsCbor(hashes);
      if (res.status !== 200 || !Array.isArray(res.data)) return;
      const healed = res.data
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw cbor row from the API, same shape as syncAccountTransactions consumes
        .filter((row: any) => !!row?.cbor && requested.has(row.tx_hash))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw cbor row from the API
        .map((row: any) => {
          try {
            const txDeserialized = this.decodeHistory(row.cbor, row.tx_hash);
            return { row, decoded: txDeserialized };
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      if (healed.length === 0) return;
      const { convertTransactionsForStorage } = await import('@/chrome/serialization');
      // A rollback or a new confirmation can land while the request is in flight.
      // Read and enrich the surviving rows in one IndexedDB transaction.
      await db.transaction('rw', txsTable, async () => {
        const current = await txsTable.bulkGet(healed.map(tx => tx.row.tx_hash));
        const updates = healed.flatMap(({ row, decoded }, index) => {
          const stored = current[index];
          if (!stored || stored.pending || (stored.cbor && !stored.otherConfirmations?.length)) return [];
          if (inclusion(stored) !== requested.get(row.tx_hash)) return [];
          if (stored.otherConfirmations?.length) {
            if (!Number.isSafeInteger(row.block_height) || !Number.isSafeInteger(row.absolute_slot)) return [];
            const known = [stored, ...stored.otherConfirmations].find(point => point.block_hash === row.block_hash
              && point.block_height === row.block_height && point.absolute_slot === row.absolute_slot);
            if (!known) return [];
            const retainSigned = known === stored && !!stored.cbor;
            const resolved = { ...stored, ...(retainSigned ? {} : decoded), cbor: retainSigned ? stored.cbor : row.cbor,
              utxo: row.utxo ?? stored.utxo, block_hash: row.block_hash, block_height: row.block_height,
              absolute_slot: row.absolute_slot, epoch_no: row.epoch_no ?? known.epoch_no,
              tx_timestamp: row.tx_timestamp ?? known.tx_timestamp, tx_size: row.tx_size ?? stored.tx_size };
            delete resolved.otherConfirmations;
            return [resolved];
          }
          const blockChanged = stored.block_hash && row.block_hash && stored.block_hash !== row.block_hash;
          // A zero slot in a catch-up row is unknown. Only replace it when
          // the signed response identifies the same block.
          const repairSlot = stored.absolute_slot === 0 && !!stored.block_hash && stored.block_hash === row.block_hash
            && Number.isSafeInteger(row.absolute_slot) && row.absolute_slot > 0;
          const slotChanged = !repairSlot && stored.absolute_slot != null && row.absolute_slot != null
            && String(stored.absolute_slot) !== String(row.absolute_slot);
          if (blockChanged || slotChanged) {
            this.cborHealAttempted.delete(row.tx_hash);
            return [];
          }
          return [{
            ...stored,
            ...decoded,
            cbor: row.cbor,
            utxo: row.utxo ?? stored.utxo,
            block_hash: stored.block_hash ?? row.block_hash,
            block_height: stored.block_height ?? row.block_height,
            absolute_slot: repairSlot ? row.absolute_slot : stored.absolute_slot ?? row.absolute_slot,
            epoch_no: repairSlot ? row.epoch_no ?? stored.epoch_no : stored.epoch_no ?? row.epoch_no,
            tx_timestamp: stored.tx_timestamp ?? row.tx_timestamp,
            tx_size: stored.tx_size ?? row.tx_size,
          }];
        });
        if (updates.length === 0) return;
        await txsTable.bulkPut(convertTransactionsForStorage(updates, WalletStore.state.utxos as Cardano.Utxo[]));
        debugLog(`Reconciled ${updates.length}/${hashes.length} wallet transaction(s)`);
      });
    } catch (e) {
      debugLog('healMissingTxCbor failed:', e);
    }
  }

  /**
   * Sync assets information
   * @param uniqueUnits - Array of unique asset units to sync
   */
  async syncAssets(uniqueUnits: string[]): Promise<void> {
    if (!uniqueUnits || uniqueUnits.length === 0) {
      return;
    }

    type AssetRow = { asset: string } & Record<string, unknown>;
    const ASSET_METADATA_RETRY_TTL_MS = 24 * 60 * 60 * 1000;
    const blockchainDB: Dexie = await this.walletBg.getBlockchainDb();
    const assetsTable: Table<AssetRow, IndexableType> = blockchainDB.table('assets');
    const existingRows = await assetsTable.bulkGet(uniqueUnits);
    const now = Date.now();
    const units = uniqueUnits.filter((unit, idx) => {
      const row = existingRows[idx] as (AssetRow & { metadata?: unknown; metadataFetchedAt?: number }) | undefined;
      if (!row) return true;
      if (row.metadata) return false; // registered rows are permanent
      return now - (row.metadataFetchedAt ?? 0) > ASSET_METADATA_RETRY_TTL_MS; // unstamped legacy rows qualify immediately
    });
    const promises: Promise<AssetRow[] | null>[] = [];
    const smallerArrays: string[][] = chunkArray({ input: units, bytesSize: 4000 });
    smallerArrays.forEach((smallerArray: string[]) => {
      promises.push(this.getAssetsInfo(smallerArray));
    });
    const resAll = await Promise.all(promises);
    const assets = resAll.flat().filter((res): res is AssetRow => !!res);
    if (assets.length === 0) return;
    const stamped = assets.map((a) => (a['metadata'] ? a : { ...a, metadataFetchedAt: now }));
    await assetsTable.bulkPut(stamped);
    // Publish the fresh rows into the in-memory map SYNCHRONOUSLY, not just the
    // DB: applyUtxos awaits this method and immediately resolves token metadata
    // through NetworkStore.state.assets. On a fresh profile the assets liveQuery
    // has already fired on an empty table, and its refresh only lands after
    // setAssets has baked metadata-less tokens — first login then shows raw
    // (undivided-by-decimals) balances until the next login rebuilds them.
    NetworkStore.setAssets({
      ...NetworkStore.state.assets,
      ...Object.fromEntries(stamped.map(a => [a.asset, a])),
    });
  }

  /**
   * Sync key information for known addresses
   * @param knownAddresses - Array of known addresses to sync keys for
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- legacy public signature; callers consume the raw resolved-keys map
  async syncKeys(knownAddresses: string[]): Promise<any> {

    if (!knownAddresses || knownAddresses.length === 0) {
      return null;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- resolver returns a dynamic path->key map
    let resolvedKeys: any = {};
    try {
      const db = await this.walletBg.getDb();
      const addressesTable = db.table('addresses');
      if (!addressesTable) {
        console.error('syncKeys error - No Addresses Table');
        throw new Error('No Addresses Table.');
      }

      resolvedKeys = this.walletBg.resolvePathsForMissingAddresses(knownAddresses);

      await db.transaction('rw', addressesTable, async () => {
        await addressesTable.clear();
        await addressesTable.put({
          address: this.walletBg.publicKey,
          resolvedKeys
        });
      });
      WalletStore.setKeys(resolvedKeys);
      return resolvedKeys;
    } catch (err) {
      console.error(`Failed to open database: ${err}`);
      return resolvedKeys;
    }
  }

  /**
   * Get assets information for specific units
   */
  async getAssetsInfo(units: string[]) {
    if (!units || units.length == 0) {
      return null;
    }
    try {
      const res: AxiosResponse = await this.api.getAssetsInfo(units);
      if (res.status === 200 && res.data.length > 0) {
        debugLog(res.data);
        return res.data;
      }
    } catch (e) {
      debugLog(e);
    }
    return null;
  }

  /**
   * Get the block height of the latest transaction
   * @returns The latest transaction's block height, or 0 if no transactions exist
   */
  async getLatestTransactionBlockHeight(): Promise<number> {
    try {
      const db = await this.walletBg.getDb();
      const transactionsTable = db.table('transactions');

      if (!transactionsTable) {
        return 0;
      }

      // Get all transactions and find the one with the highest block_height
      const transactions = await transactionsTable.toArray();

      if (!transactions || transactions.length === 0) {
        return 0;
      }

      // Find the transaction with the maximum block_height
      const latestTx = transactions.reduce((latest, current) => {
        return (current.block_height || 0) > (latest.block_height || 0) ? current : latest;
      });

      const blockHeight = latestTx.block_height || 0;
      debugLog(`Latest transaction block height: ${blockHeight}`);
      return blockHeight;

    } catch (e) {
      debugLog('Error getting latest transaction block height:', e);
      return 0;
    }
  }
}

export default SyncService;
