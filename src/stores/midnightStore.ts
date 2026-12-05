import { MIDNIGHT_PROVING_CONSENT_VERSION, type MidnightProvingConsent, type MidnightRemoteProver } from '@/chains/midnight/midnightProvingConsent';
import type { MidnightSyncIdentity } from '@/chains/midnight/midnightSyncGeneration';
import { hydrateSiteActivity, reduceSiteActivity } from '@/chains/midnight/midnightSiteActivity';
import type { MidnightSiteActivity, SiteActivityEvent } from '@/chains/midnight/midnightSiteActivity';
import { midnightLedgerKey, noteMidnightProtocolVersion, onMidnightLedgerObserved } from '@/chains/midnight/midnightLedger';
/**
 * Midnight Wallet Store
 *
 * Vue Observable state for Midnight chain. Mirrors the broadcast/hydrate pattern
 * used by `walletStore.ts` and other per-chain stores:
 *
 * - **Background context** is the source of truth. It receives updates from
 *   gero-sync's `/ws/sync` (live tip + tx events for the active wallet's
 *   addresses) and from Nexus REST (DUST status, contract state, etc.) via
 *   `walletBg`/the network layer, then broadcasts via
 *   `backgroundStoreMessaging.broadcastUpdate(STORE_NAME, ...)`.
 * - **Browser contexts** (popup, options, sidepanel) subscribe via
 *   `storeMessaging.subscribe(STORE_NAME, ...)` and reflect the broadcast in
 *   their own `reactive` copy. They also hydrate from `chrome.storage`
 *   on init for fast cold starts.
 * - **`broadcastFromBackground`** is the only mutation entry point — actions
 *   call it after updating the in-memory state. Never write to `chrome.storage`
 *   from outside this file.
 *
 * Persisted through `StorePersister` (`src/utils/storePersistence.ts`): a small
 * record under the `chrome.storage.local` key `midnightStore`, plus
 * `transactions` and `utxos` in the `gero-store-cache` IndexedDB, written only
 * when changed. BigInt values are serialized as strings and deserialized on read.
 *
 * Ported 2026-05-04 from the `new-midnight-backup` prototype branch:
 * - Decoupled from the prototype's mock-data import path
 * - Type definitions now come from `@/chains/midnight/midnightTypes` with
 *   corrected NIGHT/DUST decimals (6/15 vs prototype's 12/12)
 * - `initializeMockData` action removed; replaced by `setActive` +
 *   per-event actions (`applyTipUpdate`, `applyTransaction`, ...) driven by
 *   gero-sync WS messages and Nexus REST responses
 */

import { reactive } from 'vue';
import { getContextType } from '@/utils/storageSync';
import { StorePersister } from '@/utils/storePersistence';
import storeMessaging from '@/services/storeMessaging.service';
import backgroundStoreMessaging from '@/chrome/storeMessagingBg';
import { debugLog } from '@/utils/debug';
import { DEFAULT_LOCAL_PROOF_SERVER_URL, DEFAULT_LOCAL_PROOF_SERVER_URL_LEDGER9 } from '@/chains/midnight/midnightConfig';
import { isLoopbackProverUrl } from '@/chains/midnight/midnightProvingTarget';
import { isNativeNight } from '@/chains/midnight/midnightTokenBalances';
import { midnightTxRowKey, normalizeMidnightTxHash } from '@/chains/midnight/midnightTxHash';
import { hasDataToKeep, hasShieldedFigures } from '@/chains/midnight/midnightRefresh';
import type { MidnightRefreshReason, MidnightRefreshSnapshot, MidnightRefreshStatus } from '@/chains/midnight/midnightRefresh';
import { pendingRowsToKeep } from '@/chains/midnight/midnightPendingSends';
import type {
  MidnightBalances,
  MidnightAddresses,
  MidnightTransaction,
  MidnightUnshieldedUtxo,
  MidnightDustState,
  DustRegistrationStatus,
} from '@/chains/midnight/midnightTypes';

/**
 * Live tip metadata as observed by gero-sync (or Nexus tip query). Block
 * height drives the wallet's "syncing" indicator and tx-history sort order.
 */
export interface MidnightChainTip {
  hash: string | null;
  height: number;
  /**
   * Block time, epoch MILLISECONDS (0 = unknown). The sources differ:
   * `/api/blocks/latest` `time` is epoch seconds, while sync frames may carry
   * milliseconds, so the one writer (`applyBlockTip` in midnight-sync.service)
   * normalises through `blockTimeToMs` (midnightDataFreshness.ts).
   */
  timestamp: number;
  /**
   * Local clock (epoch ms) when the sync session last saw this as the chain tip;
   * absent after a restore and on a block taken from a (possibly replayed) transaction.
   */
  observedAt?: number;
}

/**
 * One in-progress ZK proof generation. Used by the wallet UI to show a
 * spinner + stage label during the (~10s) proof gen on shielded sends.
 */
export interface MidnightProvingOperation {
  operationId: string;
  stage: 'preparing' | 'proving' | 'finalizing';
  progress: number; // 0-100
  startTime: number; // Unix ms
}

/**
 * One completed (or failed) LOCAL proving attempt — history, not live
 * progress (that's {@link MidnightProvingOperation}). Only the local proof
 * server path is instrumented: remote/cloud proving happens entirely inside
 * the Nexus sidecar, which this wallet has no visibility into. Newest first,
 * capped at {@link PROVING_HISTORY_LIMIT} entries. See
 * `midnightShieldedBuilder.ts`'s `LocalProvingError` for how a failed
 * attempt's duration is captured.
 */
export interface MidnightProvingLogEntry {
  timestamp: number; // Unix ms
  durationMs: number;
  success: boolean;
  /** Present only when {@code success} is false. Never the tx hex/witness. */
  error?: string;
  /**
   * Gero Prover only (midnightHelperProver.ts): whether the graphics processor
   * took part in the transaction's proofs. Absent for every other prover.
   */
  processor?: 'gpu' | 'cpu';
  /** Gero Prover only: a graphics-processor proof failed and was made again on the main processor. */
  cpuRetry?: boolean;
}

/**
 * Live progress of the DUST-ledger sync sub-step of a send, broadcast from
 * the background so the send dialog's stage timeline can show a real bar
 * instead of an indeterminate spinner. `null` when no send is in flight.
 *
 * Only the background-driven sub-steps live here (the DUST replay is the one
 * long, measurable phase). The dialog owns the high-level stage sequence
 * (authorize → build → sync → sign → submit) locally via its onStage
 * callback and attaches this percentage to whichever phase is active.
 */
/**
 * Live progress of the background private (shielded) sync, broadcast from
 * the ledger-8 loop so the dashboard can show a cold sync moving instead of
 * an indeterminate "Synchronizing…". Indexer event indices, not notes.
 * Transient like {@link MidnightSendProgress}; `null` when not syncing.
 */
export interface MidnightPrivateSyncProgress {
  /** Highest indexer event index the wallet has applied. */
  applied: number;
  /** Highest indexer event index known to be relevant to this wallet. */
  highest: number;
  /** Whether the SDK reports its indexer subscription as connected. */
  connected: boolean;
}

export interface MidnightSendProgress {
  /**
   * Which background phase this refers to: 'syncingDust', or 'proving' while
   * the wallet proves the signed tx itself (no percentage; `percent` is -1).
   */
  phase: 'syncingDust' | 'proving';
  /** 0-100 within the phase; -1 = indeterminate (highest not known yet). */
  percent: number;
  /** Optional human detail, e.g. "1,259,015 / 1,261,599 events". */
  detail?: string;
}

/**
 * Midnight wallet state. All fields are populated reactively as the wallet
 * receives gero-sync WS events and Nexus REST responses.
 */
export interface MidnightStore {
  /** Whether the user is currently logged into a Midnight wallet. */
  isActive: boolean;
  /** Last successful sync time, Unix ms. `null` until first event arrives. */
  lastSync: number | null;
  /** Current chain tip from gero-sync's live `blocks` subscription. */
  tip: MidnightChainTip;
  /** WS connection state to gero-sync — drives the dashboard's online indicator. */
  networkStatus: 'disconnected' | 'connecting' | 'connected' | 'error';

  /** Five-balance system — see `MidnightBalances` for unit conventions. */
  balances: MidnightBalances;

  /** Three-address system (shielded / unshielded / dust). */
  addresses: MidnightAddresses;

  /**
   * Transaction history, newest first. Populated by gero-sync's
   * `unshieldedTransactions` subscription (live + historical replay) and
   * the wallet's local note-tracking for shielded txs.
   */
  transactions: MidnightTransaction[];

  /** Unshielded UTxOs visible to this wallet, used by the DUST registration UI. */
  utxos: MidnightUnshieldedUtxo[];

  /** Composite DUST tank state, computed from balances + Nexus dust-status response. */
  dustState: MidnightDustState | null;

  /**
   * Live ZK proving operations keyed by operation id. Empty when no shielded
   * transactions are in flight. The wallet's send sheet renders one progress
   * indicator per entry while the SDK runs `finalizeRecipe`.
   */
  provingOperations: Map<string, MidnightProvingOperation>;

  /**
   * Recent WALLET-SIDE proving attempts (success and failure), newest
   * first, capped at {@link PROVING_HISTORY_LIMIT} — covers both local
   * docker proving and Arkhia zkPaaS proving (Gero Cloud proving happens
   * inside the Nexus sidecar, invisible to the wallet). See
   * {@link MidnightProvingLogEntry}. Empty for wallets that have never used
   * wallet-side proving, or on a fresh install.
   */
  provingHistory: MidnightProvingLogEntry[];

  /**
   * Highest indexer transactionId we've successfully applied to the UTxO set.
   * Persisted across reloads; on WS reconnect the wallet sends this value as
   * the `midnightLastTxId` resume cursor so gero-sync's subscription resumes
   * at {@code transactionId: lastMidnightTxId + 1} instead of replaying full
   * history. Null = never applied a tx (fresh install / cleared state).
   */
  lastMidnightTxId: number | null;
  chainIdentity: MidnightSyncIdentity | null;
  /**
   * The protocol version each Midnight chain last reported to the background
   * (network key → version), mirrored so the extension pages show the same
   * ledger the background builds for (`midnightLedgerOrNewest`). Display only:
   * the background reads the chain itself before it builds anything.
   */
  chainLedgers: Record<string, number>;
  privateSyncStatus: 'idle' | 'syncing' | 'synced' | 'error';
  /** See {@link MidnightPrivateSyncProgress}; only meaningful while `privateSyncStatus` is `syncing`. */
  privateSyncProgress: MidnightPrivateSyncProgress | null;
  /**
   * What a connected site's transaction is doing inside the wallet
   * (Prove → Fund → Submit), rendered by mini-Gero's site-activity card.
   * See `midnightSiteActivity.ts`; null when no site has been active.
   */
  siteActivity: MidnightSiteActivity | null;

  /**
   * Record of the user's consent to send shielded-tx witness data through
   * Gero Cloud's proving service. Required before the first shielded send
   * and persisted so subsequent sends don't re-prompt — until the
   * {@code version} is bumped by a future plan change (e.g. proof-server
   * routing options diverge, or wording materially changes), at which
   * point the consent must be re-acquired.
   *
   * {@code null} → never accepted. The send dialog routes shielded sends
   * through the consent dialog first; cancelling the consent aborts the
   * send. Accepting writes {@code {version, acceptedAt}} here.
   */
  shieldedProvingConsent: MidnightProvingConsent | null;

  /**
   * Where ZK proofs are generated. {@code remote} (default, "Gero Cloud")
   * proves a public send's DUST fee on this device (midnightDeviceProver.ts)
   * and a shielded send through Gero Cloud, which requires
   * {@code shieldedProvingConsent} before the first shielded send (unless the
   * {@code isMidnightShieldedDeviceProvingEnabled} flag proves it here too;
   * see {@code walletProverFor}). {@code local} proves against a
   * self-hosted docker proof server at {@code localUrl} so witness data
   * never leaves the machine. {@code zkpaas} proves against the Midnight
   * ecosystem's hosted Arkhia zkPaaS (BCW-run, TEE-backed) using the
   * wallet-side proving path — witness data goes to Arkhia, NOT Gero, so
   * it is consent-gated like {@code remote} (see midnightZkpaas.ts).
   * Device-level, like {@code shieldedProvingConsent} above - NOT wiped on
   * wallet switch (see {@code setActive}).
   */
  proofServer: {
    mode: 'remote' | 'local' | 'zkpaas';
    /** Local proof server for a chain on ledger 8. */
    localUrl: string;
    /**
     * Local proof server for a chain on ledger 9 (mainnet, preprod, Preview). One URL per
     * circuit family, chosen by the active wallet's network — replaces the
     * old device-global `localProfile` toggle, which had to be flipped by
     * hand on every network switch and, left on the wrong setting, made a
     * running server look like a missing one.
     */
    localUrlLedger9: string;
    /** Arkhia endpoint override; '' = derive per network (midnightConfig). */
    zkpaasUrl: string;
    /** Arkhia project API key ('' until the user pastes one). */
    zkpaasApiKey: string;
    /** Optional Arkhia API secret for hardened (2-layer) projects. */
    zkpaasApiSecret: string;
    /**
     * What {@code local} proves with: a Docker proof server at the URLs above
     * ({@code docker}, and what an absent value means), Gero Prover, the
     * desktop helper ({@code helper}, midnightHelperProver.ts), or the prover
     * inside the browser for every proof ({@code browser}). Read through
     * {@code walletProverFor}, which honours {@code helper} only while the
     * {@code isGeroProverEnabled} flag is on and {@code browser} only while
     * {@code isMidnightThreadedProvingEnabled} is.
     */
    localEngine?: 'docker' | 'helper' | 'browser';
  };

  /**
   * Identity of the wallet whose balances/utxos/tx-history/cursor are
   * currently loaded — the active unshielded address (`mn_addr_<network>1…`),
   * unique per (wallet, network). Persisted so a cold start can detect that
   * the rehydrated state belongs to a DIFFERENT wallet/network than the one
   * now logging in.
   *
   * Without this, switching from wallet A (or preview) to wallet B (or
   * preprod) leaves A's persisted NIGHT balance on screen until the first
   * sync event arrives — and a tx with no matching owner never clears it,
   * so a stale balance can linger indefinitely (this is the class of bug
   * that made a switched wallet look funded when it wasn't). `setActive`
   * resets the per-wallet state whenever this key changes. Null = never set.
   */
  activeWalletKey: string | null;

  /**
   * Transient live progress of an in-flight send's background sub-step.
   * Deliberately NOT hydrated from chrome.storage on cold start (see the
   * hydrate block) so a reload can never resurrect a stale mid-send bar.
   * `null` whenever no send is running.
   */
  sendProgress: MidnightSendProgress | null;

  /**
   * Whether shielded (Zswap) sync is available for the active wallet — i.e.
   * the wallet record carries a valid `mn_shield-esk_` viewing key. This is
   * the ONLY thing browser-context UI is allowed to know about the viewing
   * key: the raw key itself is a forever-decrypt secret (see
   * `MidnightAddresses.zswapViewingKey` blast-radius note) and is
   * deliberately kept OUT of this store, because the store broadcasts to
   * `chrome.storage.local` which would persist it in plaintext. The
   * background reads the raw key straight from the wallet record and hands it
   * to the sync service; the UI only ever needs this boolean.
   */
  shieldedSyncAvailable: boolean;

  /**
   * "Refreshing" (midnightRefresh.ts): what the wallet showed before a chain
   * reset or a forced resync, shown again by browser views (greyed) instead of
   * the rebuild's partial state until the background ends the refresh. Null
   * when no rebuild is running, or when there was nothing to keep. Held in
   * IndexedDB with the history it carries.
   */
  refreshSnapshot: MidnightRefreshSnapshot | null;
  /** The small part of a refresh in progress: when, why, stalled, progress. Null when none. */
  refreshing: MidnightRefreshStatus | null;
}

/**
 * Current consent version. Bump only when the agreement materially
 * changes (e.g. proof-server-routing options land and require disclosure,
 * or the wording around what Gero servers see / log changes). A bump
 * invalidates every existing accepted record and re-prompts on next send.
 */
export const SHIELDED_PROVING_CONSENT_VERSION = MIDNIGHT_PROVING_CONSENT_VERSION;

const STORE_NAME = 'midnightStore';
const context = getContextType();

const EMPTY_BALANCES: MidnightBalances = {
  shieldedTokens: {},
  nightShielded: 0n,
  nightUnshielded: 0n,
  nightRegistered: 0n,
  dust: 0n,
  dustGenerating: 0n,
};

const EMPTY_ADDRESSES: MidnightAddresses = {
  dust: '',
  shielded: '',
  unshielded: '',
};

/**
 * The network a Midnight unshielded address belongs to, as its bech32m HRP.
 *
 * `mn_addr1…` is mainnet and `mn_addr_<network>1…` is everything else (see the
 * prefix built in background.ts), and the bech32 data part cannot contain `1`,
 * so the separator is unambiguous. Returns null for anything unparseable, which
 * callers must treat as "not the same network".
 */
function midnightNetworkOf(address: string | null): string | null {
  if (!address) return null;
  const separator = address.lastIndexOf('1');
  return separator > 0 ? address.slice(0, separator) : null;
}

const EMPTY_TIP: MidnightChainTip = {
  hash: null,
  height: 0,
  timestamp: 0,
};

/**
 * Default proof-server preference. The URL is seeded from `midnightConfig`
 * rather than a second hardcoded literal here - all three Midnight networks
 * currently define the same default (`http://localhost:6300`), so Preview is
 * picked arbitrarily as the lookup key; the value does not vary by network.
 * The zkPaaS fields default empty: the endpoint derives per network at use
 * time (midnightZkpaas.ts) and the API key only exists once the user
 * pastes one from their Arkhia dashboard.
 */
const DEFAULT_PROOF_SERVER: MidnightStore['proofServer'] = {
  mode: 'remote',
  localUrl: DEFAULT_LOCAL_PROOF_SERVER_URL,
  localUrlLedger9: DEFAULT_LOCAL_PROOF_SERVER_URL_LEDGER9,
  zkpaasUrl: '',
  zkpaasApiKey: '',
  zkpaasApiSecret: '',
};

/** Ring-buffer cap for {@link MidnightStore.provingHistory}. */
export const PROVING_HISTORY_LIMIT = 10;

export const midnightStore = reactive<MidnightStore>({
  isActive: false,
  lastSync: null,
  tip: { ...EMPTY_TIP },
  networkStatus: 'disconnected',
  balances: { ...EMPTY_BALANCES },
  addresses: { ...EMPTY_ADDRESSES },
  transactions: [],
  utxos: [],
  dustState: null,
  provingOperations: new Map(),
  provingHistory: [],
  lastMidnightTxId: null,
  chainIdentity: null,
  chainLedgers: {},
  privateSyncStatus: 'idle',
  privateSyncProgress: null,
  siteActivity: null,
  shieldedProvingConsent: null,
  activeWalletKey: null,
  sendProgress: null,
  shieldedSyncAvailable: false,
  proofServer: { ...DEFAULT_PROOF_SERVER },
  refreshSnapshot: null,
  refreshing: null,
});

// ---------------------------------------------------------------- serializer

/**
 * JSON.stringify replacer — converts BigInt → string and Map/Set → array forms.
 * Matches the project's standard pattern (see other stores' broadcastFromBackground).
 */
function serializeValue(_key: string, value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Map) return Array.from(value.entries());
  if (value instanceof Set) return Array.from(value);
  return value;
}

// `transactions` (each row carries its indexer payload) and `utxos` go to IndexedDB.
// The rest stays in the small chrome.storage record, which every tip, sync tick and
// progress sample rewrites. Rewriting the whole store there on each of those pushed
// the transaction history through Chrome's browser UI thread (see storeCache.ts).
//
// Content scripts can read and rewrite that record (privateStore.ts). The Arkhia
// credentials never go there, and the proof-server choice and the proving consent,
// which decide where a shielded transaction is sent to be proven, are read from the
// extension's private copy. The keys beside the addresses stay out of it as well.
const persister = new StorePersister(midnightStore as unknown as Record<string, unknown>, {
  storeName: STORE_NAME,
  bulkFields: ['transactions', 'utxos', 'refreshSnapshot'],
  replacer: serializeValue,
  // Per-wallet chain state is keyed by the active unshielded address.
  scope: (state) => (typeof state['activeWalletKey'] === 'string' ? state['activeWalletKey'] : null),
  redact: (field, value) => {
    if (field === 'proofServer') return withoutProofServerCredentials(value);
    if (field === 'addresses') return withoutAddressKeys(value);
    return value;
  },
  // After a restart, the previous worker's values until this one has its own (see bootStandIn).
  standIn: (field, value) => bootStandIn(field, value),
  trustedFields: ['proofServer', 'shieldedProvingConsent'],
});

function withoutProofServerCredentials(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- taken out, not used
  const { zkpaasApiKey: _key, zkpaasApiSecret: _secret, ...rest } = value as Record<string, unknown>;
  return rest;
}

/**
 * `addresses` as chrome.storage.local may hold it: the addresses, without the two public
 * keys derived beside them. `cardanoXpub` is the Cardano account key, which derives
 * every address of that account (storageRedaction.ts); `publicKeyHex` is the unshielded
 * signing key. Nothing reads either from this store: the worker takes them from the
 * wallet record (walletBg.getMidnightWalletKeys). The same object when it has neither.
 */
function withoutAddressKeys(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  if (!('cardanoXpub' in value) && !('publicKeyHex' in value)) return value;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- taken out, not used
  const { cardanoXpub: _xpub, publicKeyHex: _key, ...rest } = value as Record<string, unknown>;
  return rest;
}

/**
 * A confirmed self-transfer arrives from gero-sync with amount 0: every output
 * of the color came back to us, and the chain cannot say which was the payment
 * and which the change (see `MidnightTransactionType`). The optimistic pending
 * row it replaces was built from what the user typed, so it is the one record
 * that knows — keep that amount rather than confirm the row as "0.00".
 *
 * The carry has to survive its own replacement, too: gero-sync replays history
 * on reconnects and full re-syncs, delivering the same confirmed row again.
 * A confirmed `self` row with a non-zero amount can only have come from an
 * earlier carry, so it is kept just like the pending row was.
 */
function withPendingAmount(previous: MidnightTransaction, incoming: MidnightTransaction): MidnightTransaction {
  if (incoming.type !== 'self' || incoming.amount !== 0n || previous.amount <= 0n) return incoming;
  const carry = previous.status === 'pending' || previous.type === 'self';
  return carry ? { ...incoming, amount: previous.amount } : incoming;
}

/**
 * Dedup key for a transaction row: hash + token. A single indexer tx that
 * moves more than one color now produces multiple `MidnightTransaction`
 * rows sharing one hash (one per color) — keying on hash alone would make
 * the second `applyTransaction` call overwrite the first instead of adding
 * a second row. Keying on hash+token keeps the original single-row dedup
 * behavior for NIGHT/DUST-only txs (including the optimistic pending-send
 * insert in background.ts, which is hardcoded to 'NIGHT') while letting
 * distinct colors of the same tx coexist.
 */
function txRowKey(tx: MidnightTransaction): string {
  return midnightTxRowKey(tx);
}

// ---------------------------------------------------------------- hydration

// Persisted shapes mirror the store's interfaces with BigInts serialized as
// strings — the casts below give typed field access while toBig() does the
// actual runtime coercion (same convention as hydrateProvingHistory).
function hydrateBalances(stored: unknown): MidnightBalances {
  if (!stored || typeof stored !== 'object') return { ...EMPTY_BALANCES };
  const s = stored as MidnightBalances;
  return {
    shieldedTokens: Object.fromEntries(Object.entries(s.shieldedTokens ?? {})
      .filter(([color]) => /^[0-9a-fA-F]{64}$/.test(color) && !/^0+$/.test(color))
      .map(([color, amount]) => [color.toLowerCase(), toBig(amount)])),
    nightShielded: toBig(s.nightShielded),
    nightUnshielded: toBig(s.nightUnshielded),
    nightRegistered: toBig(s.nightRegistered),
    dust: toBig(s.dust),
    dustGenerating: toBig(s.dustGenerating),
  };
}

function hydrateUtxos(stored: unknown): MidnightUnshieldedUtxo[] {
  if (!Array.isArray(stored)) return [];
  return stored.map((raw): MidnightUnshieldedUtxo => {
    const u = (raw ?? {}) as MidnightUnshieldedUtxo;
    return {
      owner: u.owner ?? '',
      tokenType: u.tokenType ?? '',
      value: toBig(u.value),
      intentHash: u.intentHash ?? '',
      outputIndex: u.outputIndex ?? 0,
      ctime: u.ctime,
      initialNonce: u.initialNonce ?? '',
      registeredForDustGeneration: !!u.registeredForDustGeneration,
    };
  });
}

function hydrateTransactions(stored: unknown): MidnightTransaction[] {
  if (!Array.isArray(stored)) return [];
  return stored.map((raw): MidnightTransaction => {
    const t = (raw ?? {}) as MidnightTransaction;
    return {
      hash: t.hash,
      type: t.type,
      token: t.token,
      amount: toBig(t.amount),
      counterparty: t.counterparty ?? '',
      timestamp: t.timestamp ?? 0,
      status: t.status,
      fee: toBig(t.fee),
      blockHeight: t.blockHeight,
      isShielded: !!t.isShielded,
      proofTimeMs: t.proofTimeMs,
      raw: t.raw,
      ...(hydrateBeforeReset(t.beforeReset)),
      ...(t.ledgerHash === true ? { ledgerHash: true } : {}),
    };
  });
}

/** A kept-through-reset mark (midnightPendingSends.ts); anything malformed is no mark. */
function hydrateBeforeReset(value: unknown): Pick<MidnightTransaction, 'beforeReset'> {
  const v = value as { at?: unknown; upgrade?: unknown; notFound?: unknown } | null | undefined;
  if (!v || typeof v !== 'object' || typeof v.at !== 'number') return {};
  return { beforeReset: { at: v.at, upgrade: v.upgrade === true, ...(v.notFound === true ? { notFound: true } : {}) } };
}

function hydrateDustState(stored: unknown): MidnightDustState | null {
  if (!stored || typeof stored !== 'object') return null;
  const s = stored as MidnightDustState;
  return {
    status: s.status,
    current: toBig(s.current),
    cap: toBig(s.cap),
    generationRate: toBig(s.generationRate),
    timeRemainingSeconds: s.timeRemainingSeconds ?? null,
    registrationStatus: s.registrationStatus as DustRegistrationStatus,
  };
}

function hydrateProvingOperations(stored: unknown): Map<string, MidnightProvingOperation> {
  if (!Array.isArray(stored)) return new Map();
  return new Map(stored as Array<[string, MidnightProvingOperation]>);
}

function hydrateProvingHistory(stored: unknown): MidnightProvingLogEntry[] {
  if (!Array.isArray(stored)) return [];
  return stored
    .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object')
    .map((e) => ({
      timestamp: typeof e['timestamp'] === 'number' ? e['timestamp'] : 0,
      durationMs: typeof e['durationMs'] === 'number' ? e['durationMs'] : 0,
      success: !!e['success'],
      error: typeof e['error'] === 'string' ? e['error'] : undefined,
      ...(e['processor'] === 'gpu' || e['processor'] === 'cpu' ? { processor: e['processor'] as 'gpu' | 'cpu' } : {}),
      ...(e['cpuRetry'] === true ? { cpuRetry: true } : {}),
    }))
    .slice(0, PROVING_HISTORY_LIMIT);
}

/** A persisted or broadcast refresh snapshot; anything malformed is no snapshot. */
export function hydrateRefreshSnapshot(stored: unknown): MidnightRefreshSnapshot | null {
  if (!stored || typeof stored !== 'object') return null;
  const s = stored as Partial<MidnightRefreshSnapshot>;
  if (!Array.isArray(s.transactions) || !s.balances || typeof s.balances !== 'object') return null;
  const tip = (s.tip ?? {}) as Partial<MidnightRefreshSnapshot['tip']>;
  return {
    balances: hydrateBalances(s.balances),
    transactions: hydrateTransactions(s.transactions),
    utxos: hydrateUtxos(s.utxos ?? []),
    dustState: hydrateDustState(s.dustState),
    tip: {
      hash: typeof tip.hash === 'string' ? tip.hash : null,
      height: typeof tip.height === 'number' ? tip.height : 0,
      timestamp: typeof tip.timestamp === 'number' ? tip.timestamp : 0,
      ...(typeof tip.observedAt === 'number' ? { observedAt: tip.observedAt } : {}),
    },
  };
}

/** A persisted or broadcast refresh status; anything malformed is none. */
export function hydrateRefreshStatus(stored: unknown): MidnightRefreshStatus | null {
  if (!stored || typeof stored !== 'object') return null;
  const s = stored as Partial<MidnightRefreshStatus>;
  if (typeof s.startedAt !== 'number') return null;
  return {
    startedAt: s.startedAt,
    reason: s.reason === 'upgrade' ? 'upgrade' : null,
    stalled: s.stalled === true,
    progress: typeof s.progress === 'number' && Number.isFinite(s.progress) ? Math.max(0, Math.min(99, Math.floor(s.progress))) : null,
  };
}

function toBig(value: unknown): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return BigInt(Math.trunc(value));
  if (typeof value === 'string' && value.length > 0) {
    try { return BigInt(value); } catch { return 0n; }
  }
  return 0n;
}

// ---------------------------------------------------------------- browser-context

/**
 * Fields a browser view shows from the refresh snapshot while a rebuild runs
 * (midnightRefresh.ts): never the rebuild's partial balances or history.
 */
const REFRESH_FROZEN_FIELDS: ReadonlySet<string> = new Set(['balances', 'transactions', 'utxos', 'dustState']);
/** Live values that arrived while the snapshot was on screen, swapped in when the refresh ends. */
let heldLive: Record<string, unknown> = {};

/** One broadcast field into the browser copy, re-hydrating the typed collections. */
function applyBroadcastField(key: string, val: unknown): void {
  const k = key as keyof MidnightStore;
  if (k === 'balances') {
    midnightStore.balances = hydrateBalances(val);
  } else if (k === 'utxos') {
    midnightStore.utxos = hydrateUtxos(val);
  } else if (k === 'transactions') {
    midnightStore.transactions = hydrateTransactions(val);
  } else if (k === 'dustState') {
    midnightStore.dustState = hydrateDustState(val);
  } else if (k === 'provingOperations') {
    midnightStore.provingOperations = hydrateProvingOperations(val);
  } else if (k === 'provingHistory') {
    midnightStore.provingHistory = hydrateProvingHistory(val);
  } else if (k === 'refreshSnapshot') {
    midnightStore.refreshSnapshot = hydrateRefreshSnapshot(val);
  } else if (k === 'refreshing') {
    midnightStore.refreshing = hydrateRefreshStatus(val);
  } else if (k === 'chainLedgers') {
    midnightStore.chainLedgers = hydrateChainLedgers(val);
    adoptChainLedgers(midnightStore.chainLedgers);
  } else if (k in midnightStore) {
    (midnightStore as unknown as Record<string, unknown>)[key] = val;
  }
}

/**
 * Apply one background broadcast to this browser context's copy. While a
 * refresh snapshot is set, balances, history and DUST state stay the
 * snapshot's (the rebuild's partial values are held aside); when the refresh
 * ends, the live values replace them in one step.
 */
export function receiveMidnightBroadcast(updates: Partial<MidnightStore>, delivered?: Set<string>): void {
  const raw = updates as Record<string, unknown>;
  const snapshotChanges = 'refreshSnapshot' in raw;
  const snapshot = snapshotChanges ? hydrateRefreshSnapshot(raw['refreshSnapshot']) : midnightStore.refreshSnapshot;
  if (snapshotChanges && !snapshot) {
    // The rebuild ended: what arrived meanwhile first, then this message's own (newer) values.
    for (const [key, value] of Object.entries(heldLive)) if (!(key in raw)) applyBroadcastField(key, value);
    heldLive = {};
  }
  for (const key of Object.keys(raw)) {
    delivered?.add(key);
    if (snapshot && REFRESH_FROZEN_FIELDS.has(key)) {
      heldLive[key] = raw[key];
      continue;
    }
    applyBroadcastField(key, raw[key]);
  }
  if (snapshotChanges && snapshot) {
    for (const key of REFRESH_FROZEN_FIELDS) {
      if (!(key in heldLive)) heldLive[key] = (midnightStore as unknown as Record<string, unknown>)[key];
    }
    midnightStore.balances = snapshot.balances;
    midnightStore.transactions = snapshot.transactions;
    midnightStore.utxos = snapshot.utxos;
    midnightStore.dustState = snapshot.dustState;
  }
}

/** Test hook: forget held live values. */
export function resetMidnightBroadcastForTests(): void {
  heldLive = {};
}

if (context === 'browser') {
  // Fields the port has delivered: fresher than anything the cold-start read returns.
  const deliveredFields = new Set<string>();

  storeMessaging.subscribe(STORE_NAME, (updates: Partial<MidnightStore>) => {
    // Direct per-key assignment (receiveMidnightBroadcast) is what triggers
    // reactivity reliably; the typed collections are re-hydrated there.
    receiveMidnightBroadcast(updates, deliveredFields);
  });

  // Hydrate from the persisted record on cold start: the chrome.storage record plus
  // the IndexedDB transactions/UTxOs written for the same wallet.
  void persister.read().then((record) => {
    // Persisted shape mirrors MidnightStore (BigInts/Maps serialized); every
    // field below is read defensively with a fallback, so a typed view is
    // safe and removes the `unknown`-property-access noise this block had.
    const stored = record as Partial<MidnightStore> | null;
    if (!stored) return;
    const next: Partial<MidnightStore> = {};

    next.isActive = !!stored.isActive;
    next.lastSync = stored.lastSync ?? null;
    next.networkStatus = stored.networkStatus ?? 'disconnected';
    next.tip = stored.tip ?? { ...EMPTY_TIP };
    // Defensively strip any zswapViewingKey from a STALE persisted copy: a
    // wallet that was active before this fix landed still has the plaintext
    // key in its chrome.storage `addresses`. Derive the boolean from it, then
    // drop it so the in-memory store never carries the key (even transiently),
    // and re-persist the scrubbed shape below via setActive on next login.
    if (stored.addresses && typeof stored.addresses === 'object') {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { zswapViewingKey: _staleVk, ...safeStored } = stored.addresses;
      next.addresses = safeStored;
      next.shieldedSyncAvailable = typeof stored.shieldedSyncAvailable === 'boolean'
        ? stored.shieldedSyncAvailable
        : hasMidnightShieldedAddress(safeStored.shielded) || isValidMidnightViewingKey(stored.addresses.zswapViewingKey);
    } else {
      next.addresses = { ...EMPTY_ADDRESSES };
      next.shieldedSyncAvailable = !!stored.shieldedSyncAvailable;
    }
    next.balances = hydrateBalances(stored.balances);
    next.utxos = hydrateUtxos(stored.utxos);
    next.transactions = hydrateTransactions(stored.transactions);
    next.dustState = hydrateDustState(stored.dustState);
    next.provingOperations = hydrateProvingOperations(stored.provingOperations);
    next.provingHistory = hydrateProvingHistory(stored.provingHistory);
    next.chainIdentity = stored.chainIdentity ?? null;
    next.chainLedgers = hydrateChainLedgers(stored.chainLedgers);
    if (!deliveredFields.has('chainLedgers')) adoptChainLedgers(next.chainLedgers);
    next.lastMidnightTxId = typeof stored.lastMidnightTxId === 'number'
      ? stored.lastMidnightTxId
      : null;
    next.shieldedProvingConsent = hydrateShieldedProvingConsent(stored.shieldedProvingConsent);
    next.activeWalletKey = typeof stored.activeWalletKey === 'string'
      ? stored.activeWalletKey
      : null;
    next.proofServer = hydrateProofServer(stored.proofServer);
    // The private-note scan can start and finish while no dashboard is open
    // (the side panel's dApp prompt starts it). Without these two the
    // dashboard's "Private tokens" section boots at `idle` and tells the user
    // to unlock a scan the background already completed.
    next.privateSyncStatus = hydratePrivateSyncStatus(stored.privateSyncStatus);
    next.privateSyncProgress = hydratePrivateSyncProgress(stored.privateSyncProgress);
    // A site's transaction may be mid-flight when the panel opens; the card
    // applies its own staleness window, so restoring the record is safe.
    next.siteActivity = hydrateSiteActivity(stored.siteActivity);
    next.refreshing = hydrateRefreshStatus(stored.refreshing);
    next.refreshSnapshot = hydrateRefreshSnapshot(stored.refreshSnapshot);

    // The history and UTxOs belong to the wallet that wrote this record, and the
    // port may already have switched to another one.
    if (deliveredFields.has('activeWalletKey') && midnightStore.activeWalletKey !== next.activeWalletKey) {
      delete next.transactions;
      delete next.utxos;
      delete next.refreshSnapshot;
      delete next.refreshing;
    }
    // A rebuild was running when this record was written: show what the wallet
    // showed before it, and hold the stored (partial) values for the swap.
    const snapshot = deliveredFields.has('refreshSnapshot') ? null : next.refreshSnapshot;
    if (snapshot) {
      for (const key of REFRESH_FROZEN_FIELDS) {
        if (key in next && !deliveredFields.has(key)) heldLive[key] = (next as Record<string, unknown>)[key];
      }
      next.balances = snapshot.balances;
      next.transactions = snapshot.transactions;
      next.utxos = snapshot.utxos;
      next.dustState = snapshot.dustState;
    }
    for (const [key, value] of Object.entries(next)) {
      if (!deliveredFields.has(key)) (midnightStore as unknown as Record<string, unknown>)[key] = value;
    }
  });
}

// ---------------------------------------------------------------- background-context

/**
 * Boot-race guards for the background hydrate below: a setter that runs
 * before the async storage read lands must win over the stored copy.
 */
/**
 * What the previous worker persisted for its wallet, read once at boot, before
 * this worker can write over any of it (see the background hydrate): the small
 * fields its first write replaces, and the bulk ones (history, UTxOs, a running
 * refresh's snapshot) that any later write of them replaces. A chain reset is
 * usually first seen right after a restart, by a worker whose memory is empty.
 * Released once this worker holds the wallet's data itself.
 */
let bootRecord: {
  activeWalletKey: string | null;
  balances: MidnightBalances;
  dustState: MidnightDustState | null;
  tip: MidnightRefreshSnapshot['tip'];
  refreshing: MidnightRefreshStatus | null;
  transactions: MidnightTransaction[];
  utxos: MidnightUnshieldedUtxo[];
  refreshSnapshot: MidnightRefreshSnapshot | null;
  /** Its pending rows are back in memory (restorePendingAfterRestart): never taken twice. */
  pendingTaken: boolean;
  /** The bulk fields above were read (IndexedDB answered in time). */
  bulkRead: boolean;
} | null = null;
/** Settles once the boot read above has landed. */
let bootRead: Promise<void> = Promise.resolve();
/** Dropped (or its wallet removed) before the boot read landed: not kept when it does. */
let bootDropped = false;
const bootForgotten = new Set<string>();

/**
 * The fields derived from the wallet's history that the views were last sent
 * the record's value for (see withBootStandIns). This worker's own values go out
 * once the record is released: nothing else re-sends a field whose value has not
 * changed since, such as balances that really are zero. (The tip and the DUST
 * state are left to their own frames, which keep arriving.)
 */
const bootShownToViews = new Set<'balances' | 'utxos'>();

/** Let go of the previous worker's record, also if its read is still to land. */
function dropBootRecord(): void {
  bootRecord = null;
  bootDropped = true;
  bootShownToViews.clear();
}

const bgDurableTouched = {
  proofServer: false,
  shieldedProvingConsent: false,
  provingHistory: false,
  chainIdentity: false,
};

// The background service worker's in-memory store starts at defaults on
// every SW start (MV3 workers restart constantly), and broadcastFromBackground
// persists the whole in-memory chrome.storage record (every field except the
// IndexedDB-held transactions/utxos) — so without a BG-side hydrate, the
// first write after a restart silently reset every durable preference in
// chrome.storage (the proof-server mode kept flipping back to Gero Cloud,
// and the proving consent re-prompted after every reload). Hydrate the
// durable, user-set fields here. Per-wallet chain state (balances / utxos /
// transactions) is deliberately left out: sync repopulates it and
// setActive owns its wipe-on-switch lifecycle.
//
// The persister holds every write back until this read has landed: an immediate
// write on the worker's first tick (setActive from walletManager.initializeWallet)
// would otherwise replace the record with these fields' defaults before they were
// restored, and a lost chainIdentity costs a full private-note rescan.
if (context === 'background') {
  // Every chain read the background makes reaches the pages' copy.
  onMidnightLedgerObserved((network, chain) => midnightActions.setChainProtocolVersion(network, chain.protocolVersion));
  bootRead = persister.hydrateWith((record) => {
    const stored = record as Partial<MidnightStore> | null;
    if (!stored) return;
    if (!bgDurableTouched.proofServer) {
      midnightStore.proofServer = hydrateProofServer(stored.proofServer);
    }
    if (!bgDurableTouched.shieldedProvingConsent) {
      midnightStore.shieldedProvingConsent = hydrateShieldedProvingConsent(stored.shieldedProvingConsent);
    }
    if (!bgDurableTouched.provingHistory) {
      midnightStore.provingHistory = hydrateProvingHistory(stored.provingHistory);
    }
    // The chain identity is what the generation queue compares the next sync
    // message against. Left at null after a worker restart, the first message
    // looks like a generation change and clearMidnightNetworkCheckpoints wipes
    // the private-note scan state — a full 1.5M-event rescan on Preprod after
    // every extension reload.
    if (!bgDurableTouched.chainIdentity) {
      midnightStore.chainIdentity = hydrateChainIdentity(stored.chainIdentity);
    }
    // What the previous worker left, kept aside (never into the store: sync owns
    // per-wallet state). The bulk fields follow from IndexedDB, in the same step,
    // so no write of this worker can land first (the persister holds writes until
    // it ends, or for 3 s at most).
    const bootKey = typeof stored.activeWalletKey === 'string' ? stored.activeWalletKey : null;
    if (bootDropped || (bootKey && bootForgotten.has(bootKey))) return;
    bootRecord = {
      activeWalletKey: bootKey,
      balances: hydrateBalances(stored.balances),
      dustState: hydrateDustState(stored.dustState),
      tip: { hash: stored.tip?.hash ?? null, height: stored.tip?.height ?? 0, timestamp: stored.tip?.timestamp ?? 0 },
      refreshing: hydrateRefreshStatus(stored.refreshing),
      transactions: [],
      utxos: [],
      refreshSnapshot: null,
      bulkRead: false,
      pendingTaken: false,
    };
  }, {
    migrate: true,
    bulk: (record) => {
      const stored = record as Partial<MidnightStore>;
      const boot = bootRecord;
      if (!boot || boot.activeWalletKey !== (typeof stored.activeWalletKey === 'string' ? stored.activeWalletKey : null)) return;
      boot.transactions = hydrateTransactions(stored.transactions);
      boot.utxos = hydrateUtxos(stored.utxos);
      boot.refreshSnapshot = hydrateRefreshSnapshot(stored.refreshSnapshot);
      boot.bulkRead = true;
    },
  }).catch(() => undefined);
}

/**
 * The previous worker's history rows this worker may still show and save in place
 * of its own. Once its pending rows are back in memory (restorePendingAfterRestart),
 * memory decides about those: a send dismissed since stays gone.
 */
function bootRowsToKeep(boot: NonNullable<typeof bootRecord>): MidnightTransaction[] {
  return boot.pendingTaken ? boot.transactions.filter((tx) => tx.status !== 'pending') : boot.transactions;
}

/**
 * While the previous worker's record is held for the active wallet and this
 * worker has none of that data of its own yet (a restart, before sync delivers
 * any), the value saved, and sent to the views, for an emptied per-wallet field
 * is the record's: the first write after a restart (setActive's) must not save
 * zero balances over the stored ones, nor a send recorded meanwhile the history.
 * History this worker holds is kept, and the record's rows it lacks are added.
 */
function bootStandIn(field: string, value: unknown): unknown {
  const boot = bootRecord;
  const key = midnightStore.activeWalletKey;
  if (!boot || !key || boot.activeWalletKey !== key) return value;
  // Settled history or a balance of its own is this worker's data (the same test
  // that releases the record): zero balances and no UTxOs are then real, as after
  // the wallet was emptied from another device while this worker was down.
  const ownData = hasDataToKeep(midnightStore.balances, midnightStore.transactions);
  switch (field) {
    case 'balances': return ownData ? value : boot.balances;
    case 'dustState': return midnightStore.dustState ?? boot.dustState;
    case 'tip': return midnightStore.tip.hash ? value : { ...midnightStore.tip, ...boot.tip };
    case 'utxos': return boot.bulkRead && !ownData && midnightStore.utxos.length === 0 ? boot.utxos : value;
    case 'transactions': {
      if (!boot.bulkRead || midnightStore.transactions.some((tx) => tx.status !== 'pending')) return value;
      const own = new Set(midnightStore.transactions.map(txRowKey));
      return [...midnightStore.transactions, ...bootRowsToKeep(boot).filter((tx) => !own.has(txRowKey(tx)))]
        .sort((a, b) => b.timestamp - a.timestamp);
    }
    default: return value;
  }
}

/** `updates` as they go out to the views, with the stand-ins above. */
function withBootStandIns(updates: Partial<MidnightStore>): Partial<MidnightStore> {
  if (!bootRecord) return updates;
  const out: Record<string, unknown> = { ...updates };
  for (const key of Object.keys(updates)) {
    const own = (updates as Record<string, unknown>)[key];
    out[key] = bootStandIn(key, own);
    if (key === 'balances' || key === 'utxos') {
      if (out[key] !== own) bootShownToViews.add(key);
      else bootShownToViews.delete(key);
    }
  }
  return out as Partial<MidnightStore>;
}

/**
 * Hydrate the consent record from chrome.storage. Reject anything that
 * doesn't match the expected shape so corrupt state can't accidentally
 * be read as "consented".
 */
function hydrateShieldedProvingConsent(
  stored: unknown,
): MidnightProvingConsent | null {
  if (!stored || typeof stored !== 'object') return null;
  const v = (stored as { version?: unknown }).version;
  const at = (stored as { acceptedAt?: unknown }).acceptedAt;
  const provider = (stored as { provider?: unknown }).provider;
  if (!Number.isSafeInteger(v) || typeof at !== 'number' || !Number.isFinite(at) || at <= 0
    || (provider !== 'cloud' && provider !== 'zkpaas')) return null;
  return { version: v as number, acceptedAt: at, provider };
}

/**
 * A local proof-server slot must also point at this machine (PRIV-01). Older
 * releases accepted any host, but a non-loopback "local" URL is refused at use
 * and rejected on save, so a stored one would leave Settings unable to save
 * anything (each save re-sends both slots). It is replaced by that ledger's
 * localhost default instead.
 */
function isValidLocalProofServerUrl(value: unknown): value is string {
  return isValidProofServerUrl(value) && isLoopbackProverUrl(value);
}

/**
 * `localUrl` must be a well-formed http(s) URL - guards against a corrupted
 * or tampered stored value silently routing proving to an unexpected origin.
 */
function isValidProofServerUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Hydrate the proof-server preference from chrome.storage. Each field is
 * validated independently and falls back to its own default (remote,
 * localhost:6300) rather than discarding the whole record, so a corrupted
 * `mode` does not throw away an otherwise-valid custom `localUrl`.
 */
/** Persisted chain identity; only the exact `{network, generation, genesisHash}` shape survives. */
export function hydrateChainIdentity(stored: unknown): MidnightSyncIdentity | null {
  if (!stored || typeof stored !== 'object') return null;
  const { network, generation, genesisHash } = stored as Record<string, unknown>;
  if (typeof network !== 'string' || !/^midnight-(mainnet|preprod|preview)$/.test(network)) return null;
  if (!Number.isSafeInteger(generation) || (generation as number) < 1) return null;
  if (typeof genesisHash !== 'string' || !/^0x[0-9a-f]{64}$/.test(genesisHash)) return null;
  return { network, generation: generation as number, genesisHash };
}

/** Persisted or broadcast chain protocol versions; malformed entries are dropped. */
export function hydrateChainLedgers(stored: unknown): Record<string, number> {
  if (!stored || typeof stored !== 'object') return {};
  const out: Record<string, number> = {};
  for (const [network, version] of Object.entries(stored as Record<string, unknown>)) {
    if (/^[a-z0-9-]{1,32}$/.test(network) && typeof version === 'number' && Number.isSafeInteger(version) && version >= 0) {
      out[network] = version;
    }
  }
  return out;
}

/** In an extension page, the background's reports feed this context's `midnightLedgerOrNewest`. */
function adoptChainLedgers(chainLedgers: Record<string, number>): void {
  for (const [network, version] of Object.entries(chainLedgers)) noteMidnightProtocolVersion(network, version);
}

const PRIVATE_SYNC_STATUSES: ReadonlyArray<MidnightStore['privateSyncStatus']> = ['idle', 'syncing', 'synced', 'error'];

/** Persisted private-sync status; anything unknown boots as `idle`. */
export function hydratePrivateSyncStatus(stored: unknown): MidnightStore['privateSyncStatus'] {
  return (PRIVATE_SYNC_STATUSES as readonly unknown[]).includes(stored)
    ? stored as MidnightStore['privateSyncStatus']
    : 'idle';
}

/** Persisted scan counters; only a well-formed pair of numbers is kept. */
export function hydratePrivateSyncProgress(stored: unknown): MidnightPrivateSyncProgress | null {
  if (!stored || typeof stored !== 'object') return null;
  const { applied, highest, connected } = stored as Record<string, unknown>;
  if (typeof applied !== 'number' || typeof highest !== 'number') return null;
  return { applied, highest, connected: connected === true };
}

export function hydrateProofServer(stored: unknown): MidnightStore['proofServer'] {
  if (!stored || typeof stored !== 'object') return { ...DEFAULT_PROOF_SERVER };
  const mode = (stored as { mode?: unknown }).mode;
  const localUrl = (stored as { localUrl?: unknown }).localUrl;
  const zkpaasUrl = (stored as { zkpaasUrl?: unknown }).zkpaasUrl;
  const storedLedger9 = (stored as { localUrlLedger9?: unknown }).localUrlLedger9;
  const localEngine = (stored as { localEngine?: unknown }).localEngine;
  // Migration from the retired `localProfile` toggle. A stored 'stagenet'
  // profile meant "the server at localUrl is ledger 9", so that URL moves to
  // the ledger-9 slot and the ledger-8 slot returns to its default — where a
  // missing server now reads as "not detected" for THAT network rather than
  // as a profile mismatch. The default profile ('legacy') needs no move.
  const legacyProfileWasStagenet = storedLedger9 === undefined
    && (stored as { localProfile?: unknown }).localProfile === 'stagenet'
    && isValidLocalProofServerUrl(localUrl);
  return {
    mode: mode === 'remote' || mode === 'local' || mode === 'zkpaas' ? mode : DEFAULT_PROOF_SERVER.mode,
    localUrl: legacyProfileWasStagenet
      ? DEFAULT_PROOF_SERVER.localUrl
      : (isValidLocalProofServerUrl(localUrl) ? localUrl : DEFAULT_PROOF_SERVER.localUrl),
    localUrlLedger9: legacyProfileWasStagenet
      ? localUrl as string
      : (isValidLocalProofServerUrl(storedLedger9) ? storedLedger9 : DEFAULT_PROOF_SERVER.localUrlLedger9),
    // '' is the valid "derive per network" state, distinct from a corrupted
    // value — only non-empty overrides must parse as http(s) URLs.
    zkpaasUrl: zkpaasUrl === '' || isValidProofServerUrl(zkpaasUrl) ? zkpaasUrl as string : '',
    zkpaasApiKey: hydrateCredentialString((stored as { zkpaasApiKey?: unknown }).zkpaasApiKey),
    zkpaasApiSecret: hydrateCredentialString((stored as { zkpaasApiSecret?: unknown }).zkpaasApiSecret),
    ...(localEngine === 'docker' || localEngine === 'helper' || localEngine === 'browser' ? { localEngine } : {}),
  };
}

/**
 * A stored Arkhia credential is any reasonable-length string; anything else
 * (corruption, absurd length) hydrates to '' = not configured. 512 chars is
 * far above any real Arkhia key/secret while still bounding storage abuse.
 */
function hydrateCredentialString(value: unknown): string {
  return typeof value === 'string' && value.length <= 512 ? value : '';
}

/**
 * Apply a partial update from the background context. Browser-side only —
 * background writes via `broadcastFromBackground` directly.
 */
function applyUpdates(updates: Partial<MidnightStore>) {
  if (updates.balances) {
    midnightStore.balances = hydrateBalances(updates.balances);
  }
  if (updates.utxos) {
    midnightStore.utxos = hydrateUtxos(updates.utxos);
  }
  if (updates.transactions) {
    midnightStore.transactions = hydrateTransactions(updates.transactions);
  }
  if (updates.dustState !== undefined) {
    midnightStore.dustState = hydrateDustState(updates.dustState);
  }
  if (updates.provingOperations) {
    midnightStore.provingOperations = hydrateProvingOperations(updates.provingOperations);
  }
  if (updates.provingHistory) {
    midnightStore.provingHistory = hydrateProvingHistory(updates.provingHistory);
  }
  // Plain-typed fields — copy directly (no BigInt nesting to handle)
  for (const key of [
    'isActive', 'lastSync', 'networkStatus', 'tip', 'addresses', 'lastMidnightTxId', 'chainIdentity', 'privateSyncStatus',
    'shieldedProvingConsent', 'activeWalletKey', 'sendProgress', 'privateSyncProgress', 'shieldedSyncAvailable', 'siteActivity',
    'proofServer', 'refreshSnapshot', 'refreshing',
  ] as const) {
    if (key in updates) {
      (midnightStore as unknown as Record<string, unknown>)[key] = updates[key];
    }
  }
}

// ---------------------------------------------------------------- background-context

/**
 * Background-context broadcaster. Updates the in-memory store, broadcasts
 * the partial to every connected browser context, and persists the touched
 * fields (debounced unless `immediate` is set).
 *
 * Uses the in-memory state as the persistence base — never reads from
 * `chrome.storage.local` to avoid race conditions where two near-simultaneous
 * updates clobber each other (project CLAUDE.md guidance).
 */
function broadcastFromBackground(updates: Partial<MidnightStore>, immediate = false) {
  if (context !== 'background') return;

  // Apply to in-memory state in background context
  applyUpdates(updates);

  const serializedUpdates = JSON.parse(JSON.stringify(withBootStandIns(updates), serializeValue));
  backgroundStoreMessaging.broadcastUpdate(STORE_NAME, serializedUpdates);

  persister.markDirty(Object.keys(updates));
  if (immediate || 'isActive' in updates) {
    void persister.flush();
    debugLog('💾 Midnight store persisted (immediate)');
  }
}

// ---------------------------------------------------------------- actions

/**
 * A viewing key is usable for shielded sync only in the bech32m `mn_shield-esk_`
 * form the indexer's `connect(viewingKey)` mutation accepts. Wallets created
 * before that form landed stored raw-hex / `mn_shield-epk_` and fall back to
 * unshielded-only. Shared by `setActive` (to publish the boolean) and
 * `walletManager.initializeWallet` (to decide the sync subscription) so the
 * two can never disagree on what "shielded available" means.
 */
/**
 * A prover / WASM error message as it may be persisted in `provingHistory`:
 * long hex or base64 runs (transaction, preimage or key bytes a library may
 * echo) are replaced, and the text is capped (PRIV-01).
 */
export function sanitizeProvingError(message: string): string {
  return String(message)
    .replace(/(?:0x)?[0-9a-fA-F]{32,}/g, '[hex]')
    .replace(/[A-Za-z0-9+/_-]{48,}={0,2}/g, '[data]')
    .slice(0, 200);
}

export function isValidMidnightViewingKey(vk: string | undefined | null): boolean {
  return typeof vk === 'string' && vk.startsWith('mn_shield-esk_');
}

/**
 * True when the wallet has a shielded receive address, which is all the
 * on-device private sync needs (it derives its keys from the seed at unlock).
 * Public material, so it can gate the shielded-balance UI without the
 * viewing key ever being stored.
 */
export function hasMidnightShieldedAddress(address: string | undefined | null): boolean {
  return typeof address === 'string' && address.startsWith('mn_shield-addr');
}

/**
 * The refresh fields for a rebuild starting now. A rebuild already running keeps
 * its snapshot (the second reset must not snapshot the first one's partial
 * state); otherwise what is on screen is kept when there is anything to keep.
 * Nothing to keep (an empty wallet): no snapshot, and the views show the
 * rebuild as it lands, through the usual loading state.
 */
function refreshStartFields(reason: MidnightRefreshReason, persisted: MidnightRefreshSnapshot | null = null): Pick<MidnightStore, 'refreshSnapshot' | 'refreshing'> {
  const running = midnightStore.refreshSnapshot;
  const snapshot: MidnightRefreshSnapshot | null = running ?? (hasDataToKeep(midnightStore.balances, midnightStore.transactions)
    ? {
      balances: { ...midnightStore.balances, shieldedTokens: { ...midnightStore.balances.shieldedTokens } },
      transactions: [...midnightStore.transactions],
      utxos: [...midnightStore.utxos],
      dustState: midnightStore.dustState ? { ...midnightStore.dustState } : null,
      tip: { ...midnightStore.tip },
    }
    // A worker that restarted holds nothing in memory: what it last persisted.
    : persisted);
  if (!snapshot) return { refreshSnapshot: null, refreshing: null };
  return {
    refreshSnapshot: snapshot,
    refreshing: {
      startedAt: running && midnightStore.refreshing ? midnightStore.refreshing.startedAt : Date.now(),
      reason: reason ?? (running ? midnightStore.refreshing?.reason ?? null : null),
      stalled: false,
      progress: null,
    },
  };
}

/**
 * Background-context actions. Browser code should never call these directly —
 * trigger them via Chrome messaging if needed.
 */
export const midnightActions = {
  /** Mirror a chain's reported protocol version to the extension pages. */
  setChainProtocolVersion(network: string, protocolVersion: number) {
    const key = midnightLedgerKey(network);
    if (midnightStore.chainLedgers[key] === protocolVersion) return;
    midnightStore.chainLedgers = { ...midnightStore.chainLedgers, [key]: protocolVersion };
    broadcastFromBackground({ chainLedgers: midnightStore.chainLedgers });
  },
  setPrivateSyncStatus(privateSyncStatus: MidnightStore['privateSyncStatus']) {
    midnightStore.privateSyncStatus = privateSyncStatus;
    if (privateSyncStatus === 'syncing') {
      broadcastFromBackground({ privateSyncStatus });
      return;
    }
    // Progress counters only mean something mid-sync; drop them with the state.
    midnightStore.privateSyncProgress = null;
    broadcastFromBackground({ privateSyncStatus, privateSyncProgress: null });
  },

  /** Live cold-sync counters from the ledger-8 private loop (sampled, transient). */
  setPrivateSyncProgress(privateSyncProgress: MidnightPrivateSyncProgress | null) {
    midnightStore.privateSyncProgress = privateSyncProgress;
    broadcastFromBackground({ privateSyncProgress });
  },

  /** One connector event from a site's transaction (proving / balancing / submit). */
  recordSiteActivity(origin: string, event: SiteActivityEvent) {
    const siteActivity = reduceSiteActivity(midnightStore.siteActivity, origin, event, Date.now());
    midnightStore.siteActivity = siteActivity;
    broadcastFromBackground({ siteActivity });
  },

  clearSiteActivity() {
    midnightStore.siteActivity = null;
    broadcastFromBackground({ siteActivity: null });
  },
  applyPrivateSnapshot(shieldedTokens: Record<string, bigint>, transactions: MidnightTransaction[]) {
    const balances = { ...midnightStore.balances, shieldedTokens, nightShielded: 0n };
    const pending = midnightStore.transactions.filter(tx => tx.isShielded && tx.status === 'pending'
      && !transactions.some(confirmed => normalizeMidnightTxHash(confirmed.hash) === normalizeMidnightTxHash(tx.hash) && confirmed.token === tx.token));
    const combined = [...midnightStore.transactions.filter(tx => !tx.isShielded), ...pending, ...transactions]
      .sort((a, b) => b.timestamp - a.timestamp);
    Object.assign(midnightStore, { balances, transactions: combined, privateSyncStatus: 'synced' });
    broadcastFromBackground({ balances, transactions: combined, privateSyncStatus: 'synced' });
  },
  resetChainState(identity: MidnightSyncIdentity, options: { reason?: MidnightRefreshReason; persisted?: MidnightRefreshSnapshot | null } = {}) {
    // `idle`, not `syncing`: this runs on every identity change, including the
    // first sync after a service-worker restart, and it starts no private
    // scan. A loop that IS running re-asserts `syncing` on its next sample;
    // a PassKey wallet has nothing running and must be offered the unlock,
    // not a "Synchronizing private notes…" line with no counter behind it.
    bgDurableTouched.chainIdentity = true;
    // "Refreshing" (midnightRefresh.ts): what was on screen is kept, in the same
    // broadcast as the wipe, so no view ever renders the empty state in between.
    // Pending sends survive the wipe too (midnightPendingSends.ts): collected
    // before anything is cleared, from memory and from the previous worker's
    // record (a restarted worker may not have put them back yet), once each,
    // memory first; put back marked as sent before the reset. One the rebuilt
    // history confirms replaces its pending copy.
    const key = midnightStore.activeWalletKey;
    const boot = key && bootRecord && bootRecord.activeWalletKey === key ? bootRecord : null;
    const previous = boot ? (boot.pendingTaken ? [] : boot.transactions) : options.persisted?.transactions ?? [];
    const seen = new Set<string>();
    const source = [...midnightStore.transactions, ...previous].filter((tx) => {
      const rowKey = txRowKey(tx);
      if (seen.has(rowKey)) return false;
      seen.add(rowKey);
      return true;
    });
    const kept = pendingRowsToKeep(source, Date.now(), options.reason === 'upgrade');
    // The previous worker's record has served (what it showed is the snapshot now),
    // and the emptied fields below are this reset's own, saved as they are.
    dropBootRecord();
    // A snapshot from the persisted record shows the sends kept here, not the
    // record's own pending rows (one may have been dismissed since).
    const persisted = options.persisted
      ? {
        ...options.persisted,
        transactions: [...kept, ...options.persisted.transactions.filter((tx) => tx.status !== 'pending')]
          .sort((a, b) => b.timestamp - a.timestamp),
      }
      : null;
    const updates: Partial<MidnightStore> = {
      ...refreshStartFields(options.reason ?? null, persisted),
      chainIdentity: identity, privateSyncStatus: 'idle', privateSyncProgress: null, lastSync: null, tip: { ...EMPTY_TIP },
      balances: { ...EMPTY_BALANCES }, transactions: kept, utxos: [], dustState: null,
      lastMidnightTxId: null, provingOperations: new Map(), sendProgress: null,
      networkStatus: 'connecting',
    };
    Object.assign(midnightStore, updates);
    broadcastFromBackground(updates, true);
  },
  /**
   * Keep what is on screen for a rebuild that doesn't go through a chain reset
   * (a forced resync). Call before the history is cleared.
   */
  beginRefresh(reason: MidnightRefreshReason = null) {
    const updates = refreshStartFields(reason);
    Object.assign(midnightStore, updates);
    broadcastFromBackground(updates, true);
  },
  /** A refresh in progress: stalled or not, and the sync service's progress when it reports one. */
  setRefreshStatus(change: Partial<Pick<MidnightRefreshStatus, 'stalled' | 'progress'>>) {
    const current = midnightStore.refreshing;
    if (!current) return;
    const next = { ...current, ...change };
    if (next.stalled === current.stalled && next.progress === current.progress) return;
    midnightStore.refreshing = next;
    broadcastFromBackground({ refreshing: next });
  },
  /**
   * The rebuild is complete: drop the snapshot, and send the live balances,
   * history, UTxOs and DUST state with it, so views swap to them in one step.
   * Private figures are rebuilt by the on-device scan, not this rebuild: until
   * it reports synced, the snapshot's shielded balances and rows are carried
   * over (the scan's result replaces them), so a shielded-only wallet never
   * reads 0 when the public rebuild ends.
   */
  endRefresh() {
    const snapshot = midnightStore.refreshSnapshot;
    if (!midnightStore.refreshing && !snapshot) return;
    if (snapshot && hasShieldedFigures(snapshot.balances) && midnightStore.privateSyncStatus !== 'synced') {
      midnightStore.balances = {
        ...midnightStore.balances,
        nightShielded: snapshot.balances.nightShielded,
        shieldedTokens: { ...snapshot.balances.shieldedTokens },
      };
      const live = midnightStore.transactions;
      // Rows the scan will deliver again; never a pending row, which live history
      // holds if it is still wanted (the user may have dismissed it).
      const keptShielded = snapshot.transactions.filter((tx) => tx.isShielded && tx.status !== 'pending'
        && !live.some((t) => txRowKey(t) === txRowKey(tx)));
      if (keptShielded.length) {
        midnightStore.transactions = [...live, ...keptShielded].sort((a, b) => b.timestamp - a.timestamp);
      }
    }
    midnightStore.refreshSnapshot = null;
    midnightStore.refreshing = null;
    broadcastFromBackground({
      refreshSnapshot: null, refreshing: null,
      balances: midnightStore.balances, transactions: midnightStore.transactions,
      utxos: midnightStore.utxos, dustState: midnightStore.dustState,
    }, true);
  },
  /**
   * What the wallet last showed, from the previous worker's record read at boot,
   * for a rebuild that starts while this worker's memory holds none of it (it
   * restarted, which is the usual way a reset is first seen). Same wallet only;
   * null when there is nothing to keep.
   */
  async persistedRefreshSnapshot(): Promise<MidnightRefreshSnapshot | null> {
    await bootRead;
    const key = midnightStore.activeWalletKey;
    const boot = key && bootRecord?.activeWalletKey === key ? bootRecord : null;
    if (!boot) return null;
    // A rebuild was running: what the wallet showed before it.
    if (boot.refreshSnapshot) return boot.refreshSnapshot;
    if (!hasDataToKeep(boot.balances, boot.transactions)) return null;
    // No pending rows: the record may hold one the user has dismissed since, and a
    // send still pending is the reset's to keep, not the snapshot's.
    return {
      balances: boot.balances, transactions: boot.transactions.filter((tx) => tx.status !== 'pending'), utxos: [...boot.utxos],
      dustState: boot.dustState, tip: { ...boot.tip },
    };
  },
  /**
   * This worker holds the wallet's data now (or the wallet is gone): the
   * previous worker's record read at boot is no longer needed.
   */
  releaseBootRecord() {
    // The views may still show a stand-in sent before this worker had data of its
    // own; send them, and save, this worker's values in its place.
    const held = bootRecord && bootRecord.activeWalletKey === midnightStore.activeWalletKey ? [...bootShownToViews] : [];
    dropBootRecord();
    if (held.length === 0) return;
    const own: Partial<MidnightStore> = {};
    for (const field of held) (own as Record<string, unknown>)[field] = midnightStore[field];
    broadcastFromBackground(own);
  },
  /**
   * A refresh the previous worker was running when it stopped: back into
   * memory, and to the views, so the rebuild can end. True when there was one.
   */
  async restoreRefreshAfterRestart(): Promise<boolean> {
    await bootRead;
    if (midnightStore.refreshSnapshot || !bootRecord?.refreshing) return false;
    const status = bootRecord.refreshing;
    const snapshot = await midnightActions.persistedRefreshSnapshot();
    if (!snapshot || midnightStore.refreshSnapshot) return false;
    const updates: Partial<MidnightStore> = { refreshSnapshot: snapshot, refreshing: { ...status, stalled: false } };
    Object.assign(midnightStore, updates);
    broadcastFromBackground(updates, true);
    return true;
  },
  /**
   * Mark the wallet as active and seed initial addresses (called when the user
   * logs into a Midnight wallet). Balances/transactions stay empty until
   * gero-sync events arrive.
   */
  setActive(addresses: MidnightAddresses) {
    // SECURITY: never let the zswap viewing key (a forever-decrypt secret —
    // see MidnightAddresses.zswapViewingKey) enter this store. The store
    // broadcasts to chrome.storage.local, so a copy here would be a plaintext
    // at-rest copy of the key. Strip it here, at the single chokepoint every
    // caller (walletManager.initializeWallet, midnight-sync.service.start,
    // DustRegistrationDialog) passes through, and publish only the boolean
    // `shieldedSyncAvailable`, derived from the PUBLIC shielded address. The
    // key itself is no longer persisted or sent anywhere (PRIV-01); this strip
    // only guards against a legacy record that still carries one.
    const shieldedSyncAvailable = hasMidnightShieldedAddress(addresses.shielded)
      || isValidMidnightViewingKey(addresses.zswapViewingKey);
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { zswapViewingKey: _zswapViewingKey, ...safeAddresses } = addresses;

    // Identity of the wallet being activated. The unshielded address is
    // unique per (wallet, network), so a change here means we're now looking
    // at a different wallet or network than whatever state was rehydrated.
    const newKey = safeAddresses.unshielded || null;
    const prevKey = midnightStore.activeWalletKey;
    const isSwitch = !!prevKey && !!newKey && prevKey !== newKey;

    // The chain tip is a property of the NETWORK, not of the wallet: moving
    // between two wallets on the same Midnight network does not make the last
    // observed block untrue. Wiping it here left the network tooltip reading
    // "Block: N/A" and "Last Sync: N/A" until the first tip event arrived —
    // the same gap the Cardano side had before walletManager began seeding
    // NetworkStore.tip from the wallet's sync checkpoint. A NETWORK switch is
    // a different chain, so there the tip really is unknown and must clear.
    const prevNetwork = midnightNetworkOf(prevKey);
    const sameNetwork = prevNetwork !== null && prevNetwork === midnightNetworkOf(newKey);
    const carriedTip: MidnightChainTip = sameNetwork ? midnightStore.tip : { ...EMPTY_TIP };

    if (isSwitch) {
      // Wipe per-wallet state that belongs to the PREVIOUS wallet/network so
      // a stale NIGHT balance / UTxO set / cursor can't leak across the
      // switch. Without this the old balance lingers until the first sync
      // event, and a no-matching-owner tx never clears it. Addresses +
      // activeWalletKey are set below to the new wallet.
      bgDurableTouched.chainIdentity = true;
      Object.assign(midnightStore, {
        lastSync: null,
        tip: carriedTip,
        balances: { ...EMPTY_BALANCES },
        transactions: [],
        utxos: [],
        dustState: null,
        lastMidnightTxId: null,
        chainIdentity: null,
        privateSyncStatus: 'idle',
        privateSyncProgress: null,
        siteActivity: null,
        refreshSnapshot: null,
        refreshing: null,
      });
      debugLog(`🌙 Midnight wallet switch detected (${prevKey.slice(-8)} → ${newKey.slice(-8)}) — cleared stale state`);
    }

    midnightStore.isActive = true;
    midnightStore.addresses = safeAddresses;
    midnightStore.activeWalletKey = newKey;
    midnightStore.networkStatus = 'connecting';
    midnightStore.shieldedSyncAvailable = shieldedSyncAvailable;
    broadcastFromBackground(
      isSwitch
        ? {
          isActive: true,
          addresses: safeAddresses,
          activeWalletKey: newKey,
          networkStatus: 'connecting',
          shieldedSyncAvailable,
          lastSync: null,
          tip: carriedTip,
          balances: { ...EMPTY_BALANCES },
          transactions: [],
          utxos: [],
          dustState: null,
          lastMidnightTxId: null,
          chainIdentity: null,
          privateSyncStatus: 'idle',
          privateSyncProgress: null,
          siteActivity: null,
          refreshSnapshot: null,
          refreshing: null,
        }
        : { isActive: true, addresses: safeAddresses, activeWalletKey: newKey, networkStatus: 'connecting', shieldedSyncAvailable },
      true,
    );
  },

  /**
   * Deactivate on wallet logout, but PRESERVE the per-wallet data
   * (balances / utxos / transactions / dustState / tip / lastSync /
   * lastMidnightTxId cursor / activeWalletKey / addresses).
   *
   * Why not wipe: wiping forces the next login of the SAME wallet to
   * re-derive everything from a full gero-sync history replay (cursor sent as
   * null → server replays from the start of the indexer → the visible 5-10s
   * "no data yet" gap). Keeping the state lets a same-wallet re-login render
   * instantly and resume the WS from the saved cursor (delta only), exactly
   * like the Cardano side restores its persisted UTxOs from DB.
   *
   * Safety: this is never shown while logged out (the router is on /welcome
   * and isActive=false gates the Midnight views). A genuine wallet/network
   * SWITCH still wipes the stale state in {@link setActive} via the
   * activeWalletKey guard, so a different wallet can never inherit these
   * balances. Only in-flight proving operations are dropped — they don't
   * survive a session.
   */
  /**
   * Wallet deletion (PRIV-01): drop everything this store persisted for the
   * wallet whose unshielded address is `address` (balances, shielded history,
   * UTxOs, DUST state, cursor, site activity). Unlike {@link clear}, nothing is
   * kept for a fast re-login, because the wallet is gone. No-op when another
   * wallet is the active one; its own state stays.
   */
  forgetWallet(address: string) {
    // The previous worker's record of a removed wallet must not reach a re-import of its seed.
    if (address) {
      bootForgotten.add(address);
      if (bootRecord?.activeWalletKey === address) bootRecord = null;
    }
    if (!address || midnightStore.activeWalletKey !== address) return;
    const wiped = {
      isActive: false,
      networkStatus: 'disconnected' as const,
      lastSync: null,
      balances: { ...EMPTY_BALANCES },
      transactions: [],
      utxos: [],
      dustState: null,
      lastMidnightTxId: null,
      chainIdentity: null,
      privateSyncStatus: 'idle' as const,
      privateSyncProgress: null,
      siteActivity: null,
      addresses: { ...EMPTY_ADDRESSES },
      activeWalletKey: null,
      shieldedSyncAvailable: false,
      refreshSnapshot: null,
      refreshing: null,
    };
    Object.assign(midnightStore, wiped);
    broadcastFromBackground(wiped, true);
  },

  clear() {
    dropBootRecord();
    Object.assign(midnightStore, {
      isActive: false,
      networkStatus: 'disconnected',
      provingOperations: new Map(),
    });
    broadcastFromBackground({
      isActive: false,
      networkStatus: 'disconnected',
      provingOperations: new Map(),
    }, true);
    debugLog('🌙 Midnight store deactivated (per-wallet state preserved for fast re-login)');
  },

  /**
   * Record the user's consent to send shielded-tx witness data through Gero
   * Cloud's proving service. Called by the BG handler after the consent
   * dialog's accept button is clicked. Persists immediate so the value
   * survives a SW restart between the consent acceptance and the send.
   */
  acceptShieldedProvingConsent(provider: MidnightRemoteProver) {
    const consent = {
      version: SHIELDED_PROVING_CONSENT_VERSION,
      provider,
      acceptedAt: Date.now(),
    };
    bgDurableTouched.shieldedProvingConsent = true;
    midnightStore.shieldedProvingConsent = consent;
    broadcastFromBackground({ shieldedProvingConsent: consent }, true);
  },

  /**
   * Clear the user's shielded-proving consent. Used by settings / "revoke
   * privacy consent" UI flows. The next shielded send will re-prompt.
   */
  clearShieldedProvingConsent() {
    bgDurableTouched.shieldedProvingConsent = true;
    midnightStore.shieldedProvingConsent = null;
    broadcastFromBackground({ shieldedProvingConsent: null }, true);
  },

  /**
   * Update the user's proof-server preference (Gero Cloud vs a local
   * self-hosted docker proof server). Called by the Settings UI's
   * proof-server section and by the consent dialog's "use a local proof
   * server instead" shortcut. Persists immediately, like the consent
   * setters above, so a same-moment send picks up the new mode even across
   * a background service-worker restart.
   */
  setProofServer(next: MidnightStore['proofServer']) {
    bgDurableTouched.proofServer = true;
    midnightStore.proofServer = next;
    broadcastFromBackground({ proofServer: next }, true);
  },

  /**
   * Record one completed WALLET-SIDE proving attempt (success or failure)
   * — local docker or Arkhia zkPaaS — at the front of
   * {@link MidnightStore.provingHistory}, capped at
   * {@link PROVING_HISTORY_LIMIT}. Called from `walletBg.ts` right after
   * `buildAndSignShieldedTransfer` resolves or throws in a wallet-side
   * proving mode. Never pass tx hex or witness data as `error` — see the
   * file-header privacy note on `midnightLocalProver.ts`.
   */
  recordLocalProvingAttempt(entry: {
    durationMs: number; success: boolean; error?: string; processor?: 'gpu' | 'cpu'; cpuRetry?: boolean;
  }) {
    bgDurableTouched.provingHistory = true;
    const next = [
      { timestamp: Date.now(), ...entry, ...(entry.error !== undefined ? { error: sanitizeProvingError(entry.error) } : {}) },
      ...midnightStore.provingHistory,
    ].slice(0, PROVING_HISTORY_LIMIT);
    midnightStore.provingHistory = next;
    broadcastFromBackground({ provingHistory: next }, true);
  },

  /** Network/WS status update (driven by the gero-sync client wrapper). */
  setNetworkStatus(status: MidnightStore['networkStatus']) {
    midnightStore.networkStatus = status;
    broadcastFromBackground({ networkStatus: status });
  },

  /**
   * Publish (or clear) the live background progress of an in-flight send so
   * the send dialog's stage timeline can render a real bar. Pass `null` when
   * the send finishes or fails.
   *
   * The browser broadcast is always immediate (that's what drives the bar);
   * only the chrome.storage write is debounced here — sendProgress is
   * transient and never hydrated, so there's no reason to burst full-store
   * writes to disk on every sync tick.
   */
  setSendProgress(progress: MidnightSendProgress | null) {
    midnightStore.sendProgress = progress;
    broadcastFromBackground({ sendProgress: progress });
  },

  /** New chain tip observed by gero-sync (or Nexus tip query). */
  applyTipUpdate(tip: MidnightChainTip) {
    midnightStore.tip = tip;
    broadcastFromBackground({ tip });
  },

  /** A generation-validated wallet sync message was successfully applied. */
  markSynced() {
    midnightStore.lastSync = Date.now();
    broadcastFromBackground({ lastSync: midnightStore.lastSync });
  },

  /**
   * One transaction event from gero-sync's `unshieldedTransactions` subscription
   * (live or historical backfill). Inserted at the front to keep newest-first
   * order; deduplicated by hash so historical replays don't duplicate entries
   * the wallet already has.
   */
  applyTransaction(tx: MidnightTransaction) {
    // Normalize (strip 0x, lowercase) so an optimistic pending entry inserted
    // right after submit — whose hash may carry a `0x` prefix or different
    // case than gero-sync's later confirmed hash — is replaced in place rather
    // than duplicated when the confirmed event arrives. Keyed on hash+token
    // (see txRowKey) so a multi-color tx's rows land as separate entries
    // instead of clobbering each other.
    const key = txRowKey(tx);
    const existing = midnightStore.transactions.findIndex(t => txRowKey(t) === key);
    if (existing >= 0) {
      midnightStore.transactions.splice(existing, 1, withPendingAmount(midnightStore.transactions[existing], tx));
    } else {
      midnightStore.transactions.unshift(tx);
    }
    broadcastFromBackground({ transactions: midnightStore.transactions });
  },

  /** A forced resync clears history, but pending sends stay (midnightPendingSends.ts). */
  clearHistoryKeepingPending() {
    const pending = midnightStore.transactions.filter(tx => tx.status === 'pending');
    midnightStore.transactions = pending;
    broadcastFromBackground({ transactions: pending });
  },

  /** Dismiss: the user is done with a pending row that never confirmed. Confirmed rows stay. */
  dismissPendingTx(hash: string, token: string) {
    const key = midnightTxRowKey({ hash, token });
    const next = midnightStore.transactions.filter(tx => !(txRowKey(tx) === key && tx.status !== 'confirmed'));
    if (next.length === midnightStore.transactions.length) return;
    midnightStore.transactions = next;
    broadcastFromBackground({ transactions: next });
  },

  /** The lookup after the rebuild didn't find a kept row: it didn't go through (midnightPendingSends.ts). */
  markPendingNotIncluded(hash: string, token: string) {
    const key = midnightTxRowKey({ hash, token });
    let changed = false;
    const next = midnightStore.transactions.map((tx) => {
      if (txRowKey(tx) !== key || tx.status !== 'pending' || !tx.beforeReset || tx.beforeReset.notFound) return tx;
      changed = true;
      return { ...tx, beforeReset: { ...tx.beforeReset, notFound: true } };
    });
    if (!changed) return;
    midnightStore.transactions = next;
    broadcastFromBackground({ transactions: next });
  },

  /**
   * After a worker restart the history is replayed from scratch, and pending
   * sends are not in that replay: put back the ones in the previous worker's
   * record for this wallet (read at boot), each unless a copy has arrived
   * meanwhile. Once per record: a row dismissed since never comes back.
   */
  async restorePendingAfterRestart(): Promise<number> {
    await bootRead;
    const key = midnightStore.activeWalletKey;
    const boot = key && bootRecord?.activeWalletKey === key && !bootRecord.pendingTaken ? bootRecord : null;
    if (!boot) return 0;
    boot.pendingTaken = true;
    const known = new Set(midnightStore.transactions.map(txRowKey));
    const pending = boot.transactions.filter((tx) => tx.status === 'pending' && !known.has(txRowKey(tx)));
    if (!pending.length) return 0;
    midnightStore.transactions = [...midnightStore.transactions, ...pending].sort((a, b) => b.timestamp - a.timestamp);
    broadcastFromBackground({ transactions: midnightStore.transactions });
    return pending.length;
  },

  /** Check again found the row's transaction: confirmed (it went through) or failed (rejected). */
  settlePendingTx(hash: string, token: string, status: 'confirmed' | 'failed') {
    const key = midnightTxRowKey({ hash, token });
    let changed = false;
    const next = midnightStore.transactions.map((tx) => {
      if (txRowKey(tx) !== key || tx.status !== 'pending') return tx;
      changed = true;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the mark is dropped with the pending state
      const { beforeReset: _mark, ...rest } = tx;
      return { ...rest, status };
    });
    if (!changed) return;
    midnightStore.transactions = next;
    broadcastFromBackground({ transactions: next });
  },

  /** Bulk-replace transactions (e.g. after catch-up). */
  setTransactions(transactions: MidnightTransaction[]) {
    midnightStore.transactions = transactions;
    broadcastFromBackground({ transactions });
  },

  /** Partial balance update — caller passes only the fields that changed. */
  updateBalances(balances: Partial<MidnightBalances>) {
    midnightStore.balances = { ...midnightStore.balances, ...balances };
    broadcastFromBackground({ balances: midnightStore.balances });
  },

  /** Replace the UTxO list (typical pattern after a sync cycle). */
  setUtxos(utxos: MidnightUnshieldedUtxo[]) {
    midnightStore.utxos = utxos;
    broadcastFromBackground({ utxos });
  },

  /** Partial UTxO update (e.g. registration status change for a single UTxO). */
  updateUtxo(intentHash: string, outputIndex: number, updates: Partial<MidnightUnshieldedUtxo>) {
    const utxo = midnightStore.utxos.find(
      u => u.intentHash === intentHash && u.outputIndex === outputIndex,
    );
    if (!utxo) return;
    Object.assign(utxo, updates);
    broadcastFromBackground({ utxos: midnightStore.utxos });
  },

  /**
   * Apply UTxO deltas from a sync event (created + spent for our address) and
   * incrementally update `balances.nightUnshielded`. Idempotent by
   * `(intentHash, outputIndex)` — re-deliveries of the same tx during history
   * replay are no-ops on both the set and the derived balance.
   *
   * Performance: O(|set| + |added| + |removed|) per call, NOT independent of
   * the steady-state UTxO set size — `byKey` below is rebuilt from the
   * ENTIRE current `midnightStore.utxos` on every invocation (and written
   * back in full at the end), so every transaction applied pays a
   * map-rebuild proportional to |set| on top of the delta work itself.
   * Deltas are applied per-transaction (see midnight-sync.service.ts), so a
   * batch of N txs against a |set|=500 wallet costs N×500+ ops, not N×k.
   */
  applyUtxoDeltas(deltas: {
    added: MidnightUnshieldedUtxo[];
    removed: Array<{ intentHash: string; outputIndex: number }>;
    /** Highest indexer txId seen in this batch — advances the resume cursor. */
    maxTxId?: number;
  }) {
    let balanceDelta = 0n;
    const isNight = (u: MidnightUnshieldedUtxo) => isNativeNight(u.tokenType);

    const byKey = new Map<string, MidnightUnshieldedUtxo>();
    for (const u of midnightStore.utxos) {
      const key = `${u.intentHash}:${u.outputIndex}`;
      const collided = byKey.get(key);
      // `setUtxos` stores an array and does NOT dedup, so a persisted set can
      // hold two entries under one key. Folding them into the map here drops
      // one of them; without this its value would stay in nightUnshielded
      // while it vanished from the set.
      if (collided && isNight(collided)) balanceDelta -= collided.value;
      byKey.set(key, u);
    }

    // ORDER MATTERS: removals BEFORE additions, and callers apply deltas
    // PER TRANSACTION. DUST registration flags a UTxO in place — the tx
    // event carries the SAME (intentHash, outputIndex) in both spent and
    // created (now-flagged) lists. Adds-first treated the re-add as a
    // duplicate and then the removal wiped it: balance zeroed on every
    // registration. Removes-first re-admits the flagged version. The
    // opposite pattern (created in tx A, spent in tx B) stays correct
    // because each tx's deltas are applied separately, in order.
    for (const r of deltas.removed) {
      const key = `${r.intentHash}:${r.outputIndex}`;
      const existing = byKey.get(key);
      if (!existing) continue; // never had it (or already removed) — no-op
      byKey.delete(key);
      if (isNight(existing)) balanceDelta -= existing.value;
    }
    for (const u of deltas.added) {
      const key = `${u.intentHash}:${u.outputIndex}`;
      const replaced = byKey.get(key);
      byKey.set(key, u);
      // A duplicate replay carries the same color and value, so the two
      // adjustments below cancel out and the balance is untouched — that is
      // the long-standing behaviour, which exists so a re-delivery can refresh
      // metadata like registeredForDustGeneration. They only bite when the key
      // collides between genuinely DIFFERENT UTxOs, which a malformed payload
      // can cause (see resolveOutputIndex in midnight-sync.service.ts). The
      // bare overwrite dropped the previous entry from the set while leaving
      // its value in nightUnshielded, and the eventual spend then decremented
      // against the wrong color — a permanent overstatement. Keep the balance
      // tied to whatever actually survives in the set.
      if (replaced && isNight(replaced)) balanceDelta -= replaced.value;
      if (isNight(u)) balanceDelta += u.value;
    }

    // Advance the persisted resume cursor whether or not the UTxO set
    // actually changed: a duplicate delivery still means we've "seen" the
    // event, and we don't want gero-sync to replay it again on next reconnect.
    let cursorAdvanced = false;
    if (typeof deltas.maxTxId === 'number' && deltas.maxTxId >= 0) {
      const prev = midnightStore.lastMidnightTxId ?? -1;
      if (deltas.maxTxId > prev) {
        midnightStore.lastMidnightTxId = deltas.maxTxId;
        cursorAdvanced = true;
      }
    }

    if (
      balanceDelta === 0n
      && deltas.added.length === 0
      && deltas.removed.length === 0
      && !cursorAdvanced
    ) {
      return;
    }

    midnightStore.utxos = Array.from(byKey.values());
    const currentNight = midnightStore.balances.nightUnshielded ?? 0n;
    const nextNight = currentNight + balanceDelta;
    // Clamp at zero defensively. A negative result indicates a missing prior
    // delivery (e.g., resume cursor advanced past a receive the wallet never
    // saw). The set-based dedup makes this unreachable in normal operation;
    // the clamp guards against partial gero-sync replays during the gap
    // period before persistence handshake completes.
    midnightStore.balances = {
      ...midnightStore.balances,
      nightUnshielded: nextNight < 0n ? 0n : nextNight,
    };

    broadcastFromBackground({
      utxos: midnightStore.utxos,
      balances: midnightStore.balances,
      lastMidnightTxId: midnightStore.lastMidnightTxId,
    });
  },

  /** DUST tank state from Nexus's `/dust/status` endpoint. */
  setDustState(state: MidnightDustState | null) {
    midnightStore.dustState = state;
    broadcastFromBackground({ dustState: state });
  },

  /** Begin tracking a new ZK proof operation (fires when SDK starts proof gen). */
  startProvingOperation(operationId: string) {
    midnightStore.provingOperations.set(operationId, {
      operationId,
      stage: 'preparing',
      progress: 0,
      startTime: Date.now(),
    });
    broadcastFromBackground({ provingOperations: midnightStore.provingOperations });
  },

  updateProvingProgress(operationId: string, stage: MidnightProvingOperation['stage'], progress: number) {
    const op = midnightStore.provingOperations.get(operationId);
    if (!op) return;
    op.stage = stage;
    op.progress = Math.max(0, Math.min(100, progress));
    broadcastFromBackground({ provingOperations: midnightStore.provingOperations });
  },

  completeProvingOperation(operationId: string) {
    midnightStore.provingOperations.delete(operationId);
    broadcastFromBackground({ provingOperations: midnightStore.provingOperations });
  },
};

export default midnightStore;
