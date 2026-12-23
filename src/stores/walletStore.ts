import { reactive } from 'vue';
import { Cardano } from '@cardano-sdk/core';
import { getContextType } from '@/utils/storageSync';
import { StorePersister, contentFingerprint, jsonFingerprint } from '@/utils/storePersistence';
import storeMessaging from '@/services/storeMessaging.service';
import backgroundStoreMessaging, { type StoreSnapshot } from '@/chrome/storeMessagingBg';
import { SENDER, SOLANA_ACCOUNT_SIGNAL, TARGET } from '@/chrome/config';
import { addConnectedDapp, getConnectedDapps, removeDapp, setWalletConfiguration } from '@/db/wallet-db';
import { redactWalletConfig, redactWalletRecord } from '@/utils/storageRedaction';
import LoadingState from '@/stores/loading';
import priceService from '@/stores/priceStore';
import { Contact, Keys } from '@/models/types';
import { EXPLORER_CONFIG_KEY } from '@/shared/utils/explorer';
import type { IUnifiedUtxo, IBalance } from '@/chains/common/interfaces';
import type { SolanaTransaction } from '@/chains/solana/solanaWireSync';
import type { SolanaNft } from '@/chains/solana/solanaNfts';
import { listedLovelace, reviveOwnListings, type OwnListing } from '@/chrome/nftMarket/ownListings';
import { VAULT_REMINDER_ALARM } from '@/services/vaultProposals/proposalReminders';
import { AGENT_LINK_ALARM } from '@/chrome/agentBridge/config';
import type { UnconfirmedFunds } from '@/chrome/utxoProofGate';
import type { DappStakedHoldings } from '@/chrome/dappStaked';

interface WhitelistedEntry {
  domain: string;
  id: number;
}

const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Exact origin match for the connected-dApp whitelist. Entries store the dApp's
 * full origin (scheme+host+port) captured at connect time. Compare by
 * canonicalized-origin equality, NEVER substring, which would let
 * `https://app.trusted.com.evil.com` match an entry for `https://app.trusted.com`
 * and bypass the connect/sign consent gate.
 *
 * Legacy entries stored as a bare hostname (older popup connects) carry no
 * scheme or port. They used to match any scheme and port, so approving
 * https://dapp.example also authorised http://dapp.example, which anyone on
 * the network path can inject into. They now match only https on the default
 * port (or the explicit `host:port` they were stored with), plus http/https
 * on any port for local development hosts.
 */
export function matchesDappWhitelistEntry(origin: string, entryDomain: string): boolean {
  if (!origin || !entryDomain) return false;
  let reqUrl: URL;
  try {
    reqUrl = new URL(origin);
  } catch {
    return false;
  }
  if (reqUrl.origin === 'null') return false; // opaque origins never match
  let entryOrigin: string | null = null;
  try {
    entryOrigin = new URL(entryDomain).origin;
  } catch {
    entryOrigin = null;
  }
  // A full http(s) origin entry: exact equality. Anything else (a bare host,
  // or `host:port`, which URL parses as an opaque `host:` scheme) is legacy.
  if (entryOrigin && entryOrigin !== 'null') return entryOrigin === reqUrl.origin;

  const entry = entryDomain.toLowerCase();
  const hostname = reqUrl.hostname.toLowerCase();
  if (LOCAL_DEV_HOSTS.has(hostname) && (entry === hostname || entry === reqUrl.host.toLowerCase())) {
    return reqUrl.protocol === 'http:' || reqUrl.protocol === 'https:';
  }
  if (reqUrl.protocol !== 'https:') return false;
  return entry === reqUrl.host.toLowerCase();
}

/**
 * Alarms a logout or a wallet switch keeps. The vault reminders (GV-30) belong to the device, not
 * to the open wallet: cleared here, they would not come back until the worker restarts. The same
 * holds for the AI assistant connector's re-dial alarm: a pairing outlives a logout.
 */
export const SYSTEM_ALARMS: readonly string[] = ['auto-lock-check', 'clearProcessedDomains', VAULT_REMINDER_ALARM, AGENT_LINK_ALARM];

/**
 * Clear only wallet-specific Chrome alarms
 * Preserves system alarms like 'auto-lock-check' and 'clearProcessedDomains'
 */
function clearWalletSpecificAlarms() {

  chrome.alarms.getAll((alarms) => {
    alarms.forEach((alarm) => {
      if (!SYSTEM_ALARMS.includes(alarm.name)) {
        chrome.alarms.clear(alarm.name);
      }
    });
  });
}

export interface Account {
  active: boolean;
  active_epoch: number;
  /** Spendable lovelace. The provider reports a stake-level total: every UTxO under the stake key
   *  plus the withdrawable rewards. setAccount() takes the rewards (`withdrawable_amount`, spent
   *  only by a withdrawal) and the locked shares off before the value reaches any consumer. */
  controlled_amount: string;
  /** The provider's unadjusted stake-level total, rewards included, carried so setAccount() stays
   *  idempotent. Derived in the store only — the `account` table keeps it as `controlled_amount`. */
  controlled_amount_total?: string;
  drep_id: string;
  id: number;
  pool_id: string;
  reserves_sum: string;
  rewards_sum: string;
  treasury_sum: string;
  walletId: number;
  withdrawable_amount: string;
  withdrawals_sum: string;
}

export interface WalletStore {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- wallet record carries chain-specific runtime fields (baseAddress, stakeAddress, …) beyond the DB Wallet shape; a strict type breaks many consumers
  loggedWallet: any;
  isLocked: boolean;
  isSyncing: boolean;
  account: Account | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mixed Cardano/BTC tx records with chain-specific shapes; consumers narrow per chain
  transactions: any[];
  utxos: Cardano.Utxo[] | IUnifiedUtxo[];  // Support both Cardano and Bitcoin UTXOs
  collateral: Cardano.Utxo | null;
  keys: Keys | null;
  tokens: {};
  collections: {};
  // CIP-113: display-only balances. NOT itself the spend/disclosure guard — that is
  // applyUtxos() keeping programmable UTxOs out of `utxos`, which is what input selection
  // and the CIP-30/WalletConnect getBalance handlers actually read.
  //
  // Kept apart from `tokens` because ~9 other consumers (SendSheet, SwapCard,
  // useCopilotFeed, useAgentDock, HomePage, MarketPage, popup TransactionCard,
  // useCnightDustRegistration, DAppOverlay) read `tokens` for balance and spend-adjacent
  // logic. Separate means they stay spendable-only by default; merged would mean each of
  // them has to remember to opt out, and a forgotten one counts locked tokens as
  // spendable. Fails toward a missing display row rather than an overstated balance.
  programmableTokens: {};
  /** Lovelace locked in CIP-113 UTxOs owned by this wallet's STAKE key: owned but not
   *  Gero-spendable — kept out of `utxos` and adaBalance, yet priced and counted in portfolio
   *  totals (see useHoldingsValuation). It sits under this wallet's reward address, so the
   *  provider's `controlled_amount` includes it and spendableControlledAmount() takes it off. */
  programmableLockedLovelace: string;
  /** Lovelace locked in CIP-113 UTxOs whose owner slot holds one of this wallet's PAYMENT
   *  keys (the convention Minswap V3 uses). Those addresses belong to a different reward
   *  address, so `controlled_amount` never included it: displayed and counted like
   *  programmableLockedLovelace, never subtracted. */
  programmableLockedLovelaceOutsideStake: string;
  /** Holdings staked in a dApp (proof tokens at an allowlisted script under this wallet's stake key),
   *  keyed by deployment. Display and locked-ADA only: never spendable, and its lovelace is inside the
   *  provider's `controlled_amount`. Shown positions only; the netting reads dappStakedLockedLovelace. Bulk field. */
  dappStaked: DappStakedHoldings;
  /** Lovelace in EVERY dApp-staked UTxO (decimal string): the shown positions, and those not shown
   *  (no verified pool yet, a receipt held elsewhere, a stray UTxO paid to the script). All of it sits
   *  at the script under this wallet's stake key, so it is never spendable and is inside the provider's
   *  `controlled_amount`, which spendableControlledAmount() takes it off. Unshown lovelace is shown
   *  nowhere. Bulk field, like the holdings. */
  dappStakedLockedLovelace: string;
  /** The wallet's own Gero NFT market listings. Their UTxOs sit at the listing script under this
   *  wallet's stake key, so the provider returns them as the user's: applyUtxos keeps them out of
   *  `utxos`, which is what coin selection and the CIP-30 handlers read, and this is what is left
   *  to show. Only listings whose datum names this wallet as owner AND seller are in it. Bulk
   *  field (IndexedDB). In a context other than the worker the datum's bigints are decimal
   *  strings: read through reviveOwnListings(). */
  listedListings: OwnListing[];
  /** What the worker's check of the reported UTxOs against the chain found (utxoProofGate.ts,
   *  issue 1515). The counts are the outputs their own transaction contradicts: kept out of
   *  `utxos`, so out of coin selection and the balance summed from them, and their lovelace
   *  comes off the spendable `controlled_amount`. `confirming` names the outputs still being
   *  checked: those ARE in `utxos`, shown and spendable, and are not in the counts.
   *  Display only: the worker's partition, not this summary, decides what is spendable. */
  unconfirmedFunds: UnconfirmedFunds;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- config is a dynamic settings bag (~20 varied fields read/written across the app); see GeroStore.config
  config: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- reward history entries come straight from the provider payload
  rewards?: any[];
  contacts?: Record<string, Contact>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- DB dapp rows plus legacy bare-hostname entries; narrowed to WhitelistedEntry where matched
  connectedDapps?: any[];
  // Bitcoin-specific state
  bitcoinBalance?: IBalance;  // Bitcoin balance (available, total, locked)
  /**
   * Gero Sync said older Bitcoin history exists that it did not send (`history_truncated`,
   * gero-sync docs/bitcoin-wire.md): the History must say it is incomplete.
   */
  bitcoinHistoryTruncated?: boolean;
  // Solana-specific state (Gero Sync SOLANA, docs/solana-wire.md). Kept apart from the
  // Cardano-shaped `transactions` / `account` so no Cardano consumer ever reads it.
  solana?: SolanaWalletState;
  solanaTransactions?: SolanaTransaction[];
  /**
   * Metadata of the Solana NFTs the account holds, by mint (`false`: a held mint that is not an
   * NFT). Kept by sync.service from Nexus; third-party text, shown only as text (solanaNfts.ts).
   */
  solanaNfts?: Record<string, SolanaNft | false>;
  /** The account's compressed and Core NFTs from Nexus's DAS index (sync.service `syncSolanaAssets`). */
  solanaAssets?: SolanaNft[];
}

/**
 * What Gero Sync last said about the Solana account. `null` = not known yet (never 0: an
 * unknown balance must not read as empty). Amounts are raw-unit decimal strings.
 */
export interface SolanaWalletState {
  lamports: string | null;
  tokens: Array<{ mint: string; amount: string; decimals: number; tokenAccount?: string; programId?: string }> | null;
  /** Confirmed tip slot when the snapshot was read (display). */
  tipSlot: number | null;
  /** Older history above the cursor exists that was not sent (page it from Nexus). */
  historyTruncated: boolean;
  /** When Gero Sync last delivered a Solana update (epoch ms; display). Absent until then. */
  lastSyncAt?: number | null;
}

export const emptySolanaState = (): SolanaWalletState => ({ lamports: null, tokens: null, tipSlot: null, historyTruncated: false, lastSyncAt: null });

/**
 * `controlled_amount` is reported per stake address, and CIP-113 UTxOs owned by this
 * wallet's stake key sit at the shared programmable-logic-base script address carrying that
 * same stake credential, so their lovelace is part of the reported total. Consumers read the
 * field as spendable ADA (max-send, swap sizing, delegation), so the locked share comes off
 * here, at the single point the account enters the store, rather than at each of them.
 *
 * Only that share: lovelace locked under a payment-key owner
 * (programmableLockedLovelaceOutsideStake) was never in this total, and taking it off would
 * understate the balance.
 *
 * The wallet's own Gero listings are the same case: the listing script carries the seller's
 * stake key, so their deposits are in the total too, and `totalListedLockedLovelace()` (derived
 * from `listedListings`, never stored beside them) comes off with the CIP-113 share.
 *
 * So does the lovelace of outputs not yet proven to exist on chain (`unconfirmedFunds`): the
 * provider's total counts them, and they cannot be spent until they are proven.
 *
 * And so does the lovelace of every dApp-staked UTxO (`dappStakedLockedLovelace`), shown or not:
 * it sits at the staking script under this wallet's stake key.
 *
 * The total also counts the withdrawable rewards (`rewards`: the account's `withdrawable_amount`).
 * They sit in the reward account, in no UTxO, and only a withdrawal spends them, so they come off
 * too: a Max send or a swap sized with them asks for more than the inputs hold. They stay the
 * account's own `withdrawable_amount`, which the staking screens show beside this figure. Every
 * writer of the `account` row keeps the rewards in its total (WalletBg.setAccountInfo,
 * SyncService.reconcileControlledAmountFromUtxos), so the same chain state reads the same here.
 */
export function spendableControlledAmount(
  total: string | number | null | undefined,
  rewards?: string | number | null,
): string {
  if (total == null) return '0';
  try {
    const remaining = BigInt(total)
      - withdrawableRewards(rewards)
      - BigInt(walletStore.programmableLockedLovelace || '0')
      - totalListedLockedLovelace()
      - dappStakedLockedLovelace()
      - totalUnconfirmedLovelace();
    return (remaining > 0n ? remaining : 0n).toString();
  } catch {
    return String(total);
  }
}

/**
 * An account's withdrawable rewards in lovelace. Absent, malformed or negative reads as none:
 * the balance is then at most overstated by the rewards, never taken down by a bad value.
 */
export function withdrawableRewards(rewards: string | number | null | undefined): bigint {
  if (rewards == null || rewards === '') return 0n;
  try {
    const value = BigInt(rewards);
    return value > 0n ? value : 0n;
  } catch {
    return 0n;
  }
}

/**
 * The `account` row's total after an update that names the rewards but no total, or undefined
 * when the update is not one (it carries a total, or no rewards) or the row has no total to move.
 * The row's total is UTxOs plus rewards, so it moves by what the rewards moved; an update that
 * clears the total with an explicit null is left to clear it.
 */
export function totalAfterRewardsOnlyUpdate(
  stored: Pick<Partial<Account>, 'controlled_amount' | 'withdrawable_amount'> | null | undefined,
  update: Pick<Partial<Account>, 'controlled_amount' | 'withdrawable_amount'> | null | undefined,
): string | undefined {
  if (!stored || !update) return undefined;
  if (update.controlled_amount !== undefined || update.withdrawable_amount == null) return undefined;
  if (stored.controlled_amount == null) return undefined;
  try {
    const moved = BigInt(stored.controlled_amount)
      - withdrawableRewards(stored.withdrawable_amount)
      + withdrawableRewards(update.withdrawable_amount);
    return (moved > 0n ? moved : 0n).toString();
  } catch {
    return undefined;
  }
}

/**
 * All lovelace locked in this wallet's CIP-113 UTxOs, whichever key owns them: what the
 * locked-ADA holdings row shows. Unparseable stored values count as zero.
 */
export function totalProgrammableLockedLovelace(): bigint {
  let total = 0n;
  for (const value of [walletStore.programmableLockedLovelace, walletStore.programmableLockedLovelaceOutsideStake]) {
    try {
      total += BigInt(value || '0');
    } catch {
      // A malformed stored value reads as nothing locked rather than throwing.
    }
  }
  return total;
}

/**
 * True when this wallet holds lovelace locked in CIP-113 UTxOs.
 *
 * Exists so the empty-state gates don't each hand-roll a `BigInt()` parse: they run
 * inside render computeds, where a throw on a malformed stored value takes the whole
 * page down rather than mis-reporting one number.
 */
export function hasProgrammableLockedLovelace(): boolean {
  return totalProgrammableLockedLovelace() > 0n;
}

/**
 * Lovelace held by this wallet's own Gero listings (their deposits): the wallet's, not
 * Gero-spendable, and inside the provider's stake-level `controlled_amount`, which
 * spendableControlledAmount() takes it off. Derived from `listedListings` (`listedLovelace`), so it
 * cannot drift from them: the store keeps no second copy of it, in memory or in the small record
 * of chrome.storage. Every reader (the worker, and the pages once the bulk field is hydrated or
 * broadcast) sees the same listings and so the same total. A deposit that does not read counts as zero.
 */
export function totalListedLockedLovelace(): bigint {
  return listedLovelace(walletStore.listedListings ?? []);
}

/** Lovelace staked in dApps (`dappStaked`). A malformed value counts as zero. */
export function totalDappStakedLovelace(): bigint {
  let total = 0n;
  for (const holding of Object.values(walletStore.dappStaked ?? {})) {
    try {
      total += BigInt(holding?.lovelace || '0');
    } catch {
      // A malformed stored value reads as nothing staked rather than throwing.
    }
  }
  return total;
}

/**
 * Lovelace in every dApp-staked UTxO, shown or not (`dappStakedLockedLovelace`): what comes off the
 * spendable balance. A malformed value counts as zero.
 */
export function dappStakedLockedLovelace(): bigint {
  try {
    return BigInt(walletStore.dappStakedLockedLovelace || '0');
  } catch {
    return 0n;
  }
}

/** Lovelace in the outputs left out because their own transaction contradicts the report (`unconfirmedFunds`). A malformed value counts as zero. */
export function totalUnconfirmedLovelace(): bigint {
  try {
    return BigInt(walletStore.unconfirmedFunds?.lovelace || '0');
  } catch {
    return 0n;
  }
}

/** True when this wallet holds lovelace in its own Gero listings (see hasProgrammableLockedLovelace). */
export function hasListedLockedLovelace(): boolean {
  return totalListedLockedLovelace() > 0n;
}

/**
 * True when any of this wallet's lovelace is owned but locked away from spending: in CIP-113
 * UTxOs, in its own Gero listings, or in outputs still waiting for proof. What the empty-state gates ask, since `controlled_amount`
 * is spendable-only and a wallet whose ADA is all locked reads exactly '0' there.
 */
export function hasLockedLovelace(): boolean {
  return hasProgrammableLockedLovelace() || hasListedLockedLovelace()
    || totalDappStakedLovelace() > 0n || totalUnconfirmedLovelace() > 0n;
}

/** Re-derive `controlled_amount` from the provider total, tolerating repeated application. */
function withSpendableControlledAmount(account: Account | null): Account | null {
  if (!account) return account;
  const total = account.controlled_amount_total ?? account.controlled_amount;
  if (total == null) return account;
  return {
    ...account,
    controlled_amount: spendableControlledAmount(total, account.withdrawable_amount),
    controlled_amount_total: total,
  };
}

// Create observable state
export const walletStore = reactive<WalletStore>({
  loggedWallet: null,
  isLocked: false,
  isSyncing: false,  // true during first restore sync — prevents navigation to dashboard
  account: null,
  transactions: [],
  utxos: [],
  collateral: null,
  keys: null,
  tokens: {},
  collections: {},
  programmableTokens: {},
  programmableLockedLovelace: '0',
  programmableLockedLovelaceOutsideStake: '0',
  dappStaked: {},
  dappStakedLockedLovelace: '0',
  listedListings: [],
  unconfirmedFunds: { count: 0, lovelace: '0', units: [] },
  config: {
    tokenAllocationSort: {
      by: 'allocation',
      desc: true
    },
    hideScamTokens: false,
    hideUnverifiedTokens: false,
    hideBalances: false,
    stakingProView: false,
    currency: 'usd',
    locale: 'us',
    txAutoSubmit: true,
    websiteProtection: true,
    autoWithdrawRewards: false,
  },
  rewards: [],
  contacts: {},
  connectedDapps: [],
  // Bitcoin state
  bitcoinBalance: { available: BigInt(0), total: BigInt(0), locked: BigInt(0) },
  bitcoinHistoryTruncated: false,
  // Solana state
  solana: emptySolanaState(),
  solanaTransactions: [],
  solanaNfts: {},
  solanaAssets: [],
});

const STORE_NAME = 'walletStore';
const context = getContextType();

/** Every field that belongs to the logged wallet, emptied: what a wallet switch clears. */
function emptyWalletData(): Partial<WalletStore> {
  return {
    account: null,
    transactions: [],
    utxos: [],
    collateral: null,
    keys: null,
    tokens: {},
    collections: {},
    programmableTokens: {},
    programmableLockedLovelace: '0',
    programmableLockedLovelaceOutsideStake: '0',
    dappStaked: {},
    dappStakedLockedLovelace: '0',
    listedListings: [],
    unconfirmedFunds: { count: 0, lovelace: '0', units: [] },
    rewards: [],
    contacts: {},
    connectedDapps: [],
    bitcoinBalance: { available: BigInt(0), total: BigInt(0), locked: BigInt(0) },
    bitcoinHistoryTruncated: false,
    solana: emptySolanaState(),
    solanaTransactions: [],
    solanaNfts: {},
    solanaAssets: [],
  };
}

/**
 * Another chain's fields. A Cardano wallet never fills them, so on its resumed login they can only hold
 * what the chrome.storage.local record says, which a content script can write (resumeRestoredWallet).
 */
const OTHER_CHAIN_FIELDS = [
  'bitcoinBalance', 'bitcoinHistoryTruncated', 'solana', 'solanaTransactions', 'solanaNfts', 'solanaAssets',
] as const satisfies readonly (keyof WalletStore)[];

/** The fields only a UTxO set fills (WalletBg.applyUtxos): spendable outputs and what is derived from them. */
const UTXO_HOLDING_FIELDS = [
  'utxos', 'collateral', 'tokens', 'collections', 'unconfirmedFunds',
  'programmableTokens', 'programmableLockedLovelace', 'programmableLockedLovelaceOutsideStake',
  'dappStaked', 'dappStakedLockedLovelace', 'listedListings',
] as const satisfies readonly (keyof WalletStore)[];

function walletIdOf(wallet: unknown): string | null {
  const id = (wallet as { id?: unknown } | null | undefined)?.id;
  return id == null ? null : String(id);
}

/**
 * Persisted to IndexedDB, not chrome.storage (see storeCache.ts). These are the
 * multi-MB fields. Everything else stays in the small `walletStore` record that
 * new contexts read at boot.
 */
const BULK_FIELDS: (keyof WalletStore)[] = [
  'transactions', 'utxos', 'tokens', 'collections', 'programmableTokens', 'dappStaked', 'dappStakedLockedLovelace', 'listedListings', 'rewards', 'keys',
  'solanaTransactions', 'solanaNfts', 'solanaAssets',
];
// Quote the fixed field names once. Only values produced by JSON.stringify
// are ever appended to these keys.
const bulkKeys = new Map<string, string>(BULK_FIELDS.map(field => [field, JSON.stringify(field) + ':']));
/**
 * Fingerprint of each bulk field's JSON as last broadcast. Every open page holds that value: it heard
 * the broadcast, or subscribed after it and was sent the worker's state then. A setter that writes the
 * same content again (a new block re-deriving unchanged tokens, the transaction list read again) is
 * then not sent: for a large wallet each such field is megabytes parsed on every page.
 * null means a setter ran without a listener. Defer comparison to the next snapshot.
 */
const lastBroadcast = new Map<string, string | null>();

/**
 * What the compact chrome.storage.local record may hold. Content scripts can read and
 * rewrite it (privateStore.ts), so the logged wallet's encrypted keys and the config's
 * secret rows stay out of it: the pages get them over the store-sync port.
 */
function redactForStorage(field: string, value: unknown): unknown {
  if (field === 'loggedWallet') return redactWalletRecord(value);
  if (field === 'config') return redactWalletConfig(value);
  return value;
}

const persister = new StorePersister(walletStore as unknown as Record<string, unknown>, {
  storeName: STORE_NAME,
  bulkFields: BULK_FIELDS,
  replacer: serializeValue,
  // Who is logged in, and whether the wallet is locked, must survive a worker that
  // dies right after the change.
  immediateFields: ['loggedWallet', 'isLocked'],
  redact: redactForStorage,
  // The worker logs in, and answers dApps, from these. A content script can rewrite
  // the chrome.storage copy, so every context reads the extension's own copy instead.
  trustedFields: ['loggedWallet', 'isLocked'],
  // Bulk data is tagged with its wallet so it can never hydrate into another wallet's session.
  scope: (state) => {
    const id = (state['loggedWallet'] as { id?: unknown } | null)?.id;
    return id == null ? null : String(id);
  },
});

let hydration: Promise<void> | null = null;

// Initialize messaging based on context
if (context === 'browser') {
  // Fields the port has delivered: fresher than anything hydration reads back.
  const deliveredFields = new Set<string>();

  // Browser context: Subscribe to updates from background. The worker's snapshot names the bulk
  // fields whose cached copy is its current value instead of sending them (bulkRefs): they come from
  // the cache this page hydrates from, and only a field the cache cannot give at that fingerprint is
  // asked for over the port.
  const onRefs = (refs: Record<string, string>) => {
    void persister.adoptBulkRefs(refs, hydration ?? undefined).then((missing) => {
      if (missing.length > 0) storeMessaging.fetchFields(STORE_NAME, missing);
    });
  };
  storeMessaging.subscribe(STORE_NAME, (updates: Partial<WalletStore>) => {
    // A page that missed a wallet switch (its port was down) learns of it from the next snapshot, whose
    // bulk fields may follow by reference, read from the cache later (onRefs). Until then nothing of the
    // previous wallet may be shown beside the new one, so its data is emptied first, as the worker's
    // own switch does. A live switch has already sent the emptied fields before the new wallet.
    if ('loggedWallet' in updates) {
      const shown = walletIdOf(walletStore.loggedWallet);
      if (shown !== null && shown !== walletIdOf(updates.loggedWallet)) {
        const emptied = emptyWalletData() as Record<string, unknown>;
        for (const field of Object.keys(emptied)) {
          if (!(field in updates)) (walletStore as unknown as Record<string, unknown>)[field] = emptied[field];
        }
      }
    }
    // Apply updates to the observable state
    Object.keys(updates).forEach(key => {
      if (key in walletStore) {
        deliveredFields.add(key);
        persister.noteDelivered(key);
        (walletStore as unknown as Record<string, unknown>)[key] = updates[key as keyof WalletStore];
      }
    });
  }, { onRefs });

  // Initial hydration from persisted state (fallback for initial state)
  hydration = persister.hydrate({ skip: deliveredFields }).then((stored) => {
    // Initialize price service if wallet is logged in
    const hydratedWallet = stored?.['loggedWallet'] as WalletStore['loggedWallet'];
    if (hydratedWallet && (hydratedWallet.chain === 'Cardano' || hydratedWallet.chain === 'Bitcoin')) {
      priceService.initialize(hydratedWallet.chain).catch(error => {
        console.error('Failed to initialize price service on hydration:', error);
      });
    }
  });
}

if (context === 'background') {
  // Start at once, not when background.ts reaches hydrateWalletStore() after
  // loadWallets(): message handlers (LOCK from the dashboard can wake the worker) run
  // before then, and until hydration has read the stored record the persister holds
  // their writes back rather than replace it with the store's defaults. The worker owns
  // the data, so it also moves a record in the old format out of chrome.storage.
  //
  // The connected-dApp list decides which origins the dApp handlers answer. The worker
  // never takes it from chrome.storage, which a content script can write: it reads the
  // wallet's database, as ConnectedDappsLoader does after login.
  hydration = persister.hydrate({ migrate: true, skip: new Set(['connectedDapps']) })
    .then(() => {
      reviveHydratedListings();
      noteRestoredAsBroadcast();
      return restoreConnectedDapps();
    });
  backgroundStoreMessaging.registerBulkSnapshot(STORE_NAME, pageSnapshot, hydration, (fields) => {
    const values: Record<string, unknown> = {};
    for (const field of fields) {
      if (bulkKeys.has(field)) values[field] = (walletStore as unknown as Record<string, unknown>)[field];
    }
    return values;
  }, serializeValue);
}

/**
 * What a page that subscribes is sent: every small field, and each bulk field either by value or,
 * when the store cache holds exactly the worker's current value, by the fingerprint of that copy.
 * The page hydrates from the same cache, so the multi-MB fields (transactions, UTxOs, tokens, NFT
 * collections) are not serialized here and parsed there a second time.
 */
function pageSnapshot(): StoreSnapshot {
  const refs = persister.bulkRefs();
  const updates: Record<string, unknown> = {};
  const encoded: string[] = [];
  for (const [field, value] of Object.entries(walletStore)) {
    if (field in refs) {
      lastBroadcast.set(field, contentFingerprint(refs[field]));
      continue;
    }
    const key = bulkKeys.get(field);
    if (!key || lastBroadcast.get(field) !== null) {
      updates[field] = value;
      continue;
    }
    // Nobody was listening when this field changed. If the next page arrives
    // before persistence runs, compare once and reuse the JSON on a cache miss.
    const json = JSON.stringify(value, serializeValue);
    if (json === undefined) continue;
    const fp = jsonFingerprint(json);
    const cached = persister.matchingBulkRef(field, fp);
    if (cached) refs[field] = cached;
    else encoded.push(key + json);
    lastBroadcast.set(field, fp);
  }
  return { updates, refs, encoded };
}

/**
 * What the worker restored from the cache counts as sent: no page has heard this worker yet, and each
 * page that subscribes is sent its state (these fields by reference, see pageSnapshot). So when login
 * reads the same data back from the wallet's database, it is not sent to every page again. A field a
 * setter already broadcast, or one whose cached copy is not the store's value, keeps what it has.
 */
function noteRestoredAsBroadcast(): void {
  for (const [field, fp] of Object.entries(persister.bulkRefs())) {
    if (!lastBroadcast.has(field)) lastBroadcast.set(field, contentFingerprint(fp));
  }
}

/**
 * The wallet's own market listings as hydration left them: their bigint fields (`datum.price`,
 * each royalty's `lovelace`) were stored as decimal strings (serializeValue). The worker's own
 * readers (the market verifiers, the signing guard) compare and price with bigints, and until
 * login publishes the listings again nothing else would restore them, so they are revived here,
 * before the worker answers anything. UI contexts keep the strings and read them through
 * `reviveOwnListings`. Idempotent: an entry that already holds bigints is unchanged.
 */
function reviveHydratedListings(): void {
  if (walletStore.listedListings.length === 0) return;
  walletStore.listedListings = reviveOwnListings(walletStore.listedListings);
}

/** The logged wallet's connected dApps from its database, unless a setter got there first. */
async function restoreConnectedDapps(): Promise<void> {
  const walletId = (walletStore.loggedWallet as { id?: unknown } | null)?.id;
  if (typeof walletId !== 'number') return;
  const before = walletStore.connectedDapps;
  try {
    const rows = await getConnectedDapps(walletId);
    if (walletStore.connectedDapps === before && walletStore.loggedWallet?.id === walletId) {
      walletStore.connectedDapps = rows;
      // Also replaces the chrome.storage copy the pages paint from.
      broadcastFromBackground({ connectedDapps: rows });
    }
  } catch (error) {
    // Stays empty (nothing connected) until the loader runs at login: fails closed.
    console.warn('Could not read connected dApps at startup:', error);
  }
}

// Promise-based storage hydration for backward compatibility. One read per context:
// the options page and the worker await the same hydration the module started above.
export const hydrateWalletStore = (): Promise<void> => {
  if (!hydration) hydration = persister.hydrate().then(() => undefined);
  return hydration;
};

/** Write any pending walletStore persistence now (worker only; resolves once attempted). */
export const flushWalletStorePersistence = (): Promise<void> => persister.flush();

// Serializer function for complex data types
export function serializeValue(key: string, value: unknown): unknown {
  if (typeof value === 'bigint') {
    return value.toString();
  } else if (value instanceof Map) {
    return Array.from(value.entries()).reduce((obj, [key, value]) => {
      obj[key] = value;
      return obj;
    }, {});
  } else if (value instanceof Set) {
    return Array.from(value);
  } else {
    return value;
  }
}

/**
 * Broadcast updates from background context
 */
function broadcastFromBackground(updates: Partial<WalletStore>) {
  if (context !== 'background') return;
  if (!backgroundStoreMessaging.hasConnections()) {
    const fields = Object.keys(updates);
    for (const field of fields) if (bulkKeys.has(field)) lastBroadcast.set(field, null);
    persister.markDirty(fields);
    return;
  }

  const changed: string[] = [];
  const small: Record<string, unknown> = {};
  const encoded: string[] = [];
  for (const [field, value] of Object.entries(updates)) {
    const key = bulkKeys.get(field);
    if (!key || value === undefined) {
      changed.push(field);
      if (value !== undefined) small[field] = value;
      continue;
    }
    const json = JSON.stringify(value, serializeValue);
    if (json === undefined) {
      changed.push(field);
      continue;
    }
    const fp = jsonFingerprint(json);
    if (!persister.adoptIfCached(field, fp)) changed.push(field);
    if (lastBroadcast.get(field) === fp) continue;
    lastBroadcast.set(field, fp);
    encoded.push(key + json);
  }
  if (changed.length) persister.markDirty(changed);
  if (encoded.length || Object.keys(small).length) {
    backgroundStoreMessaging.broadcastUpdate(STORE_NAME, small, serializeValue, encoded);
  }
}

export default {
  setSyncing(isSyncing: boolean) {
    walletStore.isSyncing = isSyncing;
    broadcastFromBackground({ isSyncing });
  },

  setLoggedWallet(loggedWallet: WalletStore['loggedWallet']) {
    const prevAddress = walletStore.loggedWallet?.baseAddress;
    const newAddress = loggedWallet?.baseAddress;
    const accountChanged = walletStore.loggedWallet?.id !== loggedWallet?.id || prevAddress !== newAddress;
    walletStore.loggedWallet = loggedWallet;
    broadcastFromBackground({ loggedWallet });

    // Notify every tab's content script that the active wallet address
    // changed, so the Bring SDK (listening for `gero:login` / `gero:logout`)
    // can refresh its cached walletAddress and trigger a fresh cashback token
    // fetch. Without this, tabs loaded before login keep Bring's cache at
    // null and cashback tokens are generated with walletAddress=null.
    // Fires on login (null → addr), logout (addr → null), and wallet switch
    // (addrA → addrB), but not on repeated sets with the same address.
    if (typeof chrome !== 'undefined' && chrome.tabs?.query && prevAddress !== newAddress) {
      chrome.tabs.query({}, (tabs) => {
        for (const tab of tabs) {
          if (typeof tab.id !== 'number') continue;
          chrome.tabs.sendMessage(
            tab.id,
            { action: 'geroLoggedWalletChanged', loggedIn: !!newAddress },
            // Swallow "Receiving end does not exist" — many tabs have no content script
            () => void chrome.runtime.lastError,
          );
        }
      });
    }

    // Tell Gero's Solana wallet in every tab that the account may have changed (Wallet Standard
    // `change`). The message carries nothing: a connected page re-reads its account with a silent
    // connect, which only answers a site connected to the new account (injectSolana.ts).
    if (typeof chrome !== 'undefined' && chrome.tabs?.query && accountChanged) {
      chrome.tabs.query({}, (tabs) => {
        for (const tab of tabs) {
          if (typeof tab.id !== 'number') continue;
          chrome.tabs.sendMessage(
            tab.id,
            { target: TARGET, sender: SENDER.extension, event: SOLANA_ACCOUNT_SIGNAL },
            () => void chrome.runtime.lastError,
          );
        }
      });
    }

    // Initialize price service when wallet is set (chain-aware)
    if (loggedWallet && (loggedWallet.chain === 'Cardano' || loggedWallet.chain === 'Bitcoin')) {
      priceService.initialize(loggedWallet.chain).catch(error => {
        console.error('Failed to initialize price service:', error);
      });
    }
  },

  setLocked(isLocked: boolean) {
    walletStore.isLocked = isLocked;
    broadcastFromBackground({ isLocked });
  },

  setAccount(account: Account | null) {
    const adjusted = withSpendableControlledAmount(account);
    walletStore.account = adjusted;
    broadcastFromBackground({ account: adjusted });
  },

  setTransactions(transactions: WalletStore['transactions']) {
    walletStore.transactions = transactions;
    broadcastFromBackground({ transactions });
  },

  setBitcoinHistoryTruncated(bitcoinHistoryTruncated: boolean) {
    if (walletStore.bitcoinHistoryTruncated === bitcoinHistoryTruncated) return;
    walletStore.bitcoinHistoryTruncated = bitcoinHistoryTruncated;
    broadcastFromBackground({ bitcoinHistoryTruncated });
  },

  /** Solana history, deduped and newest first (see mergeSolanaTransactions). */
  setSolanaTransactions(solanaTransactions: SolanaTransaction[]) {
    walletStore.solanaTransactions = solanaTransactions;
    broadcastFromBackground({ solanaTransactions });
  },

  /** The account's compressed and Core NFTs (sync.service `syncSolanaAssets`). */
  setSolanaAssets(solanaAssets: SolanaNft[]) {
    walletStore.solanaAssets = solanaAssets;
    broadcastFromBackground({ solanaAssets });
  },

  /** The held Solana NFTs' metadata (sync.service `syncSolanaNfts`). */
  setSolanaNfts(solanaNfts: Record<string, SolanaNft | false>) {
    walletStore.solanaNfts = solanaNfts;
    broadcastFromBackground({ solanaNfts });
  },

  /** Merges what Gero Sync reported into the Solana snapshot; fields not given keep their value. */
  setSolanaState(update: Partial<SolanaWalletState>) {
    const solana = { ...(walletStore.solana ?? emptySolanaState()), ...update };
    walletStore.solana = solana;
    broadcastFromBackground({ solana });
  },

  async setUtxos(utxos: Cardano.Utxo[] | IUnifiedUtxo[]) {
    if (utxos && utxos.length > 0) {
      // Determine if these are Cardano UTXOs by checking structure
      const isCardanoUtxos = Array.isArray(utxos[0]) && utxos[0].length === 2;

      if (isCardanoUtxos) {
        // Cardano UTXO handling (existing logic)
        const cardanoUtxos = utxos as Cardano.Utxo[];
        const collateralCandidates: Cardano.Utxo[] = cardanoUtxos.filter((utxo: Cardano.Utxo) => {
          const assetsSize = utxo[1].value.assets?.size || 0;
          return assetsSize === 0 && Number(utxo[1].value.coins.toString()) >= 5000000 && Number(utxo[1].value.coins.toString()) <= 20000000
        }).sort((a, b) => {
          return Number(a[1].value.coins.toString()) - Number(b[1].value.coins.toString())
        })
        if (collateralCandidates && collateralCandidates.length > 0 && cardanoUtxos.length > 1) {
          this.setCollateral(collateralCandidates[0])
        } else if (walletStore.collateral) {
          this.setCollateral(null)
        }
      } else {
        // Bitcoin UTXO handling - calculate and store balance
        const bitcoinUtxos = utxos as IUnifiedUtxo[];
        const { calculateBitcoinBalance } = await import('@/chains/bitcoin/bitcoinUtxoManager');
        const balance = calculateBitcoinBalance(bitcoinUtxos);
        walletStore.bitcoinBalance = balance;
        broadcastFromBackground({ bitcoinBalance: balance });
      }
    } else if (walletStore.bitcoinBalance?.total) {
      // The last Bitcoin coin was spent. Only Bitcoin wallets ever have this balance.
      const balance: IBalance = { available: 0n, total: 0n, locked: 0n };
      walletStore.bitcoinBalance = balance;
      broadcastFromBackground({ bitcoinBalance: balance });
    }
    walletStore.utxos = utxos;
    broadcastFromBackground({ utxos });
  },

  setCollateral(collateral: Cardano.Utxo | null) {
    walletStore.collateral = collateral;
    broadcastFromBackground({ collateral });
  },

  setKeys(keys: Keys | null) {
    walletStore.keys = keys;
    broadcastFromBackground({ keys });
  },

  setTokens(tokens: {}) {
    walletStore.tokens = tokens;
    broadcastFromBackground({ tokens });
  },

  setCollections(collections: {}) {
    walletStore.collections = collections;
    broadcastFromBackground({ collections });
  },

  // Kept out of `tokens` on purpose: the send pickers read `tokens`, so these can only
  // appear where a surface has explicitly opted in to showing locked holdings.
  setProgrammableTokens(
    programmableTokens: {},
    programmableLockedLovelace = '0',
    programmableLockedLovelaceOutsideStake = '0',
  ) {
    walletStore.programmableTokens = programmableTokens;
    walletStore.programmableLockedLovelace = programmableLockedLovelace;
    walletStore.programmableLockedLovelaceOutsideStake = programmableLockedLovelaceOutsideStake;
    broadcastFromBackground({ programmableTokens, programmableLockedLovelace, programmableLockedLovelaceOutsideStake });
    // A SYNC push carries the account and the UTxOs together, so the account can land
    // before this partition is known. Re-derive it against the stake-owned share just set.
    this.setAccount(walletStore.account);
  },

  /**
   * dApp-staked holdings (display only) and the lovelace of every dApp-staked UTxO, shown or not
   * (netted from the spendable balance; defaults to the shown sum). Re-derives the account like
   * setProgrammableTokens.
   */
  setDappStaked(dappStaked: DappStakedHoldings, lockedLovelace?: string) {
    walletStore.dappStaked = dappStaked;
    walletStore.dappStakedLockedLovelace = lockedLovelace ?? totalDappStakedLovelace().toString();
    broadcastFromBackground({ dappStaked, dappStakedLockedLovelace: walletStore.dappStakedLockedLovelace });
    this.setAccount(walletStore.account);
  },

  /**
   * The wallet's own Gero listings; the lovelace they hold is derived from them
   * (`totalListedLockedLovelace`). Kept out of `utxos` and `tokens` for the same reason as the
   * programmable tokens: only a surface that opts in sees them. A listing's output is immutable,
   * so the same refs mean the same listings and nothing is written or broadcast for a repeat.
   */
  setListedListings(listedListings: OwnListing[]) {
    // The same refs mean the same listings, unless the held copy still has its bigints as
    // strings (a copy read back from storage): then it is replaced, so no reader sees them.
    const unchanged = walletStore.listedListings.length === listedListings.length
      && listedListings.every((listing, i) => walletStore.listedListings[i]?.ref === listing.ref
        && typeof walletStore.listedListings[i].datum?.price === 'bigint');
    if (unchanged) return;
    walletStore.listedListings = listedListings;
    broadcastFromBackground({ listedListings });
    // The account can land before the listings are known (one SYNC push carries both).
    // Re-derive it against the share just set.
    this.setAccount(walletStore.account);
  },

  /** Outputs still waiting for proof (utxoProofGate.ts). Re-derives the spendable account. */
  setUnconfirmedFunds(unconfirmedFunds: UnconfirmedFunds) {
    // Both are built by unconfirmedFundsOf(), so equal values have equal JSON (same key order).
    const held = walletStore.unconfirmedFunds;
    if (held && JSON.stringify(held) === JSON.stringify(unconfirmedFunds)) return;
    walletStore.unconfirmedFunds = unconfirmedFunds;
    broadcastFromBackground({ unconfirmedFunds });
    this.setAccount(walletStore.account);
  },

  setConfig(config: {}) {
    walletStore.config = config;
    broadcastFromBackground({ config });
  },

  setRewards(rewards: WalletStore['rewards']) {
    walletStore.rewards = rewards;
    broadcastFromBackground({ rewards });
  },

  getTxAutoSubmit(state) {
    if (state?.config && 'txAutoSubmit' in state.config) {
      return state.config.txAutoSubmit
    }
    return true
  },

  hasBackup(): boolean {
    return 'backup' in walletStore.config;
  },

  getBackup(): boolean {
    if (walletStore.config && this.hasBackup()) {
      return walletStore.config.backup
    }
    return true
  },

  setContacts(contacts: Record<string, Contact>) {
    walletStore.contacts = contacts;
    broadcastFromBackground({ contacts });
  },

  /** Resolves once the `backup` row is written, so a reader of the wallet DB (the worker) sees it. */
  async setBackup(value: boolean): Promise<void> {
    if (walletStore.config && walletStore.loggedWallet) {
      walletStore.config.backup = value;
      broadcastFromBackground({ config: walletStore.config });
      await setWalletConfiguration(walletStore.loggedWallet.id, 'backup', value);
    }
  },

  setHideScamTokens(value: boolean) {
    if (walletStore.config && walletStore.loggedWallet) {
      walletStore.config.hideScamTokens = value;
      broadcastFromBackground({ config: walletStore.config });
      setWalletConfiguration(walletStore.loggedWallet.id, 'hideScamTokens', value);
    }
  },

  setHideBalances(value: boolean) {
    if (walletStore.config && walletStore.loggedWallet) {
      walletStore.config.hideBalances = value;
      broadcastFromBackground({ config: walletStore.config });
      setWalletConfiguration(walletStore.loggedWallet.id, 'hideBalances', value);
    }
  },

  setHideUnverifiedTokens(value: boolean) {
    if (walletStore.config && walletStore.loggedWallet) {
      walletStore.config.hideUnverifiedTokens = value;
      broadcastFromBackground({ config: walletStore.config });
      setWalletConfiguration(walletStore.loggedWallet.id, 'hideUnverifiedTokens', value);
    }
  },

  async setExplorer(value: string) {
    if (walletStore.config && walletStore.loggedWallet) {
      // Replace rather than add the key in place: a new property on the
      // observable config would not be reactive until ConfigLoader re-delivers.
      walletStore.config = { ...walletStore.config, [EXPLORER_CONFIG_KEY]: value };
      broadcastFromBackground({ config: walletStore.config });
      await setWalletConfiguration(walletStore.loggedWallet.id, EXPLORER_CONFIG_KEY, value);
    }
  },

  async setLocale(value: string) {
    // CRITICAL: Only save to geroStore (global preference, persists across login/logout)
    // DO NOT save to wallet-specific config to avoid duplicate liveQuery triggers
    const { default: GeroStore } = await import('@/stores/geroStore');
    await GeroStore.setLocale(value);
  },

  setWebsiteProtection(value: boolean) {
    if (walletStore.config && walletStore.loggedWallet) {
      walletStore.config.websiteProtection = value;
      broadcastFromBackground({ config: walletStore.config });
      setWalletConfiguration(walletStore.loggedWallet.id, 'websiteProtection', value);
    }
  },

  setConnectedDapps(connectedDapps: WalletStore['connectedDapps']) {
    walletStore.connectedDapps = connectedDapps;
    broadcastFromBackground({ connectedDapps });
  },

  async addConnectedDapp(walletId: number, domain: string) {
    try {
      // Use the database function to add the dapp
      const domainObject = await addConnectedDapp(walletId, domain);

      if (domainObject) {
        // Update store immediately for instant UI feedback
        const updatedDapps = [...walletStore.connectedDapps, domainObject];
        walletStore.connectedDapps = updatedDapps;
        broadcastFromBackground({ connectedDapps: updatedDapps });
      }
    } catch (err) {
      console.error(`Failed to add connected dapp in walletStore: ${err}`);
    }
  },

  disconnectDapp(walletId: number, id: string) {
    // Update UI immediately for instant feedback
    const updatedDapps = walletStore.connectedDapps.filter(dapp => dapp.id !== id);
    walletStore.connectedDapps = updatedDapps;
    broadcastFromBackground({ connectedDapps: updatedDapps });

    // Remove from database - the loadConnectedDapps() subscription will sync
    // but won't cause UI flickering since we already updated the store
    removeDapp(walletId, id);
  },

  isWhitelisted(origin: string): boolean {
    if (!walletStore.connectedDapps || !Array.isArray(walletStore.connectedDapps)) return false;
    const whitelisted = walletStore.connectedDapps as WhitelistedEntry[]
    return whitelisted.some(el => el.domain && matchesDappWhitelistEntry(origin, String(el.domain)));
  },

  logout() {
    // Disconnect price service
    priceService.disconnect();

    // Clear all data at once
    const clearedState: Partial<WalletStore> = {
      loggedWallet: null,
      isLocked: false,  // Reset locked state on logout
      isSyncing: false,
      account: null,
      transactions: [],
      contacts: {},
      utxos: [],
      collateral: null,
      keys: null,
      tokens: {},
      collections: {},
      programmableTokens: {},
      programmableLockedLovelace: '0',
      programmableLockedLovelaceOutsideStake: '0',
      dappStaked: {},
      dappStakedLockedLovelace: '0',
      listedListings: [],
      unconfirmedFunds: { count: 0, lovelace: '0', units: [] },
      config: {},
      rewards: [],
      connectedDapps: [],
      bitcoinBalance: { available: BigInt(0), total: BigInt(0), locked: BigInt(0) },
      bitcoinHistoryTruncated: false,
      solana: emptySolanaState(),
      solanaTransactions: [],
      solanaNfts: {},
      solanaAssets: [],
    };

    // Apply to local state
    Object.assign(walletStore, clearedState);

    // Broadcast all changes at once
    broadcastFromBackground(clearedState);

    // Clear wallet-specific alarms only (keep system alarms like auto-lock-check)
    clearWalletSpecificAlarms();
  },

  /**
   * Login of the Cardano wallet this store was restored for, when the worker starts again: what
   * clearForWalletSwitch does besides emptying the wallet's data, which stays. That data is this
   * wallet's (bulk fields are restored only under its id), and login replaces every field from the
   * wallet's database (a loader that finds nothing empties its fields: loadCachedUtxos); emptying it
   * first sent every open page an empty wallet and then the whole wallet again. Other chains' fields
   * are still emptied: a Cardano wallet never fills them. walletManager decides when this applies
   * (keepsRestoredWallet).
   */
  resumeRestoredWallet() {
    priceService.disconnect();
    clearWalletSpecificAlarms();
    // Only what is not empty already, so a restart with nothing planted sends nothing.
    const empty = emptyWalletData();
    const json = (value: unknown) => JSON.stringify(value, serializeValue);
    const otherChains = Object.fromEntries(OTHER_CHAIN_FIELDS
      .filter((field) => json(walletStore[field]) !== json(empty[field]))
      .map((field) => [field, empty[field]])) as Partial<WalletStore>;
    if (Object.keys(otherChains).length > 0) {
      Object.assign(walletStore, otherChains);
      broadcastFromBackground(otherChains);
    }
    LoadingState.setLoadingTxs(false);
  },

  /**
   * Empty what only a UTxO set fills, for a login whose wallet database gives no complete set
   * (WalletBg.loadCachedUtxos). A resumed login keeps what the worker restored, and that must not
   * outlive the set it came from: the previous worker's outputs, or small fields read back from
   * chrome.storage.local, which a content script can write.
   */
  clearUtxoHoldings() {
    const empty = emptyWalletData();
    const cleared = Object.fromEntries(UTXO_HOLDING_FIELDS.map((field) => [field, empty[field]])) as Partial<WalletStore>;
    Object.assign(walletStore, cleared);
    broadcastFromBackground(cleared);
  },

  clearForWalletSwitch() {
    // Reconnect price service for the new wallet context
    priceService.disconnect();

    // CRITICAL: Clear wallet-specific alarms only (keep system alarms like auto-lock-check)
    clearWalletSpecificAlarms();

    // Clear all wallet-specific data immediately during wallet switching
    // This prevents cross-wallet data contamination
    const clearedState = emptyWalletData();

    // Apply to a local state
    Object.assign(walletStore, clearedState);

    // Clear loading state
    LoadingState.setLoadingTxs(false);

    // Open UI surfaces must clear immediately too: the next wallet's identity
    // can arrive before its asynchronous balances/history. Never show the old
    // wallet's data while waiting for those later updates.
    broadcastFromBackground(clearedState);
  },

  // Expose the observable state
  state: walletStore,

  // Utility method to get the current state snapshot
  getSnapshot(): WalletStore {
    return { ...walletStore };
  },

  // Utility method to check if a wallet is logged in
  isLoggedIn(): boolean {
    return walletStore.loggedWallet !== null;
  },

  // Utility method to get current wallet ID
  getWalletId(): number | null {
    return walletStore.loggedWallet?.id || null;
  }
};
