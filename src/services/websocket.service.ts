import { MUSASHI_SYNC } from '@/utils/musashi';
import { debugLog } from '@/utils/debug';
import LoadingState from '@/stores/loading';
import FIFOCache from 'tiny-fifo-cache';
import { midnightStore } from '@/stores/midnightStore';
import { PROVE_MESSAGE_TYPES } from '@/services/crossDevice/proveProtocol';
import { isBitcoinCursorFrame } from '@/chains/bitcoin/bitcoinWire';
import { usageWorker } from '@/services/usageCounters/usageWorker';
import { historyCheckpoint } from '@/services/historyCheckpoint';

interface WsSyncBlock {
  hash: string;
  height: number;
  // Cardano-only fields. Bitcoin block payloads omit these (or send 0).
  // gero-sync populates them via EpochSlotCalculator on the server side, so the wallet
  // can render the dashboard top bar progress and the sign popup TTL relative time
  // without needing a separate tip query.
  slot?: number;
  epoch?: number;
  epoch_slot?: number;
  time?: number;
}

export interface WsSyncMessage {
  type: string;
  block?: WsSyncBlock;
  [key: string]: unknown;
}

interface WsHandlers {
  onSync?: (data: WsSyncMessage, rebuildCurrent?: () => boolean) => Promise<void>;
  onRollback?: (data: WsSyncMessage) => Promise<void>;
  onForceResync?: () => Promise<void>;
  // Cross-device signing bridge (ships DARK behind isCrossDeviceSigningEnabled).
  // Purely additive: when unset, cross-device message types fall through to the
  // existing "unknown type" default and nothing else changes.
  onCrossDeviceMessage?: (raw: unknown) => void;
  /**
   * Fired inside onopen, immediately after SUBSCRIBE is sent, on the initial connect
   * and every reconnect. The socket is guaranteed OPEN and SUBSCRIBE precedes anything
   * sent from here on the same ordered stream. Used to publish the cross-device
   * DEVICE_REGISTER (which the relay rejects if it arrives before SUBSCRIBE).
   */
  onSocketOpen?: () => void;
  /**
   * The `ANNOUNCEMENTS` frame: the version number of the public announcement feed. A poke and
   * nothing more. It carries no content, and nothing but that number is read from it; whoever
   * handles it reads the feed and verifies every signature there (announcementEngine).
   */
  onAnnouncements?: (seq: unknown) => void;
  /**
   * Bitcoin `BTC_INCOMPLETE`: a read for the wallet failed on the server, which sent
   * this instead of an update. Keep the last complete data; the server retries.
   */
  onIncomplete?: (data: WsSyncMessage) => void;
  /** `ERROR`: the server refused the SUBSCRIBE. `code` is a stable token, `message` is for logs only. */
  onError?: (code: string) => void;
  /**
   * Bitcoin `SP_OUTPUTS` (gero-sync docs/bitcoin-wire.md, "Silent Payments"): outputs found with the
   * wallet's scan key and the scan cursor. Untrusted: the handler checks every output.
   */
  onSilentPaymentOutputs?: (data: Record<string, unknown>) => void | Promise<void>;
  /** Bitcoin `SP_STATUS`: why the silent payment scan is not (or no longer fully) running. */
  onSilentPaymentStatus?: (status: string) => void;
}

/** The SUBSCRIBE's `silent_payments` field (gero-sync docs/bitcoin-wire.md). Holds the scan key. */
export interface SilentPaymentSubscription {
  scan_key: string;
  spend_pub_key: string;
  birthday: number;
  scanned_to: number;
}

/** Bitcoin-only extras of a SUBSCRIBE. */
export interface BitcoinSubscribeExtras {
  /** Found silent payment addresses, watched with the derived set */
  extraAddresses?: string[];
  /** Silent payment scanning, when receiving is on */
  silentPayments?: SilentPaymentSubscription | null;
}

/**
 * Progress line for the catch-up overlay, or null when the server's counts are
 * unusable. The counts come from the sync server, so only finite non-negative
 * integers are accepted and the result is plain text (the overlay renders it as
 * text, never as markup).
 */
export function catchUpProgressText(rawSent: unknown, rawTotal: unknown): string | null {
  const sent = typeof rawSent === 'number' ? rawSent : NaN;
  const total = typeof rawTotal === 'number' ? rawTotal : NaN;
  if (!Number.isSafeInteger(sent) || !Number.isSafeInteger(total) || sent <= 0 || total <= 0) return null;
  return `Syncing wallet data...\n${Math.min(sent, total)}/${total} transactions`;
}

// Run immediately while idle. A failed delivery must release the following one.
function createSerialQueue() {
  let pending: Promise<void> | undefined;
  return (task: () => void | Promise<void>): Promise<void> | undefined => {
    const result = pending ? pending.then(task) : task();
    if (!result) return undefined;
    const done = result.catch(error => debugLog('Wallet frame failed', error));
    pending = done;
    void done.then(() => { if (pending === done) pending = undefined; });
    return done;
  };
}

// Relay message types routed to the cross-device signing bridge. The first six are
// the CrossDeviceMessageType wire messages (src/services/crossDevice/protocol.ts);
// WAKE_PENDING is a relay CONTROL frame (unsigned, not a CrossDeviceMessage) that the
// signing service special-cases in handleInbound — it MUST be allow-listed here too or
// the requester never learns the target was offline and never re-issues on wake.
// The XDP proving frames (gero-xprove/v1) ride the SAME socket and the same
// bridge hand-off. They come from PROVE_MESSAGE_TYPES rather than a second hand-
// maintained literal: this array is exactly the kind of list that goes stale (see
// the WAKE_PENDING note above), and a missing proving type would drop jobs into
// the sync switch's unknown-type default with no breadcrumb.
const CROSS_DEVICE_MESSAGE_TYPES: readonly string[] = [
  'DEVICE_REGISTER',
  // Session-bound registration (relay contract §5): the per-SUBSCRIBE challenge the
  // extension signs into DEVICE_REGISTER, and the answer to a DEVICE_UNREGISTER.
  // Without these two they fall into the sync switch's unknown-type default.
  'DEVICE_CHALLENGE',
  'DEVICE_UNREGISTER_ACK',
  'DEVICES',
  'DEVICE_REGISTER_ACK',
  'SIGN_REQUEST',
  'SIGN_RESPONSE',
  'PAIR_CONFIRM',
  'WAKE_PENDING',
  // Its counterpart: the request reached nobody and the relay could send no wake. Unsigned too,
  // and missing here it would fall into the unknown-type default, so the requester would wait
  // out its whole time (websocket.service.wakeFrames.spec.ts).
  'WAKE_UNAVAILABLE',
  ...PROVE_MESSAGE_TYPES,
];

/**
 * `programmableAddresses` as the SUBSCRIBE may carry it: Cardano only, and only a list of
 * strings. connect() takes it in the positional slot that once carried the Midnight shielded
 * viewing key, so a stale caller passing a key there must never get it onto the wire.
 */
function cardanoAddressList(chain: string | null, value: unknown): string[] | null {
  if (chain !== 'CARDANO' || !Array.isArray(value)) return null;
  return value.filter((entry): entry is string => typeof entry === 'string');
}

class WebSocketService {
  private ws: WebSocket | null = null;
  private handlers: WsHandlers = {};
  private stakeAddress: string | null = null;
  private credentials: string[] | null = null;
  // BTC-only: explicit watched address set sent in place of Cardano `credentials`
  // (CONTRACT-btc-wire.md). Null for Cardano, so the Cardano SUBSCRIBE payload is
  // unaffected. See openConnection() for the chain-branched SUBSCRIBE.
  private addresses: string[] | null = null;
  // Cardano-only: CIP-113 addresses owned by this wallet's payment keys, which sit under
  // other reward addresses than the anchor (WalletBg.programmableSubscriptionAddresses).
  // Sent only when non-empty, so every other SUBSCRIBE payload is unchanged.
  private programmableAddresses: string[] | null = null;
  // BTC-only: found silent payment addresses, watched beside the derived set
  private bitcoinExtraAddresses: string[] = [];
  // BTC-only: the silent payment scan request. OX Agent: holds the scan key, a secret. It
  // lives in this socket's memory only, goes nowhere but the SUBSCRIBE, is never logged,
  // and is dropped by close()
  private silentPayments: SilentPaymentSubscription | null = null;
  private chain: string | null = null;
  private network: string | null = null;
  private lastSyncedBlock: number = 0;
  private midnightLastTxId: number | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private syncCheckTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempt: number = 0;
  private tipCache = new FIFOCache(10);
  private readonly cardanoWrites = createSerialQueue();
  private intentionallyClosed = false;
  private syncResolve: (() => void) | null = null;
  private catchingUp = false;
  private pendingTxBatches: WsSyncMessage[] = [];
  /**
   * A history back-fill is running (see {@link backfillHistory}): its replay is held in
   * `pendingTxBatches` until its answer, and the cursor stays at the tip meanwhile.
   */
  private backfilling = false;
  /** Gives up on a back-fill whose answer never comes (see backfillHistory). */
  private backfillTimer: ReturnType<typeof setTimeout> | null = null;
  /** The arm the current SUBSCRIBE made (see LoadingState.setSyncPending). */
  private syncPendingToken = 0;
  private rebuild: {
    resolve: (applied: Promise<void>) => void;
    reject: (error: Error) => void;
    previousBlock: number;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  get subscriptionGeneration(): number {
    return this.syncPendingToken;
  }
  /** Backstop release for an arm whose answer never comes (see armSyncPending). */
  private syncPendingTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly RECONNECT_DELAYS = [3000, 5000, 10000, 30000];
  // SYNC_CHECK doubles as the MV3 keep-alive. The service worker is torn down
  // after 30s idle; a WebSocket send/receive resets that idle timer (Chrome 116+),
  // so pinging every 25s keeps the worker AND the socket alive. Without it the
  // worker recycled every ~30-42s, re-running login and, for cross-device,
  // evicting + re-registering this device on the relay so siblings saw it flap in
  // and out. SYNC_CHECK is idempotent + relay-handled, so this needs no relay
  // change; it also keeps sync fresher. Must stay < 30s.
  private readonly SYNC_CHECK_INTERVAL = 25_000;
  // Longest a SUBSCRIBE may stay unanswered before syncPending is released
  // anyway. Matches waitForSync's default: a full catch-up can queue behind
  // gero-sync's heavy-fetch permit for minutes.
  private readonly SYNC_PENDING_MAX_MS = 300_000;
  private readonly WS_BASE_URL = import.meta.env['VITE_SYNC_WS_URL'] || 'wss://sync.gerowallet.io';

  connect(
    chain: string,
    network: string,
    stakeAddress: string,
    lastSyncedBlock: number,
    handlers: WsHandlers,
    credentials?: string[],
    // BTC subscription identity: the derived watched address set. Cardano leaves
    // this unset and keeps sending `credentials`. Only the BITCOIN branch of the
    // SUBSCRIBE payload reads it (CONTRACT-btc-wire.md).
    addresses?: string[],
    /**
     * Midnight-only resume cursor — wallet's highest applied indexer txId.
     * gero-sync seeds its per-address `lastTxIds` from this so the
     * subscription opens at (cursor+1). Null = no persisted state → full
     * history replay. Reconnects re-use the latest value so we don't
     * re-pay replay cost on every dropped WS.
     */
    midnightLastTxId?: number | null,
    // Cardano-only, see the `programmableAddresses` field.
    programmableAddresses?: string[],
    // Bitcoin-only: found silent payment addresses and the scan request
    bitcoinExtras?: BitcoinSubscribeExtras,
  ): void {
    this.close();
    this.chain = chain;
    this.network = network;
    this.stakeAddress = stakeAddress;
    this.lastSyncedBlock = lastSyncedBlock;
    this.handlers = handlers;
    this.credentials = credentials || null;
    this.addresses = addresses || null;
    this.programmableAddresses = cardanoAddressList(chain, programmableAddresses);
    if (chain === 'BITCOIN') {
      this.bitcoinExtraAddresses = [...(bitcoinExtras?.extraAddresses ?? [])];
      this.silentPayments = bitcoinExtras?.silentPayments ?? null;
    }
    this.midnightLastTxId = midnightLastTxId ?? null;
    this.intentionallyClosed = false;
    this.reconnectAttempt = 0;
    this.openConnection();
  }

  private openConnection(): void {
    if (this.intentionallyClosed) return;

    LoadingState.setConnecting(true);
    const endpoint = this.network === 'MUSASHI' ? MUSASHI_SYNC : this.WS_BASE_URL;
    const url = `${endpoint}/ws/sync`;
    debugLog('WebSocket connecting to', url);

    try {
      this.ws = new WebSocket(url);
    } catch (e) {
      debugLog('WebSocket creation failed:', e);
      this.scheduleReconnect();
      return;
    }

    this.ws.onopen = () => {
      debugLog('🔌 WebSocket connected');
      LoadingState.setConnected(true);
      // Armed before `connecting` drops: each setter is its own port message, so
      // the other order gave the dashboard one frame with neither flag set, in
      // which an empty store read as "no transactions". Nothing can arrive before
      // the SUBSCRIBE sent below. Cleared once gero-sync's first answer to that
      // SUBSCRIBE has been applied (see clearSyncPendingWhenApplied).
      this.armSyncPending();
      LoadingState.setConnecting(false);
      LoadingState.setText('');
      this.reconnectAttempt = 0;

      // Re-read the Midnight resume cursor at every connect attempt. The
      // wallet's `applyUtxoDeltas` may have advanced `lastMidnightTxId` since
      // the last SUBSCRIBE (auto-reconnect after a transient WS drop, network
      // hiccup, BG SW wake-up). Stale cursor = needless replay on every drop.
      //
      // A NULL cursor from the caller is an instruction, not a missing value:
      // midnight-sync.service passes null to force a full replay when the
      // wallet has a cursor but no preserved UTxOs. Live-reading over the top
      // of it re-sent the stale cursor, gero-sync answered SYNC_CHECK "caught
      // up", and the balance stayed empty forever. Only refresh a cursor the
      // caller actually supplied.
      let liveMidnightCursor: number | null = this.midnightLastTxId;
      if (this.chain === 'MIDNIGHT' && this.midnightLastTxId != null) {
        const live = (midnightStore as { lastMidnightTxId?: number | null }).lastMidnightTxId;
        if (typeof live === 'number' && live >= 0) liveMidnightCursor = live;
      }
      debugLog(`📤 SUBSCRIBE: chain=${this.chain} network=${this.network} address=${this.stakeAddress} lastSyncedBlock=${this.lastSyncedBlock} midnightLastTxId=${liveMidnightCursor}`);
      if (this.chain === 'BITCOIN') {
        // BTC subscribes with the explicit derived address set; the cursor is a block
        // height (gero-sync docs/bitcoin-wire.md v1). No `credentials` (no stake fan-out).
        // Kept in a separate branch so the Cardano payload below is byte-identical.
        this.send({
          type: 'SUBSCRIBE',
          chain: this.chain,
          network: this.network,
          address: this.stakeAddress, // anchor = segwit external idx 0
          addresses: this.bitcoinSubscribeAddresses(),
          lastSyncedBlock: this.lastSyncedBlock,
          platform: 'extension',
          ...(this.silentPayments && { silent_payments: this.silentPayments }),
        });
      } else if (this.chain === 'SOLANA') {
        // Solana (gero-sync docs/solana-wire.md): one base58 address, and the cursor is a
        // slot. credentials / addresses / programmableAddresses are ignored for Solana.
        this.send({
          type: 'SUBSCRIBE',
          chain: this.chain,
          network: this.network,
          address: this.stakeAddress,
          lastSyncedBlock: this.lastSyncedBlock,
          platform: 'extension',
        });
      } else {
        this.send({
          type: 'SUBSCRIBE',
          chain: this.chain,
          network: this.network,
          address: this.stakeAddress,
          lastSyncedBlock: this.lastSyncedBlock,
          credentials: this.credentials,
          ...this.programmableAddressesField(),
          platform: 'extension',
          // Midnight-only: included regardless of chain so server can ignore on
          // non-Midnight chains. Null = no persisted cursor (gero-sync full
          // replay).
          midnightLastTxId: liveMidnightCursor,
          // Never the shielded viewing key: shielded notes are found by local
          // trial decryption of the public zswap event stream, so the server
          // has no need to see this wallet's incoming payments.
          midnightChainGeneration: midnightStore.chainIdentity?.network === this.network
            ? midnightStore.chainIdentity.generation : null,
        });
      }

      // Socket is OPEN and SUBSCRIBE has been queued on this ordered stream. Let
      // subscribers (e.g. cross-device DEVICE_REGISTER) send now, after SUBSCRIBE.
      this.handlers.onSocketOpen?.();

      this.startSyncCheck();
    };

    const socket = this.ws;
    const cardanoFrames = createSerialQueue();
    const deliver = (raw: string) => { if (this.ws === socket) this.handleMessage(raw); };
    const receive = (event: MessageEvent) => {
      if (event.data instanceof ArrayBuffer) {
        const compressed = new Response(event.data).body!;
        return new Response(compressed.pipeThrough(new DecompressionStream('gzip'))).text().then(deliver);
      }
      return deliver(event.data);
    };
    socket.binaryType = 'arraybuffer';
    socket.onmessage = (event: MessageEvent) => {
      // A short rollback frame can arrive while a compressed certification is still decoding.
      if (this.chain === 'CARDANO') return cardanoFrames(() => receive(event));
      return receive(event);
    };

    this.ws.onclose = (event: CloseEvent) => {
      this.abortRebuild('Socket closed');
      // A replay cut short is dropped whole: nothing of it was stored and the cursor never
      // left the tip, so the reconnect's SUBSCRIBE asks for the gap only. The back-fill stays
      // owed in the wallet's config (WalletBg.historyBackfillDue decides when to ask again).
      this.endBackfill();
      debugLog('WebSocket closed:', event.code, event.reason);
      LoadingState.setConnected(false);
      LoadingState.setConnecting(false);
      // Nothing can answer a closed socket; the reconnect's SUBSCRIBE re-arms it.
      this.clearSyncPendingTimer();
      LoadingState.setSyncPending(false);
      this.stopSyncCheck();

      if (!this.intentionallyClosed) {
        LoadingState.setText('Wallet is Disconnected from the Network.\nReconnecting ...');
        this.scheduleReconnect();
      }
    };

    this.ws.onerror = (event: Event) => {
      debugLog('WebSocket error:', event);
    };
  }

  private applyWalletFrame(handler: WsHandlers['onSync'], frame: WsSyncMessage): Promise<void> | undefined {
    if (!handler) return undefined;
    if (this.chain !== 'CARDANO') return handler(frame);
    // Which SUBSCRIBE was out when the frame came in: it may be applied after the next one.
    historyCheckpoint.received(frame);
    const session = this.handlers;
    return this.cardanoWrites(() => this.handlers === session ? handler(frame) : undefined);
  }

  private handleMessage(raw: string): void {
    try {
      const data: WsSyncMessage = JSON.parse(raw);
      const type = data.type;
      // The arm this frame answers. Taken before any handler runs: a handler may
      // re-subscribe (credential expansion), and that new arm must survive the
      // release of the answer that caused it.
      const token = this.syncPendingToken;

      // Cross-device signing bridge: forward relay messages to the injected
      // handler and return before the sync switch. The relay sends DEVICES to
      // every subscriber (broadcast on SUBSCRIBE), so these types appear on the
      // wire even with the feature off; walletManager wires a live closure that
      // no-ops when no bridge exists, keeping them out of the "unknown type"
      // branch. SYNC/ROLLBACK/FORCE_RESYNC handling is unchanged.
      if (this.handlers.onCrossDeviceMessage && CROSS_DEVICE_MESSAGE_TYPES.includes(type)) {
        this.handlers.onCrossDeviceMessage(data);
        return;
      }

      // A back-fill whose replay found nothing is answered with SYNC_CHECK_OK: it ends the
      // back-fill as a CATCH_UP_COMPLETE would, applying whatever was held meanwhile. Only
      // with a block, which becomes the cursor (one without leaves it to the timeout).
      const backfillAnswer = this.backfilling && type === 'SYNC_CHECK_OK' && this.answersSubscribe(data) &&
        !!data.block?.hash;
      switch (backfillAnswer ? 'CATCH_UP_COMPLETE' : type) {
        case 'SYNC': {
          // Midnight streams carry independent transaction cursors. Deduplicating
          // by block hash drops every transaction after the first in a block;
          // batching across generations can relabel an old chain's events.
          if (this.chain === 'MIDNIGHT') {
            const applied = this.handlers.onSync?.(data)?.catch((error) => debugLog('Midnight sync failed', error));
            if (this.answersSubscribe(data)) this.clearSyncPendingWhenApplied(applied, token);
            break;
          }
          const txCount = Array.isArray(data['transactions']) ? data['transactions'].length : 0;
          const blockHeight = data.block?.height || 0;
          debugLog(`📥 SYNC received: ${txCount} tx(s), block ${blockHeight}`);

          if (this.catchingUp) {
            // During catch-up, accumulate batches — don't write to DB yet
            this.pendingTxBatches.push(data);
            // Update progress bar
            const total = data['catch_up_total'];
            const sent = data['catch_up_sent'];
            debugLog(`📊 Progress: ${String(sent)}/${String(total)}`);
            const progressText = catchUpProgressText(sent, total);
            if (progressText) {
              const pct = Math.round((Math.min(sent as number, total as number) / (total as number)) * 90); // 0-90%, last 10% for processing
              LoadingState.setProgress(pct);
              LoadingState.setText(progressText);
            }
            debugLog(`📦 Accumulated batch (${this.pendingTxBatches.length} batches so far)`);
          } else {
            // Normal real-time sync — process immediately
            if (this.chain === 'BITCOIN') {
              // Several Bitcoin SYNCs carry the same tip (a mempool payment, the SYNC
              // after a ROLLBACK, catch-up batches ending in one block): never drop one
              // by its block hash. Transactions merge by txid and the coin set replaces.
              const applied = this.handlers.onSync?.(data);
              // The cursor moves only once the frame is in the store: a failed apply
              // must not claim the history it carried.
              if (isBitcoinCursorFrame(data)) {
                const height = data.block.height;
                void Promise.resolve(applied).then(
                  () => { this.lastSyncedBlock = height; },
                  () => undefined,
                );
              }
              if (this.answersSubscribe(data)) this.clearSyncPendingWhenApplied(applied, token);
              break;
            }
            if (data.block?.hash && this.tipCache.get(data.block.hash)) {
              debugLog('⏭️ Duplicate block hash, skipping');
              // A duplicate SUBSCRIBE answer is still an answer: the store
              // already holds this block.
              if (this.answersSubscribe(data)) LoadingState.setSyncPending(false, token);
              return;
            }
            if (data.block?.hash) {
              this.tipCache.put(data.block.hash, true);
            }
            if (data.block?.height) {
              this.lastSyncedBlock = data.block.height;
            }
            const applied = this.applyWalletFrame(this.handlers.onSync, data);
            // A realtime block, or one batch of a reconnect gap, is not the
            // answer: gero-sync sends the rest of the gap after it.
            if (this.answersSubscribe(data)) this.clearSyncPendingWhenApplied(applied, token);
          }
          break;
        }

        case 'CATCH_UP_COMPLETE': {
          if (this.chain === 'MIDNIGHT') {
            // Midnight history arrives through the generation-stamped streams.
            // Generic catch-up snapshots have no generation and cannot replace it.
            this.pendingTxBatches = [];
            this.catchingUp = false;
            LoadingState.setProgress(100);
            LoadingState.setSyncPending(false, token);
            if (this.syncResolve) { this.syncResolve(); this.syncResolve = null; }
            break;
          }
          LoadingState.setProgress(95);
          LoadingState.setText('Processing transactions...');
          const block = data.block as { height: number; hash: string; slot: number; epoch: number; time: number } | undefined;
          debugLog(`✅ Catch-up complete: ${data['totalTransactions']} transactions up to block ${block?.height}`);

          // Combine accumulated batches (if any) into one SYNC payload
          const allTransactions = this.pendingTxBatches.flatMap(batch =>
            Array.isArray(batch['transactions']) ? batch['transactions'] : []
          );
          const lastBatch = this.pendingTxBatches[this.pendingTxBatches.length - 1];

          // Always pass through UTxOs, addresses, account from CATCH_UP_COMPLETE
          const combinedPayload: WsSyncMessage = {
            ...(lastBatch || {}),
            type: 'SYNC',
            transactions: allTransactions.length > 0 ? allTransactions : undefined,
            block: block || { height: (data['blockHeight'] as number) || 0, hash: '' },
            // The combined payload stands for CATCH_UP_COMPLETE, not its last batch:
            // its block is the tip the history covers (Bitcoin reads this as a cursor).
            catch_up_total: null,
            catch_up_sent: null,
            history_truncated: data['history_truncated'],
            utxos: data['utxos'],
            addresses: data['addresses'],
            account: data['account'],
            // Solana's snapshot (balance, tokens, tip slot, truncation) is on CATCH_UP_COMPLETE
            // itself; a wallet with no history has no SYNC batch to carry it.
            ...Object.fromEntries(Object.entries(data).filter(([key]) => key.startsWith('solana_'))),
            // Tells SyncService that the history a grown range owed is in once this is stored.
            ...(this.backfilling ? { historyBackfill: true } : {}),
          };
          this.stopBackfill();
          debugLog(`📤 Processing ${allTransactions.length} transactions + ${(data['utxos'] as unknown[])?.length || 0} UTxOs`);
          if (this.rebuild) {
            if (data['totalTransactions'] !== allTransactions.length || data['history_truncated']) {
              this.abortRebuild('Incomplete history response');
            } else {
              this.applyRebuild({ ...combinedPayload, transactions: allTransactions });
            }
            break;
          }
          if (this.chain === 'SOLANA') {
            // Solana's `block` here is the tip, for display. The cursor is the newest slot
            // actually delivered (docs/solana-wire.md), so a reconnect re-reads from there.
            const slots = allTransactions.map((tx) => Number((tx as { absolute_slot?: number }).absolute_slot) || 0);
            if (slots.length > 0) this.lastSyncedBlock = Math.max(this.lastSyncedBlock, ...slots);
          } else {
            this.lastSyncedBlock = block?.height || (data['blockHeight'] as number) || 0;
          }
          this.clearSyncPendingWhenApplied(this.applyWalletFrame(this.handlers.onSync, combinedPayload), token);
          this.pendingTxBatches = [];

          this.catchingUp = false;
          LoadingState.setProgress(100);
          if (this.syncResolve) { this.syncResolve(); this.syncResolve = null; }
          break;
        }

        case 'ROLLBACK': {
          debugLog(`⚠️ ROLLBACK to slot ${data['rollbackToSlot']}`);
          const slot = data['rollbackToSlot'];
          if (this.chain === 'CARDANO' && typeof slot === 'number' && Number.isSafeInteger(slot) && slot >= 0) {
            this.tipCache.flush();
            this.pendingTxBatches = [];
            this.catchingUp = false;
            this.applyWalletFrame(this.handlers.onRollback, data);
            // ROLLBACK carries a chain point. SUBSCRIBE also refreshes the wallet's UTxOs and balance.
            const height = data['rollbackToHeight'];
            this.resubscribe(typeof height === 'number' && Number.isSafeInteger(height) && height >= 0 ? height : 0);
          } else {
            this.handlers.onRollback?.(data);
          }
          break;
        }

        case 'SYNC_CHECK_OK':
          debugLog('✅ SYNC_CHECK: caught up');
          // A keep-alive during a back-fill: its tip must not become the stored cursor while
          // the replay (and any realtime block held with it) is not stored yet.
          if (this.backfilling) break;
          if (this.rebuild) {
            // Only a SUBSCRIBE answer can confirm an empty, from-zero history.
            // A periodic keep-alive can still arrive after pausing the timer.
            if (!this.answersSubscribe(data)) break;
            if (this.pendingTxBatches.length || !Array.isArray(data['utxos']) || data['utxos'].length) {
              this.abortRebuild('Unconfirmed empty history');
            } else {
              this.applyRebuild({ ...data, type: 'SYNC', transactions: [] });
            }
            break;
          }
          // SYNC_CHECK_OK may include utxos, addresses, account (on initial connect)
          // and/or block (always, post tip-cache fix in gero-sync). Forward whenever
          // there's anything actionable so the dashboard tooltip can update from the
          // periodic keep-alive even when no UTxOs are attached.
          //
          // IMPORTANT: type goes AFTER the spread — otherwise data.type ('SYNC_CHECK_OK')
          // overwrites it and setSync's `type === 'SYNC'` guard rejects the message.
          // Midnight must also validate/record a blockless successful check.
          if (this.chain === 'MIDNIGHT' || data['utxos'] || data['addresses'] || data['account'] || data['block']) {
            const applied = this.applyWalletFrame(this.handlers.onSync, { ...data, type: 'SYNC' } as WsSyncMessage);
            // "Caught up" answers the SUBSCRIBE: the local list IS the chain's.
            // A keep-alive reply does not, even one to a SYNC_CHECK sent after it.
            if (this.answersSubscribe(data)) this.clearSyncPendingWhenApplied(applied, token);
          }
          if (this.syncResolve) { this.syncResolve(); this.syncResolve = null; }
          break;

        case 'FORCE_RESYNC':
          debugLog('🔄 Force resync requested by admin');
          this.lastSyncedBlock = 0;
          this.handlers.onForceResync?.();
          break;

        case 'SP_OUTPUTS':
          if (this.chain === 'BITCOIN') void Promise.resolve(this.handlers.onSilentPaymentOutputs?.(data as unknown as Record<string, unknown>)).catch(() => undefined);
          break;

        case 'SP_STATUS':
          if (this.chain === 'BITCOIN' && typeof data['status'] === 'string') this.handlers.onSilentPaymentStatus?.(data['status']);
          break;

        case 'BTC_INCOMPLETE':
          // A Bitcoin read failed on the server (gero-sync docs/bitcoin-wire.md). Nothing
          // here is data: the last complete balance, coins and history stay as they are,
          // and syncPending stays armed so an unanswered SUBSCRIBE never reads as an empty
          // wallet. A catch-up cut short is sent again in full from its first batch, so
          // the batches gathered so far are dropped.
          debugLog(`⚠️ BTC_INCOMPLETE: ${String(data['reason'])}`);
          this.pendingTxBatches = [];
          this.handlers.onIncomplete?.(data);
          break;

        case 'ERROR': {
          this.abortRebuild('History subscription failed');
          // The server refused the SUBSCRIBE and registered nothing; no answer will come.
          const code = typeof data['code'] === 'string' ? data['code'] : 'UNKNOWN';
          debugLog(`❌ gero-sync ERROR: ${code}`);
          this.pendingTxBatches = [];
          this.catchingUp = false;
          LoadingState.setSyncPending(false, token);
          if (this.syncResolve) { this.syncResolve(); this.syncResolve = null; }
          this.handlers.onError?.(code);
          break;
        }

        case 'ANNOUNCEMENTS':
          // Not sync data: it answers no SUBSCRIBE and touches no sync state.
          this.handlers.onAnnouncements?.(data['seq']);
          break;

        default:
          debugLog('❓ Unknown WebSocket message type:', type);
      }
    } catch (e) {
      debugLog('Failed to parse WebSocket message:', e);
    }
  }

  private send(data: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
    }
  }

  /**
   * Arms `syncPending` for a SUBSCRIBE about to go out, with a backstop release
   * in case its answer never comes (a server that predates the answer shape
   * {@link answersSubscribe} relies on, or a catch-up that silently stalls).
   */
  private armSyncPending(): void {
    this.abortRebuild('Subscription replaced');
    // Until this SUBSCRIBE is answered, how far the stored history is complete is not known.
    if (this.chain === 'CARDANO') historyCheckpoint.subscribed();
    const token = LoadingState.setSyncPending(true);
    this.syncPendingToken = token;
    this.clearSyncPendingTimer();
    this.syncPendingTimer = setTimeout(() => {
      this.syncPendingTimer = null;
      LoadingState.setSyncPending(false, token);
    }, this.SYNC_PENDING_MAX_MS);
  }

  private clearSyncPendingTimer(): void {
    if (this.syncPendingTimer) {
      clearTimeout(this.syncPendingTimer);
      this.syncPendingTimer = null;
    }
  }

  /**
   * Whether a frame is gero-sync's answer to a SUBSCRIBE (per CatchUpService on
   * gero-sync `development`). Every answer carries the subscription's
   * `addresses`: SYNC_CHECK_OK for a wallet with nothing new (reconnect or
   * fresh), the single SYNC of a Bitcoin reconnect, and CATCH_UP_COMPLETE.
   * Nothing else does: a keep-alive SYNC_CHECK_OK carries only `block`, and
   * realtime blocks, reconnect-gap batches and catch-up batches are plain SYNCs
   * that come BEFORE the answer. Releasing on those dropped the indicator while
   * the rest of the gap was still on its way.
   */
  private answersSubscribe(data: WsSyncMessage): boolean {
    return Array.isArray(data['addresses']);
  }

  /**
   * Releases `syncPending` once an answer from gero-sync has been APPLIED, not
   * merely received. `onSync` resolves when the transactions are written
   * (walletManager → tipMutex → setSync → Dexie commit), but the rows reach the
   * store only in the TransactionsLoader pass that Dexie starts from a timer
   * queued at that commit. So the release is deferred one macrotask: by then
   * that pass, if there is one, has issued its read, which is when it raises
   * `loadingTxs` (see TransactionsLoader.load), and the store completes the
   * release when the pass has put the rows in (see LoadingState.setSyncPending). A release for a superseded arm is ignored
   * there. A handler that returns nothing still releases; a rejection
   * propagates exactly as before.
   */
  private clearSyncPendingWhenApplied(applied: unknown, token: number): void {
    void Promise.resolve(applied).finally(() => {
      setTimeout(() => LoadingState.setSyncPending(false, token), 0);
    });
  }

  /**
   * Public passthrough for sending an arbitrary message over the existing
   * socket. Used by the cross-device signing transport adapter (wsTransport.ts)
   * to publish relay messages. Thin wrapper over the private `send`; obeys the
   * same OPEN-socket guard, so it is a no-op when disconnected.
   */
  sendRaw(msg: object): void {
    this.send(msg);
  }

  private startSyncCheck(): void {
    this.stopSyncCheck();
    this.syncCheckTimer = setInterval(() => this.sendSyncCheck(), this.SYNC_CHECK_INTERVAL);
  }

  private sendSyncCheck(): void {
    this.send({
      type: 'SYNC_CHECK',
      // BTC keep-alive names its chain (gero-sync docs/bitcoin-wire.md v1)
      ...(this.chain === 'BITCOIN' && { chain: this.chain }),
      address: this.stakeAddress,
      lastSyncedBlock: this.lastSyncedBlock,
    });
  }

  /** Asks for news now instead of at the next check. Not while a catch-up has the checks paused. */
  checkNow(): void {
    if (this.syncCheckTimer) this.sendSyncCheck();
  }

  pauseSyncCheck(): void {
    this.stopSyncCheck();
  }

  resumeSyncCheck(): void {
    this.startSyncCheck();
  }

  private stopSyncCheck(): void {
    if (this.syncCheckTimer) {
      clearInterval(this.syncCheckTimer);
      this.syncCheckTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const delay = this.RECONNECT_DELAYS[
      Math.min(this.reconnectAttempt, this.RECONNECT_DELAYS.length - 1)
    ];
    this.reconnectAttempt++;
    debugLog(`WebSocket reconnecting in ${delay}ms (attempt ${this.reconnectAttempt})`);
    this.reconnectTimer = setTimeout(() => this.openConnection(), delay);
  }

  /** The Cardano SUBSCRIBE's `programmableAddresses`, omitted entirely when there are none. */
  private programmableAddressesField(): { programmableAddresses?: string[] } {
    return this.chain === 'CARDANO' && this.programmableAddresses?.length
      ? { programmableAddresses: this.programmableAddresses }
      : {};
  }

  /**
   * Re-send SUBSCRIBE with a new lastSyncedBlock.
   * Used for force resync (lastSyncedBlock=0) to trigger full catch-up via gero-sync.
   */
  resubscribe(lastSyncedBlock: number, expandedCredentials?: string[], programmableAddresses?: string[]): void {
    // A new SUBSCRIBE replaces a back-fill's: its replay will not come.
    this.endBackfill();
    if (expandedCredentials) {
      this.credentials = expandedCredentials;
    }
    // Replaces the set, like the credentials above: gero-sync replaces it too.
    if (programmableAddresses) {
      this.programmableAddresses = cardanoAddressList(this.chain, programmableAddresses);
    }
    // Live-read the Midnight cursor for resubscribe too — same reason as the
    // initial connect path: store may have advanced since the last SUBSCRIBE.
    // Only consumed by the non-BTC send below; the BITCOIN branch returns first.
    // Same null-means-replay rule as openConnection: never live-read over a
    // caller-supplied null, or a forced resync silently resumes instead.
    let liveMidnightCursor: number | null = this.midnightLastTxId;
    if (this.chain === 'MIDNIGHT' && this.midnightLastTxId != null) {
      const live = (midnightStore as { lastMidnightTxId?: number | null }).lastMidnightTxId;
      if (typeof live === 'number' && live >= 0) liveMidnightCursor = live;
    }
    this.lastSyncedBlock = lastSyncedBlock;
    // A new SUBSCRIBE means a new first answer to wait for (see onopen). Only
    // when one will go out: send() is a no-op on a socket that is not open.
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.armSyncPending();
    }

    if (this.chain === 'BITCOIN') {
      // BTC re-subscribe must mirror the BITCOIN branch of the initial SUBSCRIBE
      // (address set, no credentials) — the Cardano payload below
      // would be rejected. Used by FORCE_RESYNC and (future) gap-limit growth.
      debugLog(`🔄 Resubscribing BTC lastSyncedBlock=${lastSyncedBlock} addresses=${this.addresses?.length || 0}`);
      this.send({
        type: 'SUBSCRIBE',
        chain: this.chain,
        network: this.network,
        address: this.stakeAddress, // anchor = segwit external idx 0
        addresses: this.bitcoinSubscribeAddresses(),
        lastSyncedBlock,
        platform: 'extension',
        ...(this.silentPayments && { silent_payments: this.silentPayments }),
      });
      return;
    }
    if (this.chain === 'SOLANA') {
      // Mirrors the SOLANA branch of the initial SUBSCRIBE. Used by FORCE_RESYNC (cursor 0).
      debugLog(`🔄 Resubscribing SOLANA lastSyncedBlock=${lastSyncedBlock}`);
      this.send({
        type: 'SUBSCRIBE',
        chain: this.chain,
        network: this.network,
        address: this.stakeAddress,
        lastSyncedBlock,
        platform: 'extension',
      });
      return;
    }

    debugLog(`🔄 Resubscribing with lastSyncedBlock=${lastSyncedBlock} credentials=${this.credentials?.length || 0}`);
    this.send({
      type: 'SUBSCRIBE',
      chain: this.chain,
      network: this.network,
      address: this.stakeAddress,
      lastSyncedBlock,
      credentials: this.credentials,
      ...this.programmableAddressesField(),
      platform: 'extension',
      // Mirror the connect-path payload so a force-resync doesn't accidentally
      // strip Midnight-only resume cursors and re-trigger full replay.
      midnightLastTxId: liveMidnightCursor,
      midnightChainGeneration: midnightStore.chainIdentity?.network === this.network
        ? midnightStore.chainIdentity.generation : null,
    });
  }

  /**
   * Whether these credentials and programmable addresses differ from the set the socket
   * subscribed with. A grown credential range past the programmable-address cap, with no
   * credential filter (CIP-113 networks), changes nothing gero-sync is asked for.
   */
  subscriptionDiffers(credentials: string[], programmableAddresses: string[]): boolean {
    const same = (sent: readonly string[] | null, next: readonly string[]) =>
      (sent ?? []).length === next.length && next.every((entry, i) => sent?.[i] === entry);
    return !same(this.credentials, credentials)
      || !same(this.programmableAddresses, cardanoAddressList(this.chain, programmableAddresses) ?? []);
  }

  /**
   * Ask gero-sync for the wallet's whole history again (a SUBSCRIBE from block 0 with the
   * current set), for the addresses a grown credential range added: gero-sync sends an
   * address's earlier transactions only in such a replay. Nothing is replaced and nothing
   * waits for it, unlike a rebuild. The replay is held and applied once, on its answer, marked
   * `historyBackfill` (SyncService.setSync then clears what the wallet owes).
   *
   * The cursor stays at the tip meanwhile. The keep-alive SYNC_CHECK asks from there (from 0,
   * gero-sync would read the whole history again for each one), and a socket that closes
   * mid-replay leaves the stored cursor where it was: applying catch-up batches as they came
   * stored each one's block, deep in history, as the cursor.
   *
   * Realtime blocks are held with the replay. One whose answer has not come in `timeoutMs`
   * (a failed read on gero-sync sends none) is dropped, and the gap is asked for again from the
   * cursor, so nothing held is lost. False when one cannot start now.
   */
  backfillHistory(timeoutMs = this.SYNC_PENDING_MAX_MS): boolean {
    if (this.chain !== 'CARDANO' || !this.isConnected() || this.rebuild || this.syncResolve || this.catchingUp) {
      return false;
    }
    const cursor = this.lastSyncedBlock;
    this.resubscribe(0);
    this.lastSyncedBlock = cursor;
    this.catchingUp = true;
    this.pendingTxBatches = [];
    this.backfilling = true;
    this.backfillTimer = setTimeout(() => {
      this.backfillTimer = null;
      debugLog('⏰ History back-fill unanswered; asking for the gap only');
      if (this.backfilling) this.resubscribe(this.lastSyncedBlock);
    }, timeoutMs);
    return true;
  }

  /** The back-fill is over; what it held is the caller's (see {@link backfillHistory}). */
  private stopBackfill(): void {
    this.backfilling = false;
    if (this.backfillTimer) {
      clearTimeout(this.backfillTimer);
      this.backfillTimer = null;
    }
  }

  /** Drops a running back-fill and what it held (see {@link backfillHistory}). */
  private endBackfill(): void {
    if (!this.backfilling) return;
    this.stopBackfill();
    this.catchingUp = false;
    this.pendingTxBatches = [];
  }

  /** A manual rebuild cannot use waitForSync's partial-batch timeout fallback. */
  rebuildCardanoHistory(timeoutMs = 300000): Promise<void> {
    if (this.chain !== 'CARDANO' || !this.isConnected() || this.syncResolve || this.rebuild) {
      return Promise.reject(new Error('History subscription unavailable'));
    }
    // A rebuild replays everything a back-fill would: it takes the back-fill's place.
    this.endBackfill();
    const previousBlock = this.lastSyncedBlock;
    this.catchingUp = true;
    this.pendingTxBatches = [];
    this.resubscribe(0);
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.abortRebuild('History request timed out'), timeoutMs);
      this.rebuild = { resolve, reject, previousBlock, timer };
    });
  }

  private takeRebuild() {
    const request = this.rebuild;
    if (!request) return null;
    clearTimeout(request.timer);
    this.rebuild = null;
    this.catchingUp = false;
    this.pendingTxBatches = [];
    this.lastSyncedBlock = request.previousBlock;
    return request;
  }

  private abortRebuild(message: string): void {
    const request = this.takeRebuild();
    if (!request) return;
    LoadingState.setSyncPending(false, this.syncPendingToken);
    request.reject(new Error(message));
  }

  private applyRebuild(data: WsSyncMessage): void {
    const token = this.syncPendingToken;
    const current = () => this.isConnected() && token === this.syncPendingToken;
    const request = this.takeRebuild();
    if (!request) return;
    const apply = async () => {
      if (!this.handlers.onSync || !data.block?.hash) throw new Error('Invalid history response');
      await this.handlers.onSync(data, current);
      if (current()) this.lastSyncedBlock = Math.max(this.lastSyncedBlock, data.block.height);
    };
    const committed = apply();
    this.clearSyncPendingWhenApplied(committed.catch(() => {}), token);
    request.resolve(committed);
  }

  /**
   * Returns a promise that resolves when CATCH_UP_COMPLETE or SYNC_CHECK_OK arrives.
   * Safety timeout prevents infinite wait if connection drops silently.
   */
  waitForSync(timeoutMs = 300000): Promise<void> {
    debugLog(`⏳ Waiting for sync...`);
    this.endBackfill();
    this.catchingUp = true;
    this.pendingTxBatches = [];
    return new Promise<void>((resolve) => {
      this.syncResolve = resolve;
      setTimeout(() => {
        if (this.syncResolve === resolve) {
          debugLog('⏰ waitForSync timed out');
          // The catch-up never answered: counted as a stalled sync, by code only.
          void usageWorker.error('sync_stalled');
          // Flush any pending batches accumulated during catch-up
          if (this.pendingTxBatches.length > 0) {
            const allTransactions = this.pendingTxBatches.flatMap(batch =>
              Array.isArray(batch['transactions']) ? batch['transactions'] : []
            );
            const lastBatch = this.pendingTxBatches[this.pendingTxBatches.length - 1];
            const combinedPayload: WsSyncMessage = {
              ...lastBatch,
              transactions: allTransactions,
              block: lastBatch.block,
            };
            debugLog(`📤 Timeout flush: processing ${allTransactions.length} transactions`);
            this.clearSyncPendingWhenApplied(this.applyWalletFrame(this.handlers.onSync, combinedPayload), this.syncPendingToken);
            this.pendingTxBatches = [];
          } else {
            LoadingState.setSyncPending(false, this.syncPendingToken);
          }
          this.catchingUp = false;
          this.syncResolve = null;
          resolve();
        }
      }, timeoutMs);
    });
  }

  close(): void {
    this.silentPayments = null;
    this.bitcoinExtraAddresses = [];
    this.abortRebuild('Wallet disconnected');
    this.intentionallyClosed = true;
    this.stopSyncCheck();
    this.clearSyncPendingTimer();
    LoadingState.setSyncPending(false);
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.handlers = {};
    this.stakeAddress = null;
    this.credentials = null;
    this.programmableAddresses = null;
    this.chain = null;
    this.network = null;
    this.stopBackfill();
    this.catchingUp = false;
    this.pendingTxBatches = [];
    // Flush the block-hash dedup cache on teardown. Without this, block hashes
    // from the previous wallet/session linger and cause a re-delivered SYNC
    // replay to be dropped as "duplicate" — e.g. switch away from a Midnight
    // wallet and back: the store is wiped and gero-sync replays the history,
    // but the stale cache skips every block, leaving the balance/tx-list/graph
    // empty. close() is only called on a full teardown (wallet switch / logout
    // / connect), NOT on transient auto-reconnect (scheduleReconnect →
    // openConnection), so in-session duplicate-tip dedup is unaffected.
    this.tipCache.flush();
  }

  updateLastSyncedBlock(block: number): void {
    this.lastSyncedBlock = block;
  }

  getLastSyncedBlock(): number {
    return this.lastSyncedBlock;
  }

  /**
   * Replace the Bitcoin watched address set sent by every later SUBSCRIBE (a grown gap
   * limit). Takes effect on the next {@link resubscribe} or reconnect.
   */
  setBitcoinAddresses(addresses: string[]): void {
    if (this.chain === 'BITCOIN') this.addresses = [...addresses];
  }

  /** Replace the found silent payment addresses watched beside the derived set (next SUBSCRIBE). */
  setBitcoinExtraAddresses(addresses: string[]): void {
    if (this.chain === 'BITCOIN') this.bitcoinExtraAddresses = [...addresses];
  }

  /** Replace the silent payment scan request (next SUBSCRIBE); null stops asking for a scan. */
  setSilentPayments(request: SilentPaymentSubscription | null): void {
    if (this.chain === 'BITCOIN') this.silentPayments = request;
  }

  /** The derived set plus the found silent payment addresses, without repeats. */
  private bitcoinSubscribeAddresses(): string[] | null {
    if (!this.bitcoinExtraAddresses.length) return this.addresses;
    return [...new Set([...(this.addresses ?? []), ...this.bitcoinExtraAddresses])];
  }

  /** Moves the cursor back to `block` (a ROLLBACK's height), never forward. */
  lowerLastSyncedBlock(block: number): void {
    if (block < this.lastSyncedBlock) this.lastSyncedBlock = block;
  }

  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }
}

const webSocketService = new WebSocketService();
export default webSocketService;
