import { captureMidnightSigningSession } from '@/chains/midnight/midnightSigningSession';
import {
  dappStakedLockedLovelace,
  dappStakedPositions,
  reduceDappStaked,
  isStakedUnit,
  type DappStakedHoldings,
} from './dappStaked';
import { DappStakedPoolGate, type DappStakedPoolGateDeps, type PoolGateRecord } from './dappStakedPoolGate';
import type { DappStakingDeployment } from '@/utils/dappStakingDeployments';
import type Dexie from 'dexie';
import { Api } from '@/api/api';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import {
  MAX_MESSAGE_BYTES, addressOutputScript, outputScriptFor, signBip137, signBip322Simple, signBitcoinMessage, signingFormatFor,
} from '@/chains/bitcoin/bitcoinMessage';
import { BITCOIN_MESSAGE_ADDRESS_NOT_OWNED, CIP113_SIGN_REFUSAL_MESSAGE, MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE, NFT_MARKET_SIGN_REFUSAL_MESSAGE } from '@/chrome/config';
import {
  describeSubmitFailure,
  isUnexpectedSubmitResponseError,
  unexpectedSubmitResponseError,
} from '@/chrome/submitErrors';
import { fromAxiosSubmit, isRoutedSubmitError, routedSubmitError, submitCardanoTx } from '@/chrome/submitRouter';
import networks from '@/utils/networks';
import { readCip113Registry } from '@/chrome/cip113Registry';
import { consumeCip113SignAllowance, hasCip113SignAllowance } from '@/chrome/cip113Allowance';
import {
  DROP_CLAIM_EXPIRED_MESSAGE,
  DROP_CLAIM_SIGN_REFUSAL_MESSAGE,
  consumeDropClaimSigning,
  isPreparedDropClaim,
  peekDropClaimSigning,
  spendsExactlyVerifiedInputs,
} from '@/chrome/dropClaimSigning';
import { getBlockchainDb } from '@/db';
import {
  Blockchain,
  HARDENED,
  BIP44_SCAN_SIZE,
  ChainDerivations,
  CoinTypes,
  ERROR,
  Key,
  Keys,
  Provider,
  Wallet,
  Tip,
  WalletType,
  WalletTypePurpose,
} from '@/models/types';
import { mergeTxRecord } from '@/chrome/txRecordMerge';
import {
  addrToSignWith,
  classifyUtxoAddress,
  convertTransactionsForStorage,
  getAddress,
  getCcColdKey,
  getCcHotKey,
  getCip105DrepId,
  getCip129DrepId,
  getDrepKey,
  getPaymentKeyExternal,
  getPaymentKeyInternal,
  getRewardAddress,
  getStakeKey,
  hdPathToArray,
  keyHashFromAddress,
  submitTx as submitTxFn,
  toStakeAddress,
  type LegacyTxRecord,
  type TransactionConfirmation,
} from '@/chrome/serialization';
import { readCachedUtxoRows, serializeUtxoRows, type CachedUtxoPartition, type CachedUtxoRow } from '@/chrome/utxoCache';
import {
  ownListingIdentity,
  verifyOwnListing,
  type OwnListing,
  type OwnListingIdentity,
  type OwnListingRejection,
} from '@/chrome/nftMarket/ownListings';
import { findMarketTouch } from '@/chrome/nftMarket/marketGuard';
import { consumeMarketAuthorization, hasMarketAuthorization } from '@/chrome/nftMarket/marketAllowance';
import { SecretPurpose, decrypt, decryptPrivateKey, encryptWithPassword, isLegacyNestedKey } from '@/shared/utils/crypto';
import { refreshEnvelopeV2Flag } from '@/shared/utils/envelopeV2Flag';
import { migrateWalletSecrets, upgradeLegacyTextSecrets } from '@/chrome/secretMigration';
import type { IUnifiedUtxo } from '@/chains/common/interfaces';
import type { BitcoinUtxo } from '@/api/bitcoin-api';
import {
  DEFAULT_BITCOIN_GAP_LIMIT,
  deriveBitcoinAddress,
  deriveBitcoinAddressSetFromXpubs,
  type BitcoinAddressSet,
  type BitcoinAddressTypeName,
  type BitcoinDerivationInfo,
} from '@/chains/bitcoin/bitcoinKeyManager';
import {
  BITCOIN_WATCHED_TYPE_COUNT,
  DEFAULT_BITCOIN_WATCH_DEPTH,
  bitcoinWatchDepthGrew,
  parseBitcoinWatchDepth,
  usedBitcoinDerivations,
  type BitcoinWatchDepth,
} from '@/chains/bitcoin/bitcoinWatchDepth';
import WalletStore, { spendableControlledAmount, totalAfterRewardsOnlyUpdate, type Account } from '@/stores/walletStore';
import { getPrivate, setPrivate } from '@/utils/privateStore';
import { backendSource, historySource } from '@/shared/utils/provenInputs';
import { UtxoProofGate, proofRetryDelayMs, unconfirmedFundsOf } from '@/chrome/utxoProofGate';
import NetworkStore, { isBitcoinTip } from '@/stores/networkStore';
import {
  analyzeTransactionForSignatures,
  cip68Label,
  findCollectionDescription,
  findCollectionName,
  longestCommonStartingSubstring,
  resolveAsset,
} from '@/shared/utils/resolver';
import { carriesSigningCreds, isMarkedToFail, paymentKeyHash } from '@/shared/utils/keyCreds';
import { assertNoVaultSignature } from '@/shared/utils/vaultSignGuard';
import { getDb, setWalletConfiguration } from '@/db/wallet-db';
import MusicStore from '@/stores/musicStore';
import SyncService from '@/services/sync.service';
import { LoaderFactory } from '@/db/loaders';
import { Buffer } from 'buffer';
import { deserializeCardanoJsSdkTx } from '@/chrome/cardanoJsSdkCbor';
import {
  Hash28ByteBase16,
  Bip32PrivateKey,
  Ed25519PrivateKey,
  Ed25519PublicKey,
} from '@cardano-sdk/crypto';
import { DEBUG_ENABLED, debugLog } from '@/utils/debug';
import type { GroupedAddress } from '@/chrome/serialization';
import { signDataCip8 } from '@/chrome/serialization';
import { InvalidAccountIndexError, cardanoAccountPath, deriveSigningAccountKey, resolveAccountIndex, withGroupSecrets } from '@/shared/utils/walletAccount';
import { isSameWalletKey } from '@/db/walletIdentity';
// Static (see gero-db.ts): no inlined dynamic-import namespace in the background bundle.
import { deriveSolanaKeypairFromMnemonic } from '@/chains/solana/solanaKeyManager';
import { solanaSignMessageRefusal } from '@/chains/solana/solanaSignMessage';
import { signSolanaBytes } from '@/chains/solana/solanaTransaction';
import { buildSignedSolTransfer, type SolTransferParams } from '@/chains/solana/solanaTransaction';
import type { MidnightDerivedKeys } from '@/chains/midnight/midnightKeyManager';
// Static, not dynamic: walletBg and this module land in the same background
// IIFE, so a dynamic import buys no code splitting — it only pushes the
// module's declaration later in the emitted bundle, which is exactly the
// temporal-dead-zone shape `scripts/check-bundle-tdz.mjs` guards against
// (it once threw "Cannot access 'midnightSync_service' before initialization"
// and broke login). The modules' own heavy dependencies stay lazy inside them
// (midnightLedger keeps the ledger wasm packages dynamic: it is shared with the
// options bundle, where that import does split a 10 MB chunk).
import { deriveSponsorDustSeed } from '@/chains/midnight/midnightSponsorKeys';
import {
  activateMidnightPrivateSession,
  midnightPrivateSessionEpoch,
  prepareMidnightPrivateSession,
} from '@/chains/midnight/midnightPrivateSyncSession';
import {
  resolveDappProvingTarget, sendProofServerPreference, walletProverFor, type WalletProvingRequest,
} from '@/chains/midnight/midnightProvingTarget';
import { localProvingOffersFor } from '@/chains/midnight/midnightProvingFlags';
import { helperProofProcessor } from '@/chains/midnight/midnightHelperProver';
// Static, not `await import()`: see scripts/check-bundle-tdz.mjs (the background is one iife).
import { assertPsbtSignable, bitcoinOwnAddresses, parsePsbt, reviewBitcoinPsbt } from '@/chains/bitcoin/psbtReview';
import { deriveSilentPaymentKeys, publicKeyOf, type SilentPaymentRecipient } from '@/chains/bitcoin/silentPayments';
import {
  disableSilentPayments,
  enableSilentPayments,
  foundSilentPaymentAddresses,
  foundSilentPaymentTweaks,
  readFoundSilentPayments,
  readSilentPaymentState,
  silentPaymentAddressOfState,
  subscribeFieldOf,
} from '@/chains/bitcoin/silentPaymentStore';
import { forgetConfirmedSends, readSendRecords } from '@/chains/bitcoin/sendRecords';
import { SILENT_PAYMENTS_UNAVAILABLE, silentPaymentBirthday, silentPaymentsReceiveOffered } from '@/chains/bitcoin/silentPaymentFlag';
import type { BitcoinSubscribeExtras } from '@/services/websocket.service';
import { getBitcoinNetwork, type ChangeAddress } from '@/chains/bitcoin/bitcoinPsbtBuilder';
import { bitcoinAddressUse, nextUnusedBitcoinIndex, type BitcoinAccountKey } from '@/chains/bitcoin/bitcoinAddressUse';
import { bitcoinAddressPath } from '@/chains/bitcoin/bitcoinPaths';
import type { WcBitcoinAddress } from './wcBitcoin';
import * as bitcoin from 'bitcoinjs-lib';
import {
  assertMidnightDustRegistrationMatches, assertMidnightTransferMatches, assertSpendsNoReservedCoins, MIDNIGHT_SEND_SPENDS_PRIVATE_OFFER_COINS,
} from '@/chains/midnight/midnightBuiltTxGuard';
import { reservedSwapCoinsFor, reservedSwapNullifiersFor } from '@/chrome/midnightSwapOfferStore';
import { withoutReservedCoins } from '@/chains/midnight/midnightSwapRecords';
import { withUnlockThrottle } from '@/chrome/unlockGuards';
import { balanceDappTransaction } from '@/chains/midnight/midnightDappBalancer';
import { balanceDappTransaction9 } from '@/chains/midnight/midnightDappBalancer9';
import { balanceSealedTransaction9 } from '@/chains/midnight/midnightSealedBalancer9';
import { buildConnectorIntent } from '@/chains/midnight/midnightIntentBuilder';
import { buildConnectorIntent9 } from '@/chains/midnight/midnightIntentBuilder9';
// Static: the module keeps its heavy shielded sync lazy (midnightShieldedLedger9), and a
// production background build with this edge passes the TDZ guard (PR 1651).
import type { MidnightNetworkEndpoints } from '@/chains/midnight/midnightConfig';
import { canProvePrivateSwap, MidnightSwapError } from '@/chains/midnight/midnightSwapConfig';
import { midnightShieldedKeysHosted } from '@/chains/midnight/midnightZkKeys';
import {
  buildPrivateSwapOffer9, takePrivateSwapOffer9,
  type BuildPrivateSwapOffer9Result, type PrivateSwapTakerTerms, type PrivateSwapTerms, type TakePrivateSwapOffer9Result,
} from '@/chains/midnight/midnightPrivateSwap9';
// Static, not `await import`: the worker is one iife, and a dynamic import of a module that is
// in it anyway only adds a load-order hazard (scripts/check-bundle-tdz.mjs).
import { sealTransferForStation } from '@/chains/midnight/midnightStationSeal';
import { signStationChallenge } from '@/chains/midnight/midnightStationChallenge';
import { connectorIntentSyncReady, MIDNIGHT_WALLET_NOT_SYNCED } from '@/chains/midnight/midnightConnectorIntent';
import type { ConnectorIntentRequest } from '@/chains/midnight/midnightConnectorIntent';
import { asBuildStep } from '@/chains/midnight/midnightBuildFailure';
import { midnightKeystore, schnorrHex, validateMidnightSigningSegments } from '@/chains/midnight/midnightLedger';
import { resolveMidnightLedger } from '@/chains/midnight/midnightChainLedger';
import { submittedTxConcernsWallet } from './submittedTxOwnership';
import { openSeedText, type SeedSecret } from '@/shared/utils/seedSecret';
import {
  assertNativeNightConversionSupported,
  validateShieldedTokenType,
} from '@/chains/midnight/midnightTokenCapabilities';

/**
 * Row shape of the per-wallet `account` table — the persisted (possibly
 * partial) form of the store's Account record.
 */
export type AccountInfoRow = Partial<Account>;

/** Runs synchronously inside the account transaction. Return undefined to skip the write. */
type AccountInfoUpdater = (stored: Readonly<AccountInfoRow> | undefined) => AccountInfoRow | undefined;

/**
 * Most `programmableAddresses` one SUBSCRIBE sends. gero-sync keeps the first this many and
 * drops the rest, so the two caps match.
 */
export const PROGRAMMABLE_SUBSCRIPTION_ADDRESS_CAP = 100;

/** Keys a Cardano HD wallet derives per chain (external and internal) before it has grown. */
export const INITIAL_CREDENTIAL_RANGE = 20;
/** Keys per chain the range never grows past. */
export const MAX_CREDENTIAL_RANGE = 500;
/** Wait before the second try of an owed history back-fill; each later try waits twice as long. */
export const HISTORY_BACKFILL_RETRY_MS = 15 * 60_000;
/** Longest wait between tries of an owed history back-fill. */
export const HISTORY_BACKFILL_MAX_RETRY_MS = 24 * 3_600_000;

/** An owed history back-fill: how often it was asked for, and when last. */
type HistoryBackfill = { attempts: number; lastAttemptAt: number };

/** The credential in a CIP-113 address's stake (owner) slot, or null for any other shape. */
function programmableOwner(address: string): string | null {
  try {
    return Cardano.Address.fromString(address)?.asBase()?.getStakeCredential().hash ?? null;
  } catch {
    return null;
  }
}

function confirmationOf(tx: LegacyTxRecord): TransactionConfirmation {
  const { block_hash, block_height, absolute_slot, epoch_no, tx_timestamp } = tx;
  return { block_hash, block_height, absolute_slot, epoch_no, tx_timestamp };
}

function repeatedConfirmation(stored: LegacyTxRecord, incoming: LegacyTxRecord): LegacyTxRecord | undefined {
  const oldSlot = Number(stored.absolute_slot);
  const newSlot = Number(incoming.absolute_slot);
  if (stored.pending || incoming.pending || !stored.block_hash || !incoming.block_hash
    || stored.block_hash === incoming.block_hash || !Number.isSafeInteger(oldSlot) || oldSlot <= 0
    || !Number.isSafeInteger(newSlot) || newSlot <= 0) return undefined;
  const [first, later] = oldSlot <= newSlot ? [stored, incoming] : [incoming, stored];
  // Keep the earliest observed inclusion until the backend resolves a possible missed rollback.
  // The transaction ID covers the body only. Each inclusion may carry different witnesses.
  const alternatives = new Map((stored.otherConfirmations ?? []).map(point => [point.block_hash, point]));
  alternatives.set(later.block_hash, confirmationOf(later));
  alternatives.delete(first.block_hash);
  return { ...first, otherConfirmations: [...alternatives.values()] };
}

export class WalletBg {
  api: Api;
  syncService: SyncService;
  loaderFactory: LoaderFactory;


  id: number;
  name: string;
  icon: string;
  type: string;
  theme: string;
  order: number;
  chain: string;
  network: string;
  addressType?: string;
  publicKey: string;
  /** HD account `publicKey` belongs to, from the record; the only account this wallet signs with. */
  accountIndex: number;
  /** The account-#0 record this account was added under, for an account other than #0. */
  parentWalletId?: number;
  /**
   * The record whose secrets this wallet holds and whose id they are bound to:
   * account #0 for an added account (withGroupSecrets), else this wallet. Every
   * secret is decrypted, re-encrypted and migrated under this id, never `id`.
   */
  secretsWalletId: number;
  provider: Provider;
  btSupported: boolean;
  xfp?: string;
  firmwareVersion?: string;
  /** Trezor Cardano: the derivation type it was paired with (trezorDerivationOf). */
  trezorDerivationType?: number;

  encryptedPrivateKey: string;
  passwordLastUpdate: Date;
  userId?: string;
  encryptedMnemonic?: string;
  baseAddress: string;
  stakeAddress?: string;
  token?: string;
  // PRF Encryption Support (Version 14+); 'mpc' = Sign-in-with-Google MPC wallet
  encryptionMethod?: 'password' | 'prf' | 'mpc';
  prfEncryptedPrivateKey?: string;
  prfEncryptedMnemonic?: string;
  webAuthnCredentialId?: string;
  // MPC passkey PRF salt id — pairs with webAuthnCredentialId so the unlock UI
  // can tell a passkey MPC wallet from a spending-password one.
  mpcPrfSaltId?: string;
  prfSpendingPassword?: string;
  /** Wallet record creation time (ISO). Lower bound for Midnight dust-registration age. */
  createdAt?: string;
  /** Watch wallets only: the watched base address (no keys on the record). */
  watchAddress?: string;
  /** Watch wallets only: payment creds absorbed from server-reported addresses. */
  private watchCredentials = new Set<string>();

  constructor(
    // Wallet DB record; the intersection covers UI/store fields not part of
    // the persisted Wallet model but carried on the runtime object.
    wallet: Wallet & { theme?: string; order?: number; passwordLastUpdate?: Date; createdAt?: string; btSupported?: boolean; xfp?: string; secretsWalletId?: number },
    googleBaseAddress?: string
  ) {
    this.id = wallet.id;
    this.name = wallet.name;
    this.createdAt = wallet.createdAt;
    this.icon = wallet.icon;
    this.type = wallet.type;
    this.theme = wallet.theme;
    this.order = wallet.order;
    this.encryptedPrivateKey = wallet.encryptedPrivateKey;
    this.publicKey = wallet.publicKey;
    this.accountIndex = resolveAccountIndex(wallet);
    this.parentWalletId = wallet.parentWalletId;
    this.secretsWalletId = wallet.secretsWalletId ?? wallet.id;
    this.passwordLastUpdate = wallet.passwordLastUpdate;
    this.chain = wallet.chain;
    this.network = wallet.network;
    this.userId = wallet.userId;
    this.encryptedMnemonic = wallet.encryptedMnemonic;
    // PRF encryption fields
    this.encryptionMethod = wallet.encryptionMethod;
    this.prfEncryptedPrivateKey = wallet.prfEncryptedPrivateKey;
    this.prfEncryptedMnemonic = wallet.prfEncryptedMnemonic;
    this.webAuthnCredentialId = wallet.webAuthnCredentialId;
    this.mpcPrfSaltId = wallet.mpcPrfSaltId;
    this.prfSpendingPassword = wallet.prfSpendingPassword;
    this.addressType = wallet.addressType || 'segwit';  // Version 15+
    this.provider = networks.resolveDefaultProvider(this.chain, this.network);
    this.btSupported = wallet.btSupported;
    this.xfp = wallet.xfp; // xfp is validated during wallet creation
    this.firmwareVersion = wallet.firmwareVersion;
    this.trezorDerivationType = wallet.trezorDerivationType;
    this.api = new Api(wallet, this.provider);

    // Chain-specific address derivation
    if (this.chain === Blockchain.BITCOIN) {
      // Bitcoin address derivation (synchronous)
      this.baseAddress = deriveBitcoinAddress(
        this.publicKey,
        this.network,
        this.addressType,
        0,  // External chain (receive addresses)
        0   // Address index 0
      );
      this.stakeAddress = '';  // Bitcoin has no staking address
      console.log('✅ Bitcoin address initialized:', this.baseAddress);
    } else if (this.chain === Blockchain.MIDNIGHT) {
      // Midnight: 3 role-specific addresses (shielded / unshielded / dust)
      // were derived at wallet creation/restore and stored as a JSON blob in
      // `publicKey`. The unshielded one is what gero-sync subscribes to, so
      // we hydrate `baseAddress` from it for code paths that read baseAddress
      // generically. The dashboard UI reads the full set from midnightStore.
      try {
        const addrs = this.publicKey ? JSON.parse(this.publicKey) : null;
        this.baseAddress = addrs?.unshielded ?? '';
      } catch {
        this.baseAddress = '';
      }
      this.stakeAddress = '';
    } else if (this.chain === Blockchain.SOLANA) {
      // Solana: the record's publicKey is the account's base58 address (m/44'/501'/n'/0').
      // No staking address; Gero Sync subscribes by this address.
      this.baseAddress = this.publicKey ?? '';
      this.stakeAddress = '';
    } else if (wallet.type === WalletType.Watch) {
      // Dev-only watch wallet: read-only, no keys. The watched base address is
      // stored on the record; the stake address is derived from it, and
      // gero-sync discovers the wallet's sibling addresses by stake key during
      // catch-up (absorbed via expandCredentialsIfNeeded / syncKeys).
      this.watchAddress = wallet.watchAddress ?? '';
      this.baseAddress = this.watchAddress;
      try {
        this.stakeAddress = toStakeAddress(
          this.baseAddress,
          networks.resolveNetworkId(wallet.chain, wallet.network) as Cardano.NetworkId
        );
      } catch {
        // Enterprise address — no stake part; sync falls back to baseAddress
        this.stakeAddress = '';
      }
    } else if (wallet.type === WalletType.Google && this.encryptionMethod !== 'mpc' && googleBaseAddress) {
      // Legacy smart-contract Google wallet: address comes from the
      // contract, not HD derivation. MPC Sign-in-with-Google wallets are also
      // type===Google but hold a real CIP-1852 xpub, so they fall through to
      // the normal HD-derivation branch below.
      this.baseAddress = googleBaseAddress
      this.stakeAddress = toStakeAddress(googleBaseAddress, networks.resolveNetworkId(wallet.chain, wallet.network) as Cardano.NetworkId)
    } else {
      // Normal Cardano wallet (and MPC Google wallets — HD-derived from xpub)
      this.baseAddress = getAddress(this.publicKey, this.chain, this.network, 0).toBech32();
      this.stakeAddress = getRewardAddress(this.publicKey, this.chain, this.network).toBech32();
    }
    // Cardano sync service is Cardano-only — Bitcoin uses its own dedicated
    // sync, Midnight runs through midnightSyncService.
    if (this.chain !== Blockchain.MIDNIGHT) {
      this.syncService = new SyncService(this);
    }
    // LoaderFactory creates a per-wallet DB-backed cache for config, contacts,
    // connected dapps, and Cardano-specific tables (account, rewards, etc.).
    // The Cardano-specific loaders are only invoked from the Cardano init
    // path; Midnight uses just config/contacts/dapps, all of which read the
    // per-wallet Dexie DB and are chain-agnostic.
    this.loaderFactory = new LoaderFactory({
      id: this.id,
      chain: this.chain,
      network: this.network,
      baseAddress: this.baseAddress,
      stakeAddress: this.stakeAddress,
      isEnterpriseAddress: this.isEnterpriseAddress.bind(this),
      ownProgrammableAddressMatcher: this.ownProgrammableAddressMatcher.bind(this),
      networkId: this.networkId.bind(this),
      getDb: this.getDb.bind(this),
      getBlockchainDb: this.getBlockchainDb.bind(this),
      triggerResync: this.triggerResync.bind(this),
    });
    this.loaderFactory.createAllLoaders();
  }

  unsubscribeAll() {
    this.loaderFactory.unsubscribeAll();
  }

  networkId(): number {
    return networks.resolveNetworkId(this.chain, this.network);
  }

  public async loadRewards() {
    return this.loaderFactory.load('rewards');
  }

  public async loadConfig() {
    return this.loaderFactory.load('config');
  }

  public async loadEpochParams() {
    return this.loaderFactory.load('epoch_params');
  }

  public loadGenesis(): void {
    this.loaderFactory.load('genesis_info').catch(err => {
      console.error('Genesis loader failed:', err);
    });
  }

  public async loadAccount() {
    return this.loaderFactory.load('account');
  }

  public async loadContacts() {
    return this.loaderFactory.load('contacts');
  }

  public async loadAssets() {
    return this.loaderFactory.load('assets');
  }

  public async loadConnectedDapps() {
    return this.loaderFactory.load('dapps');
  }

  public async getEpochProtocolIfNotExists(epoch: number) {
    const tip = NetworkStore.state.tip;
    if (tip && !isBitcoinTip(tip) && tip.epoch == epoch) {
      return null
    }
    return epoch;
  }

  /**
   * Apply UTxOs: set on store, resolve assets, persist to DB.
   * Called on login (from DB) and when server UTxOs arrive.
   *
   * @param partitionKnown whether this set accounts for ALL halves of the partition
   *   (spendable, CIP-113, the wallet's own Gero listings, dApp-staked holdings). False only
   *   for a cache written before the programmable half was persisted: aggregating from it would
   *   report zero locked lovelace and wipe the refusal index loadProgrammableRefs() just restored.
   */
  async applyUtxos(utxos: Cardano.Utxo[], persist = false, partitionKnown = true, options?: { replaceEmpty: boolean }) {
    if (!utxos || (utxos.length === 0 && !options?.replaceEmpty)) {
      // An empty set still says the programmable half is empty, and that has to land
      // before the early return: otherwise a phantom locked balance — and the refusal
      // index derived from it — outlives the holdings it came from and keeps being
      // subtracted from every later account push. Replace, not merge, exactly as for a
      // non-empty push. The spendable half's tolerance of an empty push is pre-existing
      // behaviour and deliberately left alone.
      if (partitionKnown) {
        this.setProgrammableAssets([]);
        this.setListedUtxos([]);
        this.latestDappStaked = { utxos: [], deployments: [], heldUnits: new Set() };
        this.setDappStakedHoldings({}, '0');
        if (persist) await this.clearPersistedPartitionRows(['programmable', 'listed', 'dapp-staked']);
      }
      return;
    }

    // Defense-in-depth: filter to only UTxOs matching wallet's payment credentials
    const myCredentials = new Set(this.derivePaymentCredentials());
    // CIP-113 tokens sit at a shared script address whose stake slot names the owner:
    // ours to display, never ours to spend. Divert rather than drop. The spendable
    // branch is evaluated first, so nothing spendable can be demoted.
    const programmableBases = this.programmableBaseScriptHashes();
    // The Gero listing contract's UTxOs sit at a script address under the seller's own stake
    // key, the same shape: the user's, never spendable. They are diverted too, and the ones the
    // datum proves to be this wallet's own listings are kept (setListedUtxos below).
    const listedBases = this.listedScriptHashes();
    const programmableOwners = programmableBases.size > 0
      ? this.programmableOwnerCredentials(myCredentials)
      : new Set<string>();
    // A listing is the user's only under the wallet's own STAKE key: a listing whose stake slot
    // holds one of its payment keys is under another reward address (the stake anchor never
    // returns it for this wallet), so it is not listed and not subtracted. No stake key to derive
    // means no listing is recognised as own.
    const listedOwners = listedBases.size > 0 ? this.listedOwnerCredentials() : new Set<string>();
    // An allowlisted dApp staking contract's UTxOs: the same shape under the wallet's own stake key,
    // display only. The proof token decides what counts (reduceDappStaked), not the partition.
    const dappStakingDeployments = networks.resolveDappStakingDeployments(this.chain, this.network);
    const dappStakingBases = new Set(dappStakingDeployments.map((d) => d.scriptHash));
    // Same owner rule as listings: the wallet's stake key hash only, never a payment key.
    const dappStakingOwners = dappStakingBases.size > 0 ? this.listedOwnerCredentials() : new Set<string>();
    const dappStaked: Cardano.Utxo[] = [];
    let dappStakedOther = 0;
    const programmable: Cardano.Utxo[] = [];
    const listedCandidates: Cardano.Utxo[] = [];
    // Tripwire: gero-sync scopes results to the subscribed stake address, so a
    // non-zero count means we are being sent holdings that are not ours.
    let programmableOther = 0;
    let listedOther = 0;
    const filtered = utxos.filter(utxo => {
      const partition = classifyUtxoAddress(
        utxo[1].address as string,
        myCredentials,
        programmableBases,
        programmableOwners,
        listedBases,
        listedOwners,
        dappStakingBases,
        dappStakingOwners,
      );
      if (partition === 'dapp-staked') {
        dappStaked.push(utxo);
      } else if (partition === 'dapp-staked-other') {
        dappStakedOther++;
      } else if (partition === 'programmable') {
        programmable.push(utxo);
      } else if (partition === 'programmable-other') {
        programmableOther++;
      } else if (partition === 'listed') {
        listedCandidates.push(utxo);
      } else if (partition === 'listed-other') {
        listedOther++;
      }
      return partition === 'spendable';
    });
    if (programmableOther > 0) {
      // console.warn, not debugLog: debugLog no-ops in normal builds and this is a
      // trust-boundary violation that has to stay visible.
      console.warn(
        `CIP-113: dropped ${programmableOther} programmable UTxO(s) owned by other wallets — ` +
        `gero-sync is returning holdings that are not ours`
      );
    }
    if (listedOther > 0) {
      console.warn(
        `NFT market: dropped ${listedOther} listing UTxO(s) under other stake keys — ` +
        `gero-sync is returning listings that are not ours`
      );
    }
    if (dappStakedOther > 0) {
      console.warn(
        `dApp staking: dropped ${dappStakedOther} staking UTxO(s) under other stake keys — ` +
        `gero-sync is returning holdings that are not ours`
      );
    }
    if (filtered.length !== utxos.length) {
      debugLog(`🔒 Credential filter: ${utxos.length} → ${filtered.length} UTxOs (${utxos.length - filtered.length} Franken removed, ${programmable.length} CIP-113, ${listedCandidates.length} listed candidates)`);
    }
    utxos = filtered;

    // Which candidates are really this wallet's own listings is decided from their datums.
    // Not while only a stale cache is being read: that cache never held the listed half.
    const listed = partitionKnown ? this.setListedUtxos(listedCandidates) : [];

    const uniqueAssets: Set<string> = new Set<string>();
    for (const [, txOut] of utxos) {
      if (txOut.value.assets) {
        txOut.value.assets.keys().forEach((key: string) => uniqueAssets.add(key));
      }
    }
    // Programmable tokens resolve their metadata through the same pipeline, and so do the
    // NFTs the wallet has listed (the listings view shows them).
    for (const [, txOut] of [...programmable, ...listed]) {
      if (txOut.value.assets) {
        txOut.value.assets.keys().forEach((key: string) => uniqueAssets.add(key));
      }
    }
    // dApp-staked UTxOs: the staked units only (the proof token needs no metadata).
    const stakedUnits = dappStakingDeployments.flatMap((d) => d.stakedUnits);
    for (const [, txOut] of dappStaked) {
      txOut.value.assets?.keys().forEach((key: string) => {
        if (isStakedUnit(key, stakedUnits)) uniqueAssets.add(key);
      });
    }

    debugLog(
      `📦 applyUtxos: ${utxos.length} UTxOs, ${uniqueAssets.size} assets, persist=${persist}` +
      ` | CIP-113: matched=${programmable.length} otherOwners=${programmableOther}` +
      ` | listed: own=${listed.length} candidates=${listedCandidates.length} otherOwners=${listedOther}`
    );

    // Arm the signing guard before the syncAssets() await: until the set is installed
    // findProgrammableInputs() reports clean, which is a window for an external transfer.
    if (partitionKnown) {
      this.setProgrammableAssets(programmable);
      // Display and locked-ADA netting; forwarded to the store. The proof-token rule is re-run on
      // every push and on every cache replay (the cache keeps these rows tagged `dapp-staked`).
      // A receipt NFT, where the deployment names one, must sit in the wallet's own spendable UTxOs.
      // A deployment with reviewed pools shows a position only once the pool gate has verified it
      // (the remembered verdicts are read first; unknown ones are checked in the background).
      const heldUnits = new Set<string>();
      for (const [, txOut] of utxos) txOut.value.assets?.keys().forEach((key: string) => heldUnits.add(key));
      this.latestDappStaked = { utxos: dappStaked, deployments: dappStakingDeployments, heldUnits };
      await this.dappStakedPoolGate.ready();
      this.publishDappStaked();
      this.dappStakedPoolGate.request(dappStakedPositions(dappStaked, dappStakingDeployments, heldUnits));
      void this.dappStakedPoolGate.retainOnly(dappStaked);
    }

    await this.syncService.syncAssets(Array.from(uniqueAssets));
    // Every reported output is shown and spendable while its proof runs in the background
    // (issue 1515). Only one its own transaction contradicts is left out.
    this.reportedSpendable = utxos;
    await this.publishSpendable();
    void this.utxoProofGate.retainOnly(utxos);
    // A push that brings new unproven outputs proves them now and starts the backoff again.
    // A push with the same ones (each new block while gero-backend's CBOR writer lags) leaves
    // a scheduled retry alone, so the backoff can reach its cap; it only checks the wallet's own
    // records, which cost nothing and may now hold the transaction (a send's change).
    const openKey = this.openProofKey();
    if (openKey !== this.lastOpenProofKey) {
      this.lastOpenProofKey = openKey;
      this.proofAttempt = 0;
      this.runUtxoProofs();
    } else if (!this.proofTimer && this.proofRounds === 0) {
      this.runUtxoProofs();
    } else {
      this.proveFromOwnRecords();
    }

    // Re-aggregate so metadata fetched above is picked up. Best-effort — syncAssets()
    // does not await its write — but without it decimals/ticker stay stale forever.
    if (partitionKnown) {
      this.setProgrammableAssets(programmable);
    }

    // Persist to per-wallet DB so UTxOs survive logout — every half, tagged, so the
    // locked lovelace is still known to be locked after a service-worker restart.
    if (persist) {
      try {
        const db = await this.getDb();
        const table = db.table('utxos');
        await table.clear();
        await table.bulkPut([
          ...serializeUtxoRows(utxos, 'spendable'),
          ...serializeUtxoRows(programmable, 'programmable'),
          ...serializeUtxoRows(listed, 'listed'),
          ...serializeUtxoRows(dappStaked, 'dapp-staked'),
        ]);
      } catch (e) {
        // Half a partition is worse than none: a cache holding only the spendable rows
        // still reads as tagged, so the restore would trust it and under-report the
        // locked share. Drop it and let the next push rebuild.
        debugLog('Failed to persist UTxOs:', e);
        await this.clearPersistedUtxos();
      }
    }
  }

  // Proof that synced UTxOs exist on chain (issue 1515, utxoProofGate.ts).

  /** The spendable half as last reported (proven or not). The cache keeps this whole set. */
  private reportedSpendable: Cardano.Utxo[] = [];
  /** The wallet's proven dApp-staked holdings as of the last full partition (display only). */
  private dappStakedHoldings: DappStakedHoldings = {};
  get dappStaked(): DappStakedHoldings {
    return this.dappStakedHoldings;
  }
  private setDappStakedHoldings(holdings: DappStakedHoldings, lockedLovelace: string) {
    this.dappStakedHoldings = holdings;
    WalletStore.setDappStaked(holdings, lockedLovelace);
  }
  /** The dApp-staked half of the last full partition: what a landing pool verdict reduces again. */
  private latestDappStaked: {
    utxos: Cardano.Utxo[];
    deployments: readonly DappStakingDeployment[];
    heldUnits: ReadonlySet<string>;
  } = { utxos: [], deployments: [], heldUnits: new Set() };

  /**
   * Reduce the latest dApp-staked set with the pool verdicts known now. Every dApp-staked UTxO's
   * lovelace is netted from the spendable balance, shown or not.
   */
  private publishDappStaked(): void {
    const { utxos, deployments, heldUnits } = this.latestDappStaked;
    const gate = this.dappStakedPoolGate;
    this.setDappStakedHoldings(
      reduceDappStaked(utxos, deployments, heldUnits, (position) => gate.isVerified(position)),
      dappStakedLockedLovelace(utxos),
    );
  }

  /**
   * The pool gate for this wallet (dappStakedPoolGate.ts): verdicts in the private store under this
   * wallet's id, transaction bytes from the wallet's own records, then gero-backend. Specs pass
   * overrides.
   */
  makeDappStakedPoolGate(overrides: Partial<DappStakedPoolGateDeps> = {}): DappStakedPoolGate {
    return new DappStakedPoolGate({
      sources: () => [...this.ownRecordSources(), backendSource(this.network)],
      store: {
        load: () => getPrivate<PoolGateRecord>(this.dappStakedPoolKey()),
        save: (record) => setPrivate(this.dappStakedPoolKey(), record),
      },
      // A verdict that lands after a switch, a lock or a logout must not reach the store.
      active: () => this.servesLoggedWallet(),
      onVerdict: () => {
        if (this.servesLoggedWallet()) this.publishDappStaked();
      },
      ...overrides,
    });
  }

  /** Overridable in tests (makeDappStakedPoolGate). */
  dappStakedPoolGate: DappStakedPoolGate = this.makeDappStakedPoolGate();

  private dappStakedPoolKey(): string {
    return `dappStakedPools:${this.id}`;
  }
  private proofAttempt = 0;
  private proofTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The unconfirmed outputs the backoff is counting for (openProofKey). Not reset on logout or a
   * switch: another wallet has another key, and a re-login of this one finds no timer and no
   * round running, so it proves at once.
   */
  private lastOpenProofKey = '';
  /** Proof rounds started and not yet settled. */
  private proofRounds = 0;
  /** Number of the latest round started; only that round schedules the retry. */
  private proofRoundSeq = 0;

  /** The reported outputs still waiting for a proof that could still come, as one key. */
  private openProofKey(): string {
    return this.utxoProofGate.unproven(this.reportedSpendable)
      .map(([txIn]) => `${txIn.txId}#${txIn.index}`)
      .sort()
      .join(',');
  }

  /** Overridable in tests; the real gate proves from the wallet's records, then gero-backend. */
  utxoProofGate: UtxoProofGate = new UtxoProofGate({
    sources: () => [...this.ownRecordSources(), backendSource(this.network)],
    store: {
      load: async () => (await getPrivate<string[]>(this.utxoProofKey())) ?? [],
      save: (entries) => setPrivate(this.utxoProofKey(), entries),
    },
    // When each unproven output was first reported, so the pages can say when a check has
    // stayed unanswered for long. Kept across restarts: this worker rarely lives five minutes.
    seenStore: {
      load: async () => (await getPrivate<string[]>(this.utxoSeenKey())) ?? [],
      save: (entries) => setPrivate(this.utxoSeenKey(), entries),
    },
  });

  private utxoProofKey(): string {
    return `utxoProofs:${this.id}`;
  }

  private utxoSeenKey(): string {
    return `utxoUnprovenSince:${this.id}`;
  }

  /**
   * Whether this instance still serves the logged, unlocked wallet. A proof can land after a
   * switch, a lock or a logout, and must not put UTxOs back into a store that was cleared.
   */
  private servesLoggedWallet(): boolean {
    const logged = WalletStore.state.loggedWallet as { id?: unknown } | null;
    return !!logged && logged.id === this.id && !WalletStore.state.isLocked;
  }

  /**
   * Put the reported set in the store: every output but the ones their own transaction
   * contradicts. The ones still being confirmed are in it, shown and spendable, and the pages
   * are told which they are (`unconfirmedFunds.confirming`). A user's funds never leave their
   * balance or their token table for want of an answer from a server.
   */
  private async publishSpendable(): Promise<void> {
    const gate = this.utxoProofGate;
    await gate.ready();
    const reported = this.reportedSpendable;
    const { confirming, refused } = gate.partition(reported);
    const left = new Set(refused);
    const spendable = refused.length === 0 ? reported : reported.filter((utxo) => !left.has(utxo));
    // Resolves in the same turn once the gate is ready: nothing else runs before the store is set.
    const since = await gate.noteConfirming(confirming);
    this.setAssets(spendable);
    WalletStore.setUtxos(spendable);
    // setUtxos keeps the old collateral for an empty set; an empty spendable set has none.
    if (spendable.length === 0 && WalletStore.state.collateral) WalletStore.setCollateral(null);
    WalletStore.setUnconfirmedFunds(unconfirmedFundsOf(refused, confirming, since));
  }

  /**
   * The spendable UTxOs the proof gate has PROVEN (issue 1515): the ones whose creating
   * transaction says exactly what was reported. Confirming outputs are left out. For flows that
   * must not take a server's word for a value (Gero Drops fee inputs).
   */
  async provenSpendableUtxos(): Promise<Cardano.Utxo[]> {
    await this.utxoProofGate.ready();
    return this.utxoProofGate.partition((WalletStore.state.utxos ?? []) as Cardano.Utxo[]).proven;
  }

  /** The proof sources that read only what the wallet already holds. */
  private ownRecordSources() {
    return [historySource(WalletStore.state.transactions as unknown[])];
  }

  /** Prove what the wallet's own records can, without asking gero-backend or touching the retry. */
  private proveFromOwnRecords(): void {
    const gate = this.utxoProofGate;
    const open = gate.unproven(this.reportedSpendable);
    if (open.length === 0) return;
    void gate.prove(open, this.ownRecordSources()).then(async (changed) => {
      if (changed && this.servesLoggedWallet()) await this.publishSpendable();
    }).catch((e) => debugLog('UTxO proofs: could not publish', e));
  }

  /** Prove what is still open; publish what got proven; ask again later for the rest. */
  private runUtxoProofs(): void {
    if (this.proofTimer) {
      clearTimeout(this.proofTimer);
      this.proofTimer = null;
    }
    const gate = this.utxoProofGate;
    const open = gate.unproven(this.reportedSpendable);
    if (open.length === 0) return;
    this.proofRounds++;
    const round = ++this.proofRoundSeq;
    void gate.prove(open).then(async (changed) => {
      if (!this.servesLoggedWallet()) return;
      if (changed) await this.publishSpendable();
      // An older round that settles after a newer one started leaves the retry to that one,
      // so the backoff takes one step per scheduled retry.
      if (round !== this.proofRoundSeq) return;
      const still = gate.unproven(this.reportedSpendable);
      if (this.proofTimer) clearTimeout(this.proofTimer);
      this.proofTimer = null;
      if (still.length === 0) return;
      this.proofTimer = setTimeout(() => {
        this.proofTimer = null;
        if (this.servesLoggedWallet()) this.runUtxoProofs();
      }, proofRetryDelayMs(this.proofAttempt++));
    }).catch((e) => debugLog('UTxO proofs: could not publish', e))
      .finally(() => { this.proofRounds--; });
  }

  /** Drop the whole UTxO cache. Used when a partial write would be read as authoritative. */
  private async clearPersistedUtxos() {
    try {
      const db = await this.getDb();
      await db.table('utxos').clear();
    } catch (e) {
      debugLog('Failed to clear cached UTxOs:', e);
    }
  }

  /**
   * Drop the cached rows of the named halves only. The spendable rows stay tagged, so the
   * cache still reads as partition-aware — it now records empty halves rather than
   * unknown ones.
   */
  private async clearPersistedPartitionRows(partitions: readonly CachedUtxoPartition[]) {
    try {
      const db = await this.getDb();
      const table = db.table('utxos');
      const rows = await table.toArray();
      const stale = rows.filter(
        (row: CachedUtxoRow & { id?: number }) => row.partition != null && partitions.includes(row.partition),
      );
      if (stale.length === 0) return;
      await table.bulkDelete(stale.map(row => row.id));
    } catch (e) {
      debugLog('Failed to clear cached partition UTxOs:', e);
    }
  }

  // CIP-113 programmable tokens — display only. See docs/cip113-programmable-tokens-plan.md

  private programmableUtxos: Cardano.Utxo[] = [];

  /**
   * Empty where CIP-113 is unsupported, which disables the feature everywhere downstream:
   * no partition, no refusal index, and `subscriptionCredentials()` keeps the server-side
   * allowlist. Two build-time gates, both in `cip113Deployments.ts`, both of which must pass:
   *
   *  - the network is in `CIP113_ALLOWED_NETWORKS`, and
   *  - the network has a configured deployment.
   */
  private programmableBaseScriptHashes(): Set<string> {
    return new Set(networks.resolveProgrammableLogicBaseScriptHashes(this.chain, this.network));
  }

  /** This wallet's stake key hash, or null when it cannot be derived. */
  private ownStakeCredential(): string | null {
    try {
      if (this.type === WalletType.Watch) {
        // No xpub to derive from: the watched address's stake part is the owner.
        const stakeCred = this.stakeAddress ? keyHashFromAddress(this.stakeAddress) : null;
        return stakeCred ? (stakeCred as unknown as string) : null;
      }
      return getStakeKey(this.publicKey, 0).hash().hex();
    } catch (e) {
      debugLog('CIP-113: could not derive stake credential', e);
      return null;
    }
  }

  /**
   * CIP-113 puts the owner in the address's stake slot. Which key goes there is the
   * paying dApp's choice — the CIP-113 reference platform uses the stake key, Minswap V3
   * one of the wallet's payment keys — so accept either.
   */
  private programmableOwnerCredentials(paymentCredentials: Set<string>): Set<string> {
    const owners = new Set<string>(paymentCredentials);
    const stakeCred = this.ownStakeCredential();
    if (stakeCred) owners.add(stakeCred);
    return owners;
  }

  /**
   * What counts as "own stake" for a Gero listing: this wallet's stake key hash and nothing else.
   * A listing sits at the listing script under its seller's reward address, so the stake anchor
   * returns it under the wallet's stake key; a payment key of the wallet in that slot would be a
   * different reward address. Empty when the stake key cannot be derived (nothing is recognised).
   */
  private listedOwnerCredentials(): Set<string> {
    const stakeCred = this.ownStakeCredential();
    return new Set<string>(stakeCred ? [stakeCred] : []);
  }

  /**
   * A matcher for the CIP-113 addresses this wallet owns, under either owner convention, or
   * null where CIP-113 is off. What sits there is the user's (locked), so transaction history
   * counts what moves in and out of them, unlike any other script address carrying one of the
   * wallet's keys. Built once per call: a history pass derives the keys once, not per output.
   */
  ownProgrammableAddressMatcher(): ((address: string) => boolean) | null {
    const bases = this.programmableBaseScriptHashes();
    if (bases.size === 0) return null;
    const payment = new Set(this.derivePaymentCredentials());
    const owners = this.programmableOwnerCredentials(payment);
    return (address: string) => classifyUtxoAddress(address, payment, bases, owners) === 'programmable';
  }

  /**
   * The CIP-113 addresses owned by this wallet's PAYMENT keys, for the gero-sync SUBSCRIBE's
   * `programmableAddresses`: one per programmable-logic-base script hash and payment key,
   * external and internal keys interleaved by index so the cap trims the highest indices.
   *
   * The SUBSCRIBE anchor is the stake address, so gero-sync already returns the stake-key
   * convention. These sit under a different reward address each (the payment key in the
   * stake slot) and are only returned when named here. Empty where CIP-113 is off.
   */
  programmableSubscriptionAddresses(): string[] {
    const bases = [...this.programmableBaseScriptHashes()];
    if (bases.length === 0) return [];
    let owners: string[];
    if (this.type === WalletType.Watch) {
      owners = this.derivePaymentCredentials();
    } else {
      owners = [];
      const needed = Math.ceil(PROGRAMMABLE_SUBSCRIPTION_ADDRESS_CAP / bases.length);
      for (let i = 0; i < this.credentialRange && owners.length < needed; i++) {
        owners.push(getPaymentKeyExternal(this.publicKey, i).hash().hex());
        owners.push(getPaymentKeyInternal(this.publicKey, i).hash().hex());
      }
    }
    const networkId = networks.resolveNetworkId(this.chain, this.network) as Cardano.NetworkId;
    const addresses: string[] = [];
    for (const owner of owners) {
      for (const base of bases) {
        if (addresses.length >= PROGRAMMABLE_SUBSCRIPTION_ADDRESS_CAP) return addresses;
        try {
          addresses.push(Cardano.BaseAddress.fromCredentials(
            networkId,
            { hash: Hash28ByteBase16(base), type: Cardano.CredentialType.ScriptHash },
            { hash: Hash28ByteBase16(owner), type: Cardano.CredentialType.KeyHash },
          ).toAddress().toBech32());
        } catch (e) {
          debugLog('CIP-113: could not build a programmable subscription address', e);
        }
      }
    }
    return addresses;
  }

  /**
   * Aggregate into a display-only map, deliberately NOT walletStore.utxos/tokens:
   * every path that selects transaction inputs or discloses holdings reads those, so
   * keeping these separate is what stops Gero spending or exposing them.
   *
   * The lovelace riding along in these UTxOs is summed separately: it is real ADA the
   * user owns and cannot spend through Gero, so it is shown as a locked row rather than
   * folded into the spendable balance (which would overstate it) or dropped (which
   * would make it vanish from the wallet entirely). It is split by owner: only what the
   * stake key owns is inside the provider's stake-level `controlled_amount` and has to come
   * off it (see spendableControlledAmount).
   */
  private setProgrammableAssets(utxos: Cardano.Utxo[]) {
    this.programmableUtxos = utxos ?? [];
    void this.persistProgrammableRefs();

    const assets = {};
    const policies = new Set<string>();
    const ownStake = this.ownStakeCredential();
    let lockedLovelace = 0n;
    let lockedLovelaceOutsideStake = 0n;
    for (const utxo of this.programmableUtxos) {
      // Before the assets guard: a pure-ADA programmable UTxO still locks its coins.
      const coins = utxo[1].value.coins ?? 0n;
      // Unknown owner or unknown stake key counts as inside the stake total: subtracting
      // too much understates the balance, subtracting too little lets max-send and swap
      // sizing build transactions that fail.
      const owner = programmableOwner(utxo[1].address as string);
      if (ownStake && owner && owner !== ownStake) {
        lockedLovelaceOutsideStake += coins;
      } else {
        lockedLovelace += coins;
      }
      if (!utxo[1].value.assets) continue;
      for (const [key, quantity] of utxo[1].value.assets) {
        const assetName: Cardano.AssetName = Cardano.AssetId.getAssetName(key);
        // A CIP-68 reference token (label 100) carries the metadata for its paired
        // 222/333 token, not value of its own. Listing it duplicates the holding.
        if (cip68Label(assetName) === 100) continue;
        if (!assets[key]) {
          const policyId: Cardano.PolicyId = Cardano.AssetId.getPolicyId(key);
          policies.add(policyId);
          assets[key] = {
            quantity: 0n,
            unit: key,
            policy_id: policyId,
            asset_name: assetName,
            fingerprint: Cardano.AssetFingerprint.fromParts(policyId, assetName),
          };
        }
        assets[key].quantity += quantity;
      }
    }

    // resolveAsset() handles CIP-68 labels 222/333, so metadata resolves for free.
    // Every token here stays locked (isProgrammable), but only a policy the CIP-113 registry
    // lists is shown as a CIP-113 token. Anything else was merely sent to the PLB address,
    // which runs no validator, so it is shown as an unverified token (issue 1267).
    const registered = this.cip113RegisteredPolicies;
    const tokens = Object.fromEntries(
      Object.entries(assets).map(([key, asset]) => {
        const cip113Registered = registered?.has((asset as { policy_id: string }).policy_id) === true;
        return [key, {
          ...resolveAsset(asset),
          isProgrammable: true,
          cip113Registered,
          ...(cip113Registered ? {} : { verified: false }),
        }];
      })
    );

    WalletStore.setProgrammableTokens(tokens, lockedLovelace.toString(), lockedLovelaceOutsideStake.toString());
    void this.refreshCip113Registry(policies);
  }

  /** Policies the CIP-113 registry lists on this network; null until it has been read. */
  private cip113RegisteredPolicies: ReadonlySet<string> | null = null;
  private cip113RegistryRead: Promise<void> | null = null;
  /** Policies held when a refresh was asked for during a read; checked once it ends. */
  private cip113RegistryNext: ReadonlySet<string> | null = null;

  /**
   * Read the registry for the policies held at the PLB address, and re-aggregate if what it
   * says changed. One read at a time: a refresh asked for during a read runs after it, for
   * the policies held by then. readCip113Registry() decides from its cached copy whether
   * Nexus needs asking at all.
   */
  private refreshCip113Registry(policies: ReadonlySet<string>): Promise<void> {
    if (policies.size === 0) return this.cip113RegistryRead ?? Promise.resolve();
    if (this.cip113RegistryRead) {
      this.cip113RegistryNext = policies;
      return this.cip113RegistryRead;
    }
    const registryIds = networks.resolveCip113RegistryPolicyIds(this.chain, this.network);
    if (registryIds.length === 0) return Promise.resolve();
    this.cip113RegistryRead = (async () => {
      const next = await readCip113Registry(this.network, registryIds, [...policies]);
      if (!next) return;
      const previous = this.cip113RegisteredPolicies;
      this.cip113RegisteredPolicies = next;
      const changed = !previous || previous.size !== next.size || [...next].some((policy) => !previous.has(policy));
      if (changed) this.setProgrammableAssets(this.programmableUtxos);
    })().catch((e) => {
      debugLog('CIP-113: registry refresh failed', e);
    }).finally(() => {
      this.cip113RegistryRead = null;
      const queued = this.cip113RegistryNext;
      this.cip113RegistryNext = null;
      if (queued) void this.refreshCip113Registry(queued);
    });
    return this.cip113RegistryRead;
  }

  /**
   * `txId#index` refs the signing guard refuses. Persisted rather than derived on
   * demand: an MV3 worker can restart at any time and loadCachedUtxos() restores only
   * the spendable partition, so without this the guard reports clean after every
   * restart. A stale entry that lingers can only cause a refusal, never a wrongful
   * signature — but a MISSING one is different: a programmable UTxO created since the last
   * live sync is not in the index, so the guard reports clean for it. That window is the
   * known limit of a snapshot-based check.
   */
  private programmableInputRefs: Set<string> = new Set();

  private static readonly PROGRAMMABLE_REFS_CONFIG_KEY = 'cip113ProgrammableInputRefs';

  /** Last value written to the config row, so a failed write is retried. */
  private persistedProgrammableRefs: string | null = null;

  private async persistProgrammableRefs() {
    const refs = this.programmableUtxos.map(([txIn]) => `${txIn.txId}#${txIn.index}`);
    // Replace, not merge, so a transferred or seized UTxO stops being refused. Updated
    // before the write so the guard reflects the live snapshot even if the write fails.
    this.programmableInputRefs = new Set(refs);

    // Compare against what is on disk, not the in-memory set: applyUtxos aggregates
    // twice per sync, so keying off memory would skip the retry after a failed write.
    const serialized = JSON.stringify(refs);
    if (serialized === this.persistedProgrammableRefs) return;
    try {
      await setWalletConfiguration(this.id, WalletBg.PROGRAMMABLE_REFS_CONFIG_KEY, serialized);
      this.persistedProgrammableRefs = serialized;
    } catch (e) {
      debugLog('CIP-113: could not persist programmable input refs', e);
    }
  }

  /** Restore the refusal index at login, before any sign request can arrive. */
  public async loadProgrammableRefs() {
    // Not allowlisted or not configured for this network means the feature is absent, not
    // half-on. With the gate shut those UTxOs do not come back as spendable — the gate
    // also restores the server-side credential allowlist, so gero-sync stops returning
    // them, and classifyUtxoAddress would call one 'foreign' if it arrived anyway. What
    // must not survive is this index: it is state belonging to a feature that is off, it
    // names outputs no transaction the wallet builds can reference any more, and on a
    // later build that enables the network it has to be rebuilt from live UTxOs rather
    // than restored stale.
    if (this.programmableBaseScriptHashes().size === 0) {
      this.programmableInputRefs = new Set();
      return;
    }
    try {
      const db = await this.getDb();
      const row = await db.table('config').where({ key: WalletBg.PROGRAMMABLE_REFS_CONFIG_KEY }).first();
      const stored = row?.value ? JSON.parse(row.value) : [];
      if (Array.isArray(stored)) {
        this.programmableInputRefs = new Set(stored.filter((r: unknown) => typeof r === 'string'));
        this.persistedProgrammableRefs = row?.value ?? null;
        debugLog(`🔒 CIP-113: restored ${this.programmableInputRefs.size} guarded input refs`);
      }
    } catch (e) {
      debugLog('CIP-113: could not restore programmable input refs', e);
    }
  }

  /**
   * True when the refusal index holds anything at all. Lets a caller skip deserializing a
   * transaction it could not possibly have to refuse — the common case on a network
   * without CIP-113 and for any wallet that holds no programmable tokens.
   */
  hasProgrammableInputs(): boolean {
    return this.programmableInputRefs.size > 0;
  }

  /** This wallet's programmable UTxOs, for Gero's own Send to choose from. Background only. */
  cip113TransferCandidates(): Cardano.Utxo[] {
    return [...this.programmableUtxos];
  }

  /**
   * Inputs spending one of this wallet's programmable UTxOs. Non-empty means the
   * transaction must not be witnessed unless it is the transfer Gero's own Send prepared
   * and verified, which signTx checks against the one-shot allowance (cip113Allowance.ts).
   * Every other caller treats a hit as a refusal.
   */
  findProgrammableInputs(transaction: Cardano.Tx): string[] {
    if (this.programmableInputRefs.size === 0) return [];
    const hits: string[] = [];
    for (const input of transaction?.body?.inputs ?? []) {
      const ref = `${input.txId}#${input.index}`;
      if (this.programmableInputRefs.has(ref)) {
        hits.push(ref);
      }
    }
    return hits;
  }

  // Gero NFT market — the wallet's own listings. Display and balance only, like the
  // programmable tokens: the listing UTxOs never enter walletStore.utxos.

  /**
   * The script hashes of every deployed version of the Gero listing contract on this network:
   * every version, not only the newest, so a listing made under a superseded deployment stays
   * recognised (kept out of spending, shown, cancellable) until it drains. Empty where the
   * market is unsupported, which disables the listed partition and leaves
   * `subscriptionCredentials()` as it was. The gate is `NFT_MARKET_ALLOWED_NETWORKS` plus the
   * network's deployment list (networks.resolveNftMarketDeployments); the `isNftMarketEnabled`
   * flag is a UI gate only and has no say here.
   */
  listedScriptHashes(): Set<string> {
    return new Set(networks.resolveNftMarketDeployments(this.chain, this.network).map((d) => d.scriptHash));
  }

  /**
   * The script hashes of the allowlisted dApp staking contracts on this network
   * (dappStakingDeployments.ts, validated in networks.ts). Empty where none is configured,
   * which leaves the partition and `subscriptionCredentials()` as they were.
   */
  dappStakingScriptHashes(): Set<string> {
    return new Set(networks.resolveDappStakingDeployments(this.chain, this.network).map((d) => d.scriptHash));
  }

  /**
   * How `transaction` touches the Gero market: an output at a deployed listing script, or an input
   * that is one of this wallet's own listings (marketGuard.ts). Non-empty means the transaction
   * must not be witnessed unless its exact id holds an allowance (a market prepare handler
   * verified it) or a dApp pass (a dApp sent this CBOR and the user is shown its preview), which
   * signTx checks (marketAllowance.ts). Reads the logged wallet's verified
   * listings from the store: a listing the partition has not recognised (yet) cannot be told
   * apart from somebody else's, and spending somebody else's is not the wallet's loss.
   * Background only. Never depends on the `isNftMarketEnabled` flag: this is a guard, not UI.
   */
  findMarketTouch(transaction: Cardano.Tx): string[] {
    const deployments = networks.resolveNftMarketDeployments(this.chain, this.network);
    const ownListedRefs = new Set((WalletStore.state.listedListings ?? []).map((listing) => listing.ref));
    return findMarketTouch(transaction, deployments, ownListedRefs);
  }

  /**
   * Who this wallet is, for deciding whether a listing datum names it: its key set (as gero-sync
   * last reported it, or derived locally when none has landed yet) and the payment credentials
   * derived from its xpub. The union, because the cache load and the key load race at login and a
   * key set can lag a sync, while derivation never does.
   */
  private ownListingIdentity(): OwnListingIdentity {
    const keys = WalletStore.state.keys
      ?? (this.derivesOwnAddress() ? this.resolvePathsForMissingAddresses([]) : null);
    return ownListingIdentity(keys, this.derivePaymentCredentials());
  }

  /**
   * Decide which `listed` candidates are this wallet's own listings, publish them to the store
   * and return their UTxOs (for the cache). A candidate counts only when its datum names this
   * wallet as BOTH owner and seller and it holds exactly one NFT (ownListings.ts); everything
   * else at the listing script under the wallet's stake key is treated as foreign: not listed,
   * not subtracted from the balance, not shown. An empty list clears the store's listings.
   */
  private setListedUtxos(candidates: Cardano.Utxo[]): Cardano.Utxo[] {
    const listings: OwnListing[] = [];
    const kept: Cardano.Utxo[] = [];
    const rejected: Partial<Record<OwnListingRejection, number>> = {};
    const deployments = networks.resolveNftMarketDeployments(this.chain, this.network);
    if (candidates.length > 0 && deployments.length > 0) {
      const ctx = {
        networkId: networks.resolveNetworkId(this.chain, this.network) as number,
        deployments,
        own: this.ownListingIdentity(),
      };
      for (const utxo of candidates) {
        const verdict = verifyOwnListing(utxo, ctx);
        if ('listing' in verdict) {
          listings.push(verdict.listing);
          kept.push(utxo);
        } else {
          rejected[verdict.rejected] = (rejected[verdict.rejected] ?? 0) + 1;
        }
      }
    }
    // The same refs in the same order are the same listings (an output never changes), so the
    // store can tell a repeat push from a change.
    const byRef = (a: OwnListing, b: OwnListing) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0);
    const order = listings.map((l, i) => [l, kept[i]] as const).sort(([a], [b]) => byRef(a, b));
    const sorted = order.map(([l]) => l);
    WalletStore.setListedListings(sorted);
    if (Object.keys(rejected).length > 0) {
      // console.warn, not debugLog: debugLog no-ops in normal builds, and someone locking an NFT
      // at the listing script under this wallet's stake key with a datum that is not this
      // wallet's own is worth seeing.
      console.warn('NFT market: treated listing-script UTxO(s) as foreign', rejected);
    }
    return order.map(([, utxo]) => utxo);
  }

  /**
   * Login's UTxO set from the per-wallet DB, fast and with no server. A login that resumes the store a restarted worker
   * restored (resumeRestoredWallet) still holds the previous worker's set, so whatever this cannot
   * replace is emptied: no rows (a failed or interrupted write leaves none), an unreadable table, and
   * the halves a cache written before the partition was persisted does not hold. Sync fills them.
   */
  public async loadCachedUtxos() {
    try {
      const db = await this.getDb();
      const table = db.table('utxos');
      const rows = await table.toArray();
      if (rows && rows.length > 0) {
        debugLog(`📦 Loading ${rows.length} persisted UTxOs from DB`);

        // Both halves go back through applyUtxos, which re-runs classifyUtxoAddress over
        // them — the cache supplies the UTxOs, never the verdict.
        const { utxos, partitionKnown } = readCachedUtxoRows(rows);
        if (!partitionKnown) WalletStore.clearUtxoHoldings();
        await this.applyUtxos(utxos, false, partitionKnown);
        return;
      }
    } catch (e) {
      debugLog('Failed to load cached UTxOs:', e);
    }
    WalletStore.clearUtxoHoldings();
  }

  /**
   * Load persisted keys from per-wallet DB so the receive dialog works before first sync.
   *
   * With no row to load, the keys are derived here instead. Once the subscription carries
   * no credentials (CIP-113, see subscriptionCredentials()), gero-sync names only addresses
   * that already have on-chain history, so for a wallet that has never been used it names
   * none and syncKeys() never runs: no receive address, no DRep ID, no stake key to sign
   * with. The derived set marks nothing as used, and the first sync that does name an
   * address replaces it. It is not persisted, so the cached row only ever holds keys a
   * sync resolved.
   *
   * A row missing a key's hash (an older build's) is derived again from the addresses it marks
   * used, so it keeps those and the gap scan past them: the signers sign nothing for a key whose
   * hash the key set doesn't carry. A wallet that can't derive its own keys keeps the row it has.
   */
  public async loadCachedKeys() {
    let cached: Keys | undefined;
    try {
      const db = await this.getDb();
      const table = db.table('addresses');
      const row = await table.where({ address: this.publicKey }).first();
      cached = row?.resolvedKeys;
    } catch (e) {
      debugLog('Failed to load cached keys:', e);
    }
    // A complete row (or a watch wallet's) is used as it is, with no derivation.
    const derives = cached && (this.type === WalletType.Watch || carriesSigningCreds(cached)) ? null : this.derivesOwnAddress();
    if (cached && !derives) {
      debugLog('🔑 Loading cached keys from DB');
      WalletStore.setKeys(cached);
      return;
    }
    if (!derives) return;
    debugLog(cached ? '🔑 Cached keys lack key hashes; deriving them locally' : '🔑 No cached keys; deriving them locally');
    const used = [...(cached?.payment ?? []), ...(cached?.change ?? [])].flatMap((key) => (key?.used && key.address ? [key.address] : []));
    WalletStore.setKeys(this.resolvePathsForMissingAddresses(used));
  }

  /**
   * Whether resolvePathsForMissingAddresses() yields this wallet's own addresses: a watch
   * wallet's are built from the watched address, an HD wallet's from its xpub. A legacy
   * Google wallet's address comes from a contract instead, and keys derived from the xpub
   * would offer the user an address this wallet does not sync.
   */
  private derivesOwnAddress(): boolean {
    if (this.chain === Blockchain.BITCOIN || this.chain === Blockchain.MIDNIGHT) return false;
    if (this.type === WalletType.Watch) return true;
    try {
      return getAddress(this.publicKey, this.chain, this.network, 0).toBech32() === this.baseAddress;
    } catch {
      return false;
    }
  }

  /**
   * Hydrate the persisted account into the store on login so the balance and
   * empty-state reflect the last-known state immediately, instead of flashing
   * the empty "Add tADA" state until the first network SYNC arrives (which then
   * refines it with rewards/withdrawable). Fast — no server needed.
   */
  public async loadCachedAccount() {
    try {
      const acc = await this.getAccountInfo();
      if (!acc || acc.controlled_amount == null) return;
      debugLog(`👤 Loading persisted account from DB (controlled=${acc.controlled_amount})`);
      WalletStore.setAccount(acc as Account);
      // Login only needs a display balance. Writing the cached row back here can
      // undo a stake refresh that committed while the cache was loading.
      this.synthesizeLovelace(acc);
    } catch (e) {
      debugLog('Failed to load cached account:', e);
    }
  }

  setAssets(utxos?: Cardano.Utxo[]) {
    if (!utxos) {
      return;
    }
    const assets = {};
    let adaBalance: bigint = 0n;
    utxos.values().forEach((utxo: Cardano.Utxo) => {
      adaBalance += utxo[1].value.coins;
      utxo[1].value.assets?.forEach((quantity, unit) => {
        if (!assets[unit]) {
          const policyId = Cardano.AssetId.getPolicyId(unit);
          const assetName = Cardano.AssetId.getAssetName(unit);
          assets[unit] = {
            quantity: 0n,
            policy_id: policyId,
            asset_name: assetName,
            unit,
            fingerprint: Cardano.AssetFingerprint.fromParts(policyId, assetName),
          };
        }
        assets[unit].quantity += quantity;
      });
    });
    if (adaBalance > 0) {
      const network = networks.resolveNetwork(this.chain, this.network);
      assets['lovelace'] = {
        unit: 'lovelace',
        name: network?.currencyName,
        policy_id: '',
        img: network?.currencyImage,
        quantity: adaBalance,
        metadata: {
          name: network?.currencyName,
          ticker: network?.currencyTicker,
          description: network?.currencyDescription,
          logo: network?.currencyImage,
          decimals: 6,
        },
        risk: 'AAA',
        verified: true,
        onchain_metadata: null,
      };
    }

    // Classify assets into fungible Tokens vs non-fungible Collectibles.
    // Fungibility, not metadata presence, is the real signal: an NFT has an
    // on-chain supply of 1, so any asset held in quantity > 1 is fungible and
    // belongs under Tokens even when it has no off-chain registry metadata
    // (common for new/community tokens). Only a single-unit asset without
    // registry metadata is treated as a collectible.
    const isCollectible = (resolved: { quantity?: string | number; metadata?: unknown }): boolean => {
      const qty = Number(resolved.quantity);
      if (Number.isFinite(qty) && qty > 1) return false; // fungible -> Token
      return !resolved.metadata;
    };

    const tokens: Record<string, unknown> = {};
    const collections = {};
    for (const [unit, asset] of Object.entries(assets)) {
      const resolved = unit === 'lovelace' ? asset : resolveAsset(asset);
      if (!isCollectible(resolved)) {
        tokens[unit] = resolved;
        continue;
      }

      const policy = resolved.policy_id;
      const collection = (collections[policy] ??= {
        items: [],
        name: findCollectionName(resolved),
        img: resolved.img,
        quantity: 0,
        isScam: resolved.isScam,
      });
      collection.items.push(resolved);
      collection.quantity += Number(resolved.quantity);
      const description = findCollectionDescription(resolved);
      if (description) collection.description = description;
    }

    if (DEBUG_ENABLED) {
      const entries = Object.entries(tokens) as [string, { metadata?: { decimals?: number } }][];
      const noMeta = entries.filter(([unit, t]) => unit !== 'lovelace' && !t.metadata);
      debugLog(`🔬 setAssets: built ${entries.length} tokens; withoutMetadata=${noMeta.length}${noMeta.length ? ` sample=${noMeta[0][0].slice(0, 20)}…` : ''}; networkAssetMapSize=${Object.keys(NetworkStore.state.assets || {}).length}`);
    }

    WalletStore.setTokens(tokens);

    // Publish empty collections too, so selling the last NFT clears the picker and playlist.
    Object.values(collections).forEach(collection => {
      const items = collection['items'];
      if (items[0]['policy_id'] === 'f0ff48bbb7bbe9d59a40f1ce90e9e9d0ff5002ec48f232b49ca0fb9a') {
        collection['name'] = 'adaHandle';
      } else if (items[0]['policy_id'] === '85152e10643c1440ba2ba817e3dd1faf7bd7296a8b605efd0f0f2d18') {
        collection['name'] = 'MusicBox Dimensions';
      } else if (!collection['name']) {
        if (items.some(item => item['onchain_metadata'])) {
          collection['name'] = longestCommonStartingSubstring(
            items
              .filter(
                item =>
                  item['onchain_metadata'] &&
                  item['onchain_metadata'][
                    Object.keys(item['onchain_metadata']).find(key => key.toLowerCase() === 'name')
                  ]
              )
              .map(
                item =>
                  item['onchain_metadata'][
                    Object.keys(item['onchain_metadata']).find(key => key.toLowerCase() === 'name')
                  ]
              )
          );
        }
        if (!collection['name']) {
          collection['name'] = longestCommonStartingSubstring(
            items.map(item => item[Object.keys(item).find(key => key.toLowerCase() === 'name')]).filter(item => !!item)
          );
        }
        if (!collection['name']) {
          collection['name'] = items[0]['policy_id'];
        }
      }
      if (Array.isArray(collection['name'])) {
        collection['name'] = collection['name'].join(' ');
      }
    });
    WalletStore.setCollections(collections);
    MusicStore.resolveMusicPlaylist(Object.values(collections));
  }

  public async loadTransactions() {
    return this.loaderFactory.load('transactions');
  }

  /**
   * Trigger a resync operation to clear old data and fetch fresh data
   * Used for migration scenarios when data format changes
   */
  public async triggerResync(): Promise<void> {
    console.log('🔄 Starting migration resync...');
    try {
      await this.syncService.resync();
      console.log('✅ Migration resync completed successfully');
    } catch (error) {
      console.error('❌ Migration resync failed:', error);
      throw error;
    }
  }

  async getLastSyncInfo() {
    return this.getDb()
      .then(async db => {
        const syncTable = db.table('sync');
        if (!syncTable) throw new Error('No Sync table.');
        const rows = await syncTable.toArray();
        if (rows.length > 0) {
          return rows[0];
        } else {
          return null;
        }
      })
      .catch(err => {
        console.error(`Failed to open database: ${err.stack || err}`);
      });
  }

  /** Publish a complete replacement with its checkpoint in one Dexie commit. */
  async replaceHistory(
    transactions: Parameters<typeof convertTransactionsForStorage>[0],
    block: { height: number; hash: string },
    isCurrent: () => boolean
  ): Promise<void> {
    const assertCurrent = () => {
      if (!isCurrent()) throw new Error('Resync superseded');
    };
    assertCurrent();
    const rows = convertTransactionsForStorage(transactions, WalletStore.state.utxos as Cardano.Utxo[]);
    const ids = new Set<string>();
    for (const row of rows) {
      if (!row.id || !/^[0-9a-f]{64}$/i.test(row.id) || ids.has(row.id) ||
          !Array.isArray(row.utxo?.inputs) || !Array.isArray(row.utxo?.outputs)) {
        throw new Error('Invalid transaction in history snapshot');
      }
      ids.add(row.id);
    }

    const db = await this.getDb();
    const history = db.table('transactions');
    const sync = db.table('sync');
    await db.transaction('rw', history, sync, async () => {
      const checkpoint = await sync.get(1);
      if (checkpoint?.height > block.height) throw new Error('Newer checkpoint already committed');
      // A pending send may arrive while the server is preparing the snapshot.
      // Keep it until confirmed, retaining its body on a thin confirmation.
      const pending = await history.filter(tx => tx.pending === true).toArray();
      const pendingById = new Map(pending.map(tx => [tx.id, tx]));
      const next = rows.map(row => mergeTxRecord(pendingById.get(row.id), row));
      next.push(...pending.filter(tx => !ids.has(tx.id)));
      assertCurrent();
      await history.clear();
      if (next.length) await history.bulkPut(next);
      await sync.put({ ...block, id: 1 });
      assertCurrent();
    });
  }

  async setLastSyncInfo(tip: Tip): Promise<void> {
    await this.getDb()
      .then(db => {
        const syncTable = db.table('sync');
        if (!syncTable) throw new Error('No Sync table.');
        return syncTable.put({ id: 1, ...tip });
      })
      .catch(err => {
        console.error(`Failed to open database: ${err.stack || err}`);
      });
  }

  async getAccountInfo(): Promise<AccountInfoRow | undefined> {
    return this.getDb()
      .then(async db => {
        const accountTable = db.table('account');
        if (!accountTable) throw new Error('No Account table.');
        return accountTable.where({ walletId: this.id }).first();
      })
      .catch(err => {
        debugLog(`Failed to open database: ${err.stack || err}`);
        return undefined;
      });
  }

  /**
   * Merges `update` over the stored account row. `update` is either the fields to merge, or an
   * updater that derives them from the row as stored at write time (see AccountInfoUpdater).
   * The read, the merge and the `put` run in one read/write transaction on `account`, so a
   * concurrent write of the row lands entirely before (and is what the merge reads) or after.
   */
  async setAccountInfo(update: AccountInfoRow | AccountInfoUpdater): Promise<unknown> {
    let accountInfo: AccountInfoRow | undefined;
    let acc: AccountInfoRow | undefined;
    let accountInfoId: unknown;
    try {
      // Resolved before the transaction: inside it, only Dexie operations are awaited.
      const db = await this.getDb();
      const accountTable = db.table('account');
      await db.transaction('rw', accountTable, async () => {
        const resAccount: AccountInfoRow | undefined = await accountTable.where({ walletId: this.id }).first();
        accountInfo = typeof update === 'function' ? update(resAccount) : update;
        if (accountInfo === undefined) return; // the updater found nothing to change
        acc = this.mergeAccountInfo(resAccount, accountInfo);
        accountInfoId = await accountTable.put(acc);
      });
    } catch (err) {
      console.error(`${(err as Error)?.stack || err}`);
      // As before: an object update still synthesizes and returns its merge when the row could
      // not be read or written. An updater that never ran has nothing to apply.
      if (accountInfo === undefined && typeof update !== 'function') accountInfo = update;
      if (accountInfo !== undefined && acc === undefined) acc = this.mergeAccountInfo(undefined, accountInfo);
    }
    if (accountInfo === undefined || acc === undefined) return undefined;

    if (accountInfo.controlled_amount != null) this.synthesizeLovelace(acc);
    return { id: accountInfoId, ...acc };
  }

  private synthesizeLovelace(acc: AccountInfoRow): void {
    if (WalletStore.state.utxos.length > 0) return;
    // The account total covers the whole stake address, CIP-113 UTxOs included, so the
    // synthesized balance uses the spendable share — otherwise it would count the locked
    // lovelace a second time alongside the locked row in useHoldingsValuation. The total
    // counts the withdrawable rewards too, which are in no UTxO and come off the same way.
    const spendable = spendableControlledAmount(acc.controlled_amount, acc.withdrawable_amount);
    if (spendable !== '0') {
      const network = networks.resolveNetwork(this.chain, this.network);
      WalletStore.setTokens({
        lovelace: {
          unit: 'lovelace',
          name: network?.currencyName,
          policy_id: '',
          img: network?.currencyImage,
          quantity: spendable,
          metadata: {
            name: network?.currencyName,
            ticker: network?.currencyTicker,
            description: network?.currencyDescription,
            logo: network?.currencyImage,
            decimals: 6,
          },
          risk: 'AAA',
          verified: true,
          onchain_metadata: null,
        },
      });
    }
  }

  private mergeAccountInfo(resAccount: AccountInfoRow | undefined, accountInfo: AccountInfoRow): AccountInfoRow {
    // MERGE over the stored row, never replace it. `put` writes a whole record,
    // and gero-sync's pushed account is a PARTIAL projection — the zero-filled
    // balance guard in sync.service is the same lesson learned once already. A
    // push that omits `drep_id` used to blank it, and because the account table
    // has a liveQuery subscription feeding walletStore, that reached the UI as a
    // delegation briefly disappearing and coming back: My governance flashed its
    // empty state, and every `!account.drep_id` gate (withdrawals, unstake,
    // auto-withdraw) saw an undelegated wallet for a moment.
    //
    // Absent is not cleared; null is. A field the server means to clear it sends
    // as null, which the spread still applies.
    const acc = {
      walletId: this.id,
      ...(resAccount ?? {}),
      ...accountInfo,
    };
    // The row's `controlled_amount` is the provider's stake-level total: the UTxOs under the
    // stake key plus the withdrawable rewards, which the store takes off again (see
    // spendableControlledAmount). An update that carries the rewards without a total (the
    // answer for an unregistered stake, api.getAccountInfo's 404 case) therefore moves the
    // total with them: left alone, the stored total would keep rewards the row no longer
    // names, and the balance would gain them until the next push.
    const movedTotal = totalAfterRewardsOnlyUpdate(resAccount, accountInfo);
    if (movedTotal !== undefined) acc.controlled_amount = movedTotal;
    if (resAccount) acc.id = resAccount.id;
    return acc;
  }

  async setAssets2(assets): Promise<void> {
    const blockchainDB: Dexie = await this.getBlockchainDb();
    const assetsTable = blockchainDB.table('assets');
    if (assetsTable) {
      assetsTable.bulkPut(assets);
    }
  }

  async setAccountRewards(res): Promise<void> {
    const db = await this.getDb();
    // Await durable writes and propagate failures so refresh can retry.
    await db.table('rewards').bulkPut(res);
  }

  /** A failed write leaves a history back-fill due for the next retry. */
  async setAccountTransactions(txs): Promise<boolean> {
    return this.getDb()
      .then(async db => {
        const txsTable = db.table('transactions');
        if (txsTable) {
          // Use centralized conversion logic from converter.ts
          const convertedTxs = convertTransactionsForStorage(txs, WalletStore.state.utxos as Cardano.Utxo[]);

          // Merge both persisted rows and earlier entries from the same response.
          const txIds = convertedTxs.map(tx => tx.id);
          await db.transaction('rw', txsTable, async () => {
            const existingTxs = await txsTable.where('id').anyOf(txIds).toArray();
            const existing = new Map<string, LegacyTxRecord>(existingTxs.map(tx => [tx.id, tx]));
            const updates = new Map<string, LegacyTxRecord>();
            for (const incoming of convertedTxs) {
              if (!incoming.id) continue;
              const stored = updates.get(incoming.id) ?? existing.get(incoming.id);
              const repeated = stored && this.chain === Blockchain.CARDANO ? repeatedConfirmation(stored, incoming) : undefined;
              if (repeated) {
                updates.set(incoming.id, repeated);
              } else if (stored?.otherConfirmations?.length && stored.cbor && !incoming.cbor && stored.block_hash && stored.block_hash === incoming.block_hash
                && !stored.pending && !incoming.pending) {
                // A later thin response for the same confirmed block cannot improve its signed row.
                continue;
              } else if (!stored || stored.pending !== incoming.pending || stored.tx_timestamp !== incoming.tx_timestamp
                || (!stored.cbor && incoming.cbor)) {
                const merged = mergeTxRecord(stored, incoming);
                updates.set(incoming.id, stored?.otherConfirmations && stored.block_hash === incoming.block_hash
                  ? { ...merged, otherConfirmations: stored.otherConfirmations } : merged);
              }
            }
            // The Dexie live query publishes committed rows to the wallet.
            if (updates.size) await txsTable.bulkPut([...updates.values()]);
          });
        }
        return !!txsTable;
      })
      .catch(err => {
        console.error(`Failed to store wallet transactions: ${err.stack || err}`);
        return false;
      });
  }

  async setEpochParams(epoch_params: Record<string, Record<string, unknown>>): Promise<void> {
    const blockchainDB: Dexie = await this.getBlockchainDb();
    const epochParamsTable = blockchainDB.table('epoch_params');
    const key = Object.keys(epoch_params)[0];
    if (epochParamsTable) {
      epochParamsTable.put({
        epoch: key,
        ...epoch_params[key],
      });
    }
  }

  resolvePathsForMissingAddresses(usedAddresses: string[]): Keys {
    if (this.type === WalletType.Watch) {
      // Watch wallets can't derive: build the key set straight from the
      // watched address plus the server-reported address list. Paths are
      // placeholders (no HD tree exists); creds are extracted per address so
      // ownership checks (isInternalTransfer, sent/received math) still work.
      const seen = new Set<string>();
      const payment: Key[] = [];
      for (const addr of [this.baseAddress, ...usedAddresses]) {
        if (!addr || seen.has(addr)) continue;
        seen.add(addr);
        try {
          const cred = keyHashFromAddress(addr);
          if (cred) payment.push({ address: addr, path: '', cred, used: true });
        } catch {
          continue;
        }
      }
      let stake: Key[] = [];
      if (this.stakeAddress) {
        try {
          const stakeCred = keyHashFromAddress(this.stakeAddress);
          if (stakeCred) stake = [{ address: this.stakeAddress, path: '', cred: stakeCred }];
        } catch {
          stake = [];
        }
      }
      return { stake, payment, change: [], ccCold: [], ccHot: [], drep129: [], drep105: [], script: [] };
    }
    // Hardware signers send these paths to the device, so they carry the record's account.
    const accountPath = cardanoAccountPath(this.accountIndex);
    const resolvedAddresses: Key[] = [];
    let addressIndex: number = 0; // Start from the first address index
    let consecutiveUnused: number = 0; // Track consecutive unused addresses
    const keys = {
      stake: [
        {
          address: this.stakeAddress,
          path: `${accountPath}/${ChainDerivations.CHIMERIC_ACCOUNT}/${addressIndex}`,
          cred: Hash28ByteBase16(getStakeKey(this.publicKey, 0).hash().hex()),
        },
      ],
      payment: [],
      change: [],
      ccCold: [
        {
          path: `${accountPath}/${ChainDerivations.CONSTITUTIONAL_COMMITTEE_COLD}/${addressIndex}`,
          cred: Hash28ByteBase16(getCcColdKey(this.publicKey, 0).hash().hex()),
        },
      ],
      ccHot: [
        {
          path: `${accountPath}/${ChainDerivations.CONSTITUTIONAL_COMMITTEE_HOT}/${addressIndex}`,
          cred: Hash28ByteBase16(getCcHotKey(this.publicKey, 0).hash().hex()),
        },
      ],
      drep129: [
        {
          address: getCip129DrepId(this.publicKey),
          path: `${accountPath}/${ChainDerivations.DREP}/${addressIndex}`,
          cred: Hash28ByteBase16(getDrepKey(this.publicKey, 0).hash().hex()),
        },
      ],
      drep105: [
        {
          address: getCip105DrepId(this.publicKey),
          path: `${accountPath}/${ChainDerivations.DREP}/${addressIndex}`,
          cred: Hash28ByteBase16(getDrepKey(this.publicKey, 0).hash().hex()),
        },
      ],
      script: [],
    };
    while (consecutiveUnused < BIP44_SCAN_SIZE) {
      const derivedAddress: string = this.deriveExternalAddressFromPath(addressIndex).toBech32();
      const internalDerivedAddress: string = this.deriveInternalAddressFromPath(addressIndex).toAddress().toBech32();
      let found: boolean = false;
      const derivedPaymentAddress = {
        address: derivedAddress,
        path: `${accountPath}/${ChainDerivations.EXTERNAL}/${addressIndex}`,
        cred: keyHashFromAddress(derivedAddress),
        used: false,
      };
      if (usedAddresses.includes(derivedAddress)) {
        resolvedAddresses.push(derivedPaymentAddress);
        consecutiveUnused = 0;
        derivedPaymentAddress.used = true;
        found = true;
      }
      keys.payment.push(derivedPaymentAddress);
      const derivedChangeAddress = {
        address: internalDerivedAddress,
        path: `${accountPath}/${ChainDerivations.INTERNAL}/${addressIndex}`,
        cred: keyHashFromAddress(internalDerivedAddress),
        used: false,
      };
      if (usedAddresses.includes(internalDerivedAddress)) {
        resolvedAddresses.push(derivedChangeAddress);
        consecutiveUnused = 0;
        derivedChangeAddress.used = true;
        found = true;
      }
      keys.change.push(derivedChangeAddress);
      if (!found) {
        consecutiveUnused++; // Increment unused address counter if no match is found
      }
      // Early exit optimization: If we've found all used addresses AND scanned 20 consecutive
      // unused addresses after the last used one, we can stop early.
      // This maintains BIP44 gap limit compliance while avoiding unnecessary scanning.
      if (usedAddresses.length > 0 &&
          usedAddresses.length === resolvedAddresses.length &&
          consecutiveUnused >= BIP44_SCAN_SIZE) {
        break;
      }
      addressIndex++; // Move to the next address index
    }
    return keys;
  }

  deriveExternalAddressFromPath(addressIndex: number): Cardano.Address {
    return getAddress(this.publicKey, this.chain, this.network, addressIndex);
  }

  deriveInternalAddressFromPath(addressIndex) {
    return Cardano.BaseAddress.fromCredentials(
      this.networkId(),
      {
        type: Cardano.CredentialType.KeyHash,
        hash: Hash28ByteBase16(this.paymentKeyInternal(addressIndex).hash().hex()),
      },
      {
        type: Cardano.CredentialType.KeyHash,
        hash: Hash28ByteBase16(this.stakeKey().hash().hex()),
      }
    );
  }

  paymentKeyExternal(index: number): Ed25519PublicKey {
    return getPaymentKeyExternal(this.publicKey, index);
  }

  paymentKeyInternal(index: number): Ed25519PublicKey {
    return getPaymentKeyInternal(this.publicKey, index);
  }

  /**
   * Current credential derivation range (indices 0..N-1 per chain). Grown by
   * expandCredentialsIfNeeded and stored per wallet (saveCredentialRange), so a restarted
   * worker subscribes with it at once instead of growing, and re-subscribing, all over again.
   */
  private credentialRange = INITIAL_CREDENTIAL_RANGE;

  /** History the addresses added by a grown range still owe, or null (see saveCredentialRange). */
  private historyBackfill: HistoryBackfill | null = null;

  private static readonly CREDENTIAL_RANGE_CONFIG_KEY = 'cardanoCredentialRange';
  private static readonly HISTORY_BACKFILL_CONFIG_KEY = 'cardanoHistoryBackfill';

  /**
   * Restore the range a previous worker grew this wallet's keys to, and any history back-fill
   * it still owed. Call before subscriptionCredentials() and the UTxO partition. Never shrinks
   * the range, and ignores a stored value it cannot read.
   */
  async loadCredentialRange(): Promise<void> {
    try {
      const config = (await this.getDb()).table('config');
      const [range, backfill] = await Promise.all([
        config.where({ key: WalletBg.CREDENTIAL_RANGE_CONFIG_KEY }).first(),
        config.where({ key: WalletBg.HISTORY_BACKFILL_CONFIG_KEY }).first(),
      ]);
      const stored = Number(range?.value);
      if (Number.isSafeInteger(stored) && stored > this.credentialRange) {
        this.credentialRange = Math.min(stored, MAX_CREDENTIAL_RANGE);
      }
      const owed = backfill?.value ? JSON.parse(backfill.value) : null;
      if (owed && Number.isSafeInteger(owed.attempts) && Number.isSafeInteger(owed.lastAttemptAt)) {
        this.historyBackfill = { attempts: owed.attempts, lastAttemptAt: owed.lastAttemptAt };
      }
    } catch (e) {
      debugLog('Could not restore the credential range', e);
    }
  }

  /**
   * Store the range expandCredentialsIfNeeded grew to. With `historyOwed` (the SUBSCRIBE set
   * changed), also record that the addresses it added still owe their history: gero-sync sends
   * an address's earlier transactions only in a replay from block 0. A back-fill already owed
   * stays as it is, back-off included: whenever it runs, it replays with the whole current set.
   * Never fails the sync: what cannot be stored still holds for this worker.
   */
  async saveCredentialRange(historyOwed: boolean): Promise<void> {
    if (historyOwed && !this.historyBackfill) {
      this.historyBackfill = { attempts: 0, lastAttemptAt: 0 };
    }
    try {
      // A restart with just the larger range would never rediscover the missing history.
      const db = await this.getDb();
      const config = db.table('config');
      await db.transaction('rw', config, async () => {
        await config.put({ key: WalletBg.CREDENTIAL_RANGE_CONFIG_KEY, value: String(this.credentialRange) });
        if (this.historyBackfill) {
          await config.put({ key: WalletBg.HISTORY_BACKFILL_CONFIG_KEY, value: JSON.stringify(this.historyBackfill) });
        }
      });
    } catch (e) {
      debugLog('Could not store the credential range', e);
    }
  }

  /**
   * Whether an owed back-fill may be asked for now. The first try is at once; each later one
   * waits HISTORY_BACKFILL_RETRY_MS, doubling up to HISTORY_BACKFILL_MAX_RETRY_MS. A replay
   * that never finishes inside one worker lifetime is so retried a few times a day at most,
   * never on every worker start.
   */
  historyBackfillDue(now = Date.now()): boolean {
    const owed = this.historyBackfill;
    if (!owed) return false;
    if (owed.attempts === 0) return true;
    const wait = Math.min(HISTORY_BACKFILL_RETRY_MS * 2 ** (owed.attempts - 1), HISTORY_BACKFILL_MAX_RETRY_MS);
    return now >= owed.lastAttemptAt + wait;
  }

  /** Counts a back-fill try as its SUBSCRIBE goes out, so a worker killed mid-replay has used it. */
  async noteHistoryBackfillStarted(now = Date.now()): Promise<void> {
    const attempts = (this.historyBackfill?.attempts ?? 0) + 1;
    await this.storeHistoryBackfill({ attempts, lastAttemptAt: now });
  }

  /** The back-fill's replay was stored: nothing is owed any more. */
  async completeHistoryBackfill(): Promise<void> {
    if (!this.historyBackfill) return;
    this.historyBackfill = null;
    try {
      await (await this.getDb()).table('config').where({ key: WalletBg.HISTORY_BACKFILL_CONFIG_KEY }).delete();
    } catch (e) {
      debugLog('Could not clear the owed history back-fill', e); // a later start replays once more
    }
  }

  private async storeHistoryBackfill(owed: HistoryBackfill): Promise<void> {
    this.historyBackfill = owed;
    try {
      await setWalletConfiguration(this.id, WalletBg.HISTORY_BACKFILL_CONFIG_KEY, JSON.stringify(owed));
    } catch (e) {
      debugLog('Could not store the owed history back-fill', e);
    }
  }

  /**
   * Derive payment credential hashes (blake2b-224) for external and internal chains.
   */
  derivePaymentCredentials(): string[] {
    if (this.type === WalletType.Watch) {
      // No xpub to derive from — credentials are the watched address's payment
      // key hash plus any creds absorbed from server-reported addresses
      const credentials = new Set<string>(this.watchCredentials);
      try {
        const own = keyHashFromAddress(this.baseAddress);
        if (own) credentials.add(own);
      } catch {
        // unparseable address — leave only absorbed creds
      }
      return Array.from(credentials);
    }
    const credentials: string[] = [];
    for (let i = 0; i < this.credentialRange; i++) {
      credentials.push(getPaymentKeyExternal(this.publicKey, i).hash().hex());
    }
    for (let i = 0; i < this.credentialRange; i++) {
      credentials.push(getPaymentKeyInternal(this.publicKey, i).hash().hex());
    }
    return credentials;
  }

  /**
   * Check if server-provided addresses are all covered by current credentials.
   * If not, expand the range and return the new full set. Returns null if no expansion needed.
   */
  expandCredentialsIfNeeded(serverAddresses: string[]): string[] | null {
    if (!serverAddresses || serverAddresses.length === 0) return null;

    if (this.type === WalletType.Watch) {
      // Watch wallets can't derive sibling addresses — absorb every
      // server-reported address's payment cred instead. Converges: the
      // resubscribe triggered by a non-null return replays the same address
      // set, which then adds nothing and returns null.
      //
      // The absorbed creds feed the client-side partition, but the resubscribe
      // still has to go through subscriptionCredentials(): resubscribe() REPLACES
      // the socket's set, so returning the raw payment creds here would swap the
      // empty CIP-113 subscription for an allowlist that never matches the
      // programmable-token script address, and the next push would drop them.
      let added = false;
      for (const addr of serverAddresses) {
        // Key credentials only, as on the HD branch below. With the CIP-113 filter
        // off the server also reports the programmable-token SCRIPT address; absorbing
        // its hash would make classifyUtxoAddress call those UTxOs spendable.
        const cred = paymentKeyHash(addr);
        if (cred && !this.watchCredentials.has(cred)) {
          this.watchCredentials.add(cred);
          added = true;
        }
      }
      if (!added) return null;
      this.reaccountProgrammableHistory();
      return this.subscriptionCredentials();
    }

    const currentCreds = new Set(this.derivePaymentCredentials());
    const uncovered = new Set<string>();

    for (const addr of serverAddresses) {
      try {
        const parsed = Cardano.Address.fromString(addr);
        const baseAddr = parsed?.asBase();
        if (!baseAddr) continue;
        const paymentCred = baseAddr.getPaymentCredential();
        // Only KEY credentials are BIP44-derivable. Any script address sharing this
        // wallet's stake credential can never be covered, and treating one as
        // "not yet derived" spins the range to its cap and resyncs forever.
        if (paymentCred.type === Cardano.CredentialType.ScriptHash) continue;
        if (!currentCreds.has(paymentCred.hash)) uncovered.add(paymentCred.hash);
      } catch {
        continue;
      }
    }

    if (uncovered.size === 0) return null;

    // At the cap, returning a set makes the caller resubscribe from block 0 forever.
    if (this.credentialRange >= MAX_CREDENTIAL_RANGE) {
      debugLog(`🔑 Credential range already at cap (${this.credentialRange}); not resubscribing`);
      return null;
    }
    // One step to a range covering the highest key reported, so the SUBSCRIBE set changes once:
    // each growth used to re-subscribe, and doubling took up to five rounds to reach a key.
    // Still in doublings of the current range, which leaves room for the keys used next. A key
    // not found below the cap (an address built with another wallet's payment key) takes it there.
    let next = this.credentialRange;
    while (uncovered.size > 0 && next < MAX_CREDENTIAL_RANGE) {
      for (let i = next; i < next * 2 && i < MAX_CREDENTIAL_RANGE; i++) {
        uncovered.delete(getPaymentKeyExternal(this.publicKey, i).hash().hex());
        uncovered.delete(getPaymentKeyInternal(this.publicKey, i).hash().hex());
      }
      next = Math.min(next * 2, MAX_CREDENTIAL_RANGE);
    }
    this.credentialRange = next;
    debugLog(`🔑 Expanding credential range to ${this.credentialRange} per chain`);
    this.reaccountProgrammableHistory();
    return this.subscriptionCredentials();
  }

  /**
   * Re-run history accounting after this wallet's keys grew. Which CIP-113 addresses count as
   * its own (ownProgrammableAddressMatcher) depends on them, and the loader only recalculates
   * when the transactions table changes: a receipt cached at login under a key past the
   * initial range would otherwise stay an empty row, because the resubscribe that follows
   * repeats the same confirmed transactions and writes nothing.
   */
  private reaccountProgrammableHistory(): void {
    if (this.programmableBaseScriptHashes().size === 0) return;
    // Only a running history: one not loaded yet will read with the grown keys when it starts.
    const loader = this.loaderFactory?.getLoader('transactions');
    if (!loader?.isSubscribed()) return;
    loader.unsubscribe();
    this.loadTransactions().catch((e) => debugLog('CIP-113: could not re-account transaction history', e));
  }

  /**
   * Credential list for the gero-sync SUBSCRIBE.
   *
   * A non-empty list is a strict allowlist: the server returns only UTxOs at addresses
   * whose payment credential is in it, and it never matches the CIP-113 script address
   * (adding the script hash returns nothing — verified against the live endpoint), nor the
   * Gero listing script's: so a network with either configured empties it. An empty list
   * disables the filter so the server resolves by stake address instead, and
   * classifyUtxoAddress does the filtering client-side.
   *
   * Networks with neither a CIP-113 nor a market deployment take the non-empty branch, so the
   * server-side filter stays active there exactly as it does for any other credential list.
   *
   * The empty list loses no UTxO the allowlist returned. Verified against mainnet gero-sync
   * on 2026-10-07: the allowlist only FILTERS the stake-anchored set and never reaches past
   * it — an allowlist naming a funded enterprise address's payment key returned none of its
   * UTxOs. So own-payment-key addresses outside this stake address (enterprise, or another
   * stake part) are not synced either way; that is a pre-existing gap, not a CIP-113 one.
   * Single source of truth: resubscribe() REPLACES the socket's credential set.
   *
   * What it does lose is the `addresses` echo. With credentials, gero-sync builds one
   * address per credential; without, it names only addresses that have on-chain history,
   * which for a never-used wallet is none (verified on preprod and mainnet, 2026-10-13).
   * loadCachedKeys() derives that wallet's keys itself.
   *
   * This covers only the stake-key CIP-113 convention: the SUBSCRIBE is anchored on this
   * wallet's stake address, so gero-sync fans out over addresses sharing that stake
   * credential. An address built the other way round (delegation slot holding a PAYMENT key
   * hash, as Minswap V3 pays) resolves to a different reward account. Those are named
   * explicitly in the SUBSCRIBE's `programmableAddresses` (programmableSubscriptionAddresses())
   * and gero-sync merges their UTxOs into the same full set.
   */
  subscriptionCredentials(): string[] {
    if (this.programmableBaseScriptHashes().size > 0) return [];
    // The Gero listing contract is the same case: its script hash is never a payment key hash,
    // so a payment-key allowlist can never return the user's own listings. With it configured,
    // the server resolves by stake address and classifyUtxoAddress filters client-side.
    if (this.listedScriptHashes().size > 0) return [];
    // Same for an allowlisted dApp staking contract: a script hash is never a payment key hash.
    if (this.dappStakingScriptHashes().size > 0) return [];
    return this.derivePaymentCredentials();
  }

  stakeKey(): Ed25519PublicKey {
    return getStakeKey(this.publicKey, 0);
  }

  /**
   * Decrypt root private key (supports both password and PRF encryption)
   *
   * @param password - Spending password (may be optional for PRF wallets without passwordUnlockEnabled)
   * @returns Promise<Bip32PrivateKey> - Decrypted root private key
   * @throws Error if decryption fails or password is incorrect
   */
  private async decryptRootPrivateKey(password?: string): Promise<Bip32PrivateKey> {
    if (this.encryptionMethod === 'prf') {
      // ============================================================================
      // PRF DECRYPTION MODE
      // ============================================================================

      if (!this.prfEncryptedPrivateKey || !this.webAuthnCredentialId) {
        throw new Error('PRF wallet missing required encrypted data or credential ID');
      }

      // Step 1: Verify spending password if required (password unlock enabled)
      if (this.prfSpendingPassword) {
        if (!password) {
          throw ERROR.wrongPassword; // Password required but not provided
        }

        if (!(await this.verifySpendingPassword(password))) {
          throw ERROR.wrongPassword;
        }
      }

      // Step 2: Decrypt private key with PRF (requires biometric authentication)
      const { decryptPrivateKeyWithPrf } = await import('@/shared/utils/webauthn-prf');

      try {
        const privateKeyBytes = await decryptPrivateKeyWithPrf(
          this.prfEncryptedPrivateKey,
          this.webAuthnCredentialId,
          this.secretsWalletId.toString()
        );

        return Bip32PrivateKey.fromBytes(privateKeyBytes);
      } catch (error) {
        // User cancelled or PRF evaluation failed
        if ((error as Error).message?.includes('cancelled')) {
          throw new Error('Biometric authentication was cancelled');
        }
        throw new Error(`Failed to decrypt private key with PRF: ${(error as Error).message}`);
      }

    } else {
      // ============================================================================
      // PASSWORD DECRYPTION MODE (EXISTING)
      // ============================================================================

      if (!password) {
        throw ERROR.wrongPassword;
      }

      const buffer = await withUnlockThrottle(this.secretsWalletId, async () => {
        try {
          return decryptPrivateKey(this.encryptedPrivateKey, password);
        } catch {
          throw ERROR.wrongPassword;
        }
      }, { rejected: () => false });
      // Silent upgrade of stored secrets. Non-blocking: a failed rewrite must
      // never break signing; it retries on the next password decrypt.
      void this.upgradeStoredSecrets(buffer, password);
      return Bip32PrivateKey.fromBytes(buffer);
    }
  }

  /**
   * Which upgrade this session already found complete, so later signs skip the
   * check: 'gpw2' (everything migrated, flag on) or 'gpw1' (no CryptoJS text blob
   * left, flag off). A flag flip to on still runs the gpw2 migration once.
   */
  private storedSecretsCurrent: 'gpw1' | 'gpw2' | null = null;

  /**
   * Upgrade stored secrets after a successful password decrypt. With
   * `isKeyEnvelopeV2Enabled` on, every password secret of the wallet moves to
   * `gpw2` (see `secretMigration.ts`). With it off, the legacy nested root-key
   * blob is rewritten to raw PBKDF2 hex and the old CryptoJS text blobs
   * (mnemonic, 2FA data, legacy PIN hash) are re-sealed as `gpw1`.
   */
  private async upgradeStoredSecrets(rootKeyBuffer: Buffer, password: string): Promise<void> {
    if (this.storedSecretsCurrent === 'gpw2') return;
    try {
      const done = (outcome: string) => outcome === 'migrated' || outcome === 'already-current' || outcome === 'not-applicable';
      if (!(await refreshEnvelopeV2Flag())) {
        if (this.storedSecretsCurrent === 'gpw1') return;
        if (isLegacyNestedKey(this.encryptedPrivateKey)) {
          await this.migrateEncryptedPrivateKeyFormat(rootKeyBuffer, password);
        }
        const legacy = await upgradeLegacyTextSecrets(this.secretsWalletId, password);
        if (legacy.encryptedMnemonic) this.encryptedMnemonic = legacy.encryptedMnemonic;
        if (done(legacy.outcome)) this.storedSecretsCurrent = 'gpw1';
        return;
      }
      const result = await migrateWalletSecrets(this.secretsWalletId, password);
      if (result.encryptedPrivateKey) this.encryptedPrivateKey = result.encryptedPrivateKey;
      if (result.encryptedMnemonic) this.encryptedMnemonic = result.encryptedMnemonic;
      if (done(result.outcome)) this.storedSecretsCurrent = 'gpw2';
    } catch (e) {
      debugLog('🔐 Stored-secret upgrade deferred (will retry on next unlock):', e);
    }
  }

  /**
   * Silently re-encrypt a legacy root-key blob into the current strong format.
   *
   * Legacy blobs wrapped the strong ChaCha20/PBKDF2 ciphertext in a weak crypto-ts
   * (MD5, 1-iter) outer layer under the same password, negating the KDF cost. This
   * rewrites the stored blob to the single strong layer on first password unlock,
   * once per wallet (subsequent unlocks see raw-hex and skip). Best-effort: any
   * failure is swallowed so it can never interfere with signing.
   */
  private async migrateEncryptedPrivateKeyFormat(rootKeyBuffer: Buffer, password: string): Promise<void> {
    try {
      const upgraded = encryptWithPassword(password, rootKeyBuffer.toString('hex'));
      const { migrateEncryptedPrivateKey } = await import('@/db/gero-db');
      await migrateEncryptedPrivateKey(this.secretsWalletId, upgraded);
      this.encryptedPrivateKey = upgraded;
      debugLog(`🔐 Migrated wallet ${this.id} private key to hardened KDF format`);
    } catch (e) {
      debugLog('🔐 Private-key KDF migration deferred (will retry on next unlock):', e);
    }
  }

  async requestAccountKey(
    type: 'stake' | 'payment' | 'change' | 'drep',
    password: string,
    index: number,
  ): Promise<Ed25519PrivateKey> {
    // Decrypt root private key (supports both password and PRF encryption)
    const rootKey = await this.decryptRootPrivateKey(password);

    return this.deriveAccountKey(rootKey, type, index);
  }

  /**
   * Derive an account key from pre-decrypted root private key bytes (PRF
   * wallets — the root key was already decrypted in the browser context via
   * the WebAuthn PRF extension, mirroring signTx's privateKeyBytes path).
   *
   * Uses the SAME derivation as requestAccountKey; the only difference is the
   * root key comes from Bip32PrivateKey.fromBytes() instead of decrypt.
   */
  private requestAccountKeyFromBytes(
    type: 'stake' | 'payment' | 'change' | 'drep',
    privateKeyBytes: Uint8Array,
    index: number,
  ): Ed25519PrivateKey {
    const rootKey: Bip32PrivateKey = Bip32PrivateKey.fromBytes(privateKeyBytes);
    return this.deriveAccountKey(rootKey, type, index);
  }

  /**
   * Shared CIP-1852 derivation used by both the password (requestAccountKey)
   * and PRF (requestAccountKeyFromBytes) paths. Keeps the two byte-for-byte
   * identical so PRF signatures match password signatures.
   */
  private deriveAccountKey(
    rootKey: Bip32PrivateKey,
    type: 'stake' | 'payment' | 'change' | 'drep',
    index: number,
  ): Ed25519PrivateKey {
    const accountKey: Bip32PrivateKey = deriveSigningAccountKey(rootKey, this.accountIndex, this.publicKey);

    // Derive specific key type
    if (type === 'stake') {
      return accountKey.derive([ChainDerivations.CHIMERIC_ACCOUNT, index]).toRawKey();
    } else if (type === 'payment') {
      return accountKey.derive([ChainDerivations.EXTERNAL, index]).toRawKey()
    } else if (type === 'change') {
      return accountKey.derive([ChainDerivations.INTERNAL, index]).toRawKey()
    } else { //drep
      return accountKey.derive([ChainDerivations.DREP, index]).toRawKey()
    }
  }

  async restore(tip: Tip): Promise<void> {
    const prevAccountInfo = await this.getAccountInfo();

    // Create an array to hold the promises that need to be awaited
    const promises = [];

    // Sync account info and handle rewards and transactions
    promises.push(
      this.syncService.syncAccountInfo().then(async accountInfo => {
        if (accountInfo) {
          if (!prevAccountInfo || Number(prevAccountInfo.rewards_sum) != Number(accountInfo.rewards_sum)) {
            await this.syncService.syncAccountRewards();
          }
          if (
            !prevAccountInfo ||
            Number(prevAccountInfo.controlled_amount) != Number(accountInfo.controlled_amount) /* TODO Add Pool ID ?*/
          ) {
            await this.syncService.syncAccountTransactions(0);
          }
        }
      })
    );

    // Wait for all promises to complete
    await Promise.all(promises);

    // Set the last sync info once everything is done
    await this.setLastSyncInfo(tip);
  }

  /**
   * Fetch Bitcoin UTXOs from the Bitcoin API
   * @returns Promise<IUnifiedUtxo[]> Array of unified UTXOs
   */
  /**
   * Build the gero-sync subscription identity for this Bitcoin wallet
   * (CONTRACT-btc-wire.md). Returns the anchor (segwit external idx 0), the
   * union of watched addresses, and a reverse derivation map.
   *
   * Uses the stored account xpub (`this.publicKey`, of type `this.addressType`),
   * which is the identity available in the background without decrypting the
   * mnemonic. The full three-type union (legacy + segwit + taproot) requires the
   * other purposes' xpubs — see `deriveBitcoinAddressSet(mnemonic, ...)` in
   * bitcoinKeyManager for the mnemonic-derived, contract-complete union; wiring
   * that at unlock time is a later phase.
   *
   * Built once: the xpub, type and network are fixed for a WalletBg, and every
   * Gero Sync UTxO update reads the derivation map.
   */
  deriveBitcoinAddressSet(): BitcoinAddressSet {
    const addressType = (this.addressType || 'segwit') as BitcoinAddressTypeName;
    return (this.bitcoinAddressSet ??= deriveBitcoinAddressSetFromXpubs(
      { [addressType]: this.publicKey },
      this.network,
      this.bitcoinWatchDepth
    ));
  }

  private bitcoinAddressSet?: BitcoinAddressSet;

  /** How deep the watched set reaches per chain; grows with use (`bitcoinWatchDepth.ts`). */
  private bitcoinWatchDepth: BitcoinWatchDepth = { ...DEFAULT_BITCOIN_WATCH_DEPTH };

  private static readonly BITCOIN_WATCH_DEPTH_CONFIG_KEY = 'bitcoinWatchDepth';

  getBitcoinWatchDepth(): BitcoinWatchDepth {
    return { ...this.bitcoinWatchDepth };
  }

  /**
   * Restore the depth a previous session grew the watched set to, so the first
   * SUBSCRIBE already covers it. Call before {@link deriveBitcoinAddressSet}.
   */
  async loadBitcoinWatchDepth(): Promise<void> {
    try {
      const db = await this.getDb();
      const row = await db.table('config').where({ key: WalletBg.BITCOIN_WATCH_DEPTH_CONFIG_KEY }).first();
      const depth = parseBitcoinWatchDepth(row?.value, BITCOIN_WATCHED_TYPE_COUNT);
      if (bitcoinWatchDepthGrew(this.bitcoinWatchDepth, depth)) {
        this.bitcoinWatchDepth = depth;
        this.bitcoinAddressSet = undefined;
      }
    } catch (e) {
      debugLog('BTC: could not restore the watched address depth', e);
    }
  }

  /**
   * Deepen the watched set (never shallower) and persist it. Returns true when it grew,
   * so the caller re-subscribes with the larger set.
   */
  async growBitcoinWatchDepth(next: BitcoinWatchDepth): Promise<boolean> {
    const grown: BitcoinWatchDepth = {
      0: Math.max(this.bitcoinWatchDepth[0], next[0]),
      1: Math.max(this.bitcoinWatchDepth[1], next[1]),
    };
    if (!bitcoinWatchDepthGrew(this.bitcoinWatchDepth, grown)) return false;
    this.bitcoinWatchDepth = grown;
    this.bitcoinAddressSet = undefined;
    try {
      await setWalletConfiguration(this.id, WalletBg.BITCOIN_WATCH_DEPTH_CONFIG_KEY, JSON.stringify(grown));
    } catch (e) {
      // Still grown: the caller must watch the added addresses now, since sends may use them
      debugLog('BTC: could not save the watched address depth', e);
    }
    return true;
  }

  /** The account whose addresses `bitcoinAddressUse.ts` reads. */
  private bitcoinAccountKey(): BitcoinAccountKey {
    return { xpub: this.publicKey, network: this.network, addressType: (this.addressType || 'segwit') as BitcoinAddressTypeName };
  }

  /** The least index a send's change may go to, saved so a restarted worker does not use one twice. */
  private bitcoinNextChange = 0;

  private static readonly BITCOIN_NEXT_CHANGE_CONFIG_KEY = 'bitcoinNextChange';

  private async loadBitcoinNextChange(): Promise<number> {
    try {
      const db = await this.getDb();
      const row = await db.table('config').where({ key: WalletBg.BITCOIN_NEXT_CHANGE_CONFIG_KEY }).first();
      const saved = Number(row?.value);
      if (Number.isSafeInteger(saved) && saved > this.bitcoinNextChange) this.bitcoinNextChange = saved;
    } catch (e) {
      debugLog('BTC: could not read the next change address', e);
    }
    return this.bitcoinNextChange;
  }

  /**
   * Where the next send's change goes: a watched address of the change chain that no transaction,
   * coin or recorded send has used. Asking uses nothing up; `noteBitcoinChange` does, once a send is out.
   */
  async nextBitcoinChange(): Promise<ChangeAddress> {
    const index = nextUnusedBitcoinIndex(1, await this.usedBitcoinAddresses(), this.getBitcoinWatchDepth()[1], await this.loadBitcoinNextChange());
    return { address: deriveBitcoinAddress(this.publicKey, this.network, this.addressType || 'segwit', 1, index), chain: 1, index };
  }

  /** The watched addresses that a transaction, coin or recorded send has used. */
  private async usedBitcoinAddresses(): Promise<BitcoinDerivationInfo[]> {
    const { derivationMap } = this.deriveBitcoinAddressSet();
    const records = await readSendRecords(this.id).catch(() => []);
    return usedBitcoinDerivations(
      derivationMap,
      (WalletStore.state.transactions ?? []) as unknown as Parameters<typeof usedBitcoinDerivations>[1],
      [
        ...((WalletStore.state.utxos ?? []) as Array<{ address?: string }>).map((utxo) => utxo?.address),
        ...records.filter((record) => record.network === this.network).flatMap((record) => this.paidBitcoinAddresses(record.txHex)),
      ],
    );
  }

  /** Whether `address` is one of the wallet's own watched addresses. */
  isOwnBitcoinAddress(address: string): boolean {
    return Object.hasOwn(this.deriveBitcoinAddressSet().derivationMap, address);
  }

  /**
   * The addresses a connected dApp is told (WalletConnect): the first one, every one that holds
   * coins, and the next two unused ones of each chain, all of them watched. Coins of silent
   * payments are left out: their addresses have no path of the account.
   */
  async bitcoinAccountAddresses(): Promise<WcBitcoinAddress[]> {
    const { derivationMap } = this.deriveBitcoinAddressSet();
    const used = await this.usedBitcoinAddresses();
    const depth = this.getBitcoinWatchDepth();
    const floor = { 0: 0, 1: await this.loadBitcoinNextChange() };
    const isUsed = new Set(used.map(({ chain, index }) => `${chain}/${index}`));
    const wanted = new Set(['0/0']);
    for (const { address } of (WalletStore.state.utxos ?? []) as Array<{ address?: string }>) {
      const at = address && Object.hasOwn(derivationMap, address) ? derivationMap[address] : null;
      if (at) wanted.add(`${at.chain}/${at.index}`);
    }
    for (const chain of [0, 1] as const) {
      const next = nextUnusedBitcoinIndex(chain, used, depth[chain], floor[chain]);
      for (let index = next; index < Math.min(next + 2, depth[chain]); index++) {
        if (!isUsed.has(`${chain}/${index}`)) wanted.add(`${chain}/${index}`);
      }
    }
    const type = (this.addressType || 'segwit') as BitcoinAddressTypeName;
    const { HDKey } = await import('@scure/bip32');
    const account = HDKey.fromExtendedKey(this.publicKey);
    return [...wanted].map((place) => {
      const [chain, index] = place.split('/').map(Number) as [0 | 1, number];
      // Only this path's public key leaves, never the account key, which derives every address
      const { publicKey } = account.deriveChild(chain).deriveChild(index);
      if (!publicKey) throw new Error('Failed to derive Bitcoin public key');
      return {
        address: deriveBitcoinAddress(this.publicKey, this.network, type, chain, index),
        publicKey: Buffer.from(publicKey).toString('hex'),
        path: bitcoinAddressPath(this.network, type, this.accountIndex, chain === 1, index),
        intention: 'payment',
      };
    });
  }

  /** A transaction of this wallet went out: its change address is used. Never fails the send. */
  async noteBitcoinChange(txHex: string): Promise<void> {
    try {
      const { derivationMap } = this.deriveBitcoinAddressSet();
      const last = Math.max(-1, ...this.paidBitcoinAddresses(txHex)
        .map((address) => (Object.hasOwn(derivationMap, address) ? derivationMap[address] : null))
        .map((at) => (at?.chain === 1 ? at.index : -1)));
      if (last < (await this.loadBitcoinNextChange())) return;
      this.bitcoinNextChange = last + 1;
      await setWalletConfiguration(this.id, WalletBg.BITCOIN_NEXT_CHANGE_CONFIG_KEY, String(this.bitcoinNextChange));
    } catch (e) {
      debugLog('BTC: could not save the next change address', e);
    }
  }

  /** The addresses a transaction pays; none when it cannot be read. */
  private paidBitcoinAddresses(txHex: string): string[] {
    try {
      const network = getBitcoinNetwork(this.network);
      return bitcoin.Transaction.fromHex(txHex).outs.flatMap(({ script }) => {
        try {
          return [bitcoin.address.fromOutputScript(script, network)];
        } catch {
          return []; // no address, such as a note
        }
      });
    } catch {
      return [];
    }
  }

  async fetchBitcoinUtxos(): Promise<IUnifiedUtxo[]> {
    const { BitcoinApi } = await import('@/api/bitcoin-api');
    const { parseBitcoinUtxos } = await import('@/chains/bitcoin/bitcoinUtxoManager');
    const { deriveBitcoinAddress: deriveBtcAddr } = await import('@/chains/bitcoin/bitcoinKeyManager');

    const bitcoinApi = new BitcoinApi({ chain: this.chain, network: this.network }, this.provider);

    try {
      // Build a reverse lookup: address -> { chain, index } from discovered addresses.
      // Scan external (chain=0) and change (chain=1) over the watched depth, then on until the
      // BIP44 gap limit (20). An address emptied by a send is no gap: history decides how deep
      // the used ones reach (`growBitcoinWatchDepthFromHistory`), coins alone cannot.
      const GAP_LIMIT = 20;
      const addressToDerivation = new Map<string, { chain: number; index: number }>();

      // Fetch UTXOs for all discovered addresses, deduplicating by txHash:index
      const allUtxos: IUnifiedUtxo[] = [];
      const utxoSeen = new Set<string>();

      const depth = this.getBitcoinWatchDepth();
      for (const chain of [0, 1] as const) {
        let consecutiveUnused = 0;
        let idx = 0;
        while (idx < depth[chain] || consecutiveUnused < GAP_LIMIT) {
          const addr = deriveBtcAddr(this.publicKey, this.network, this.addressType || 'segwit', chain, idx);
          // Throws when the address could not be read: skipping it would leave its coins out of
          // the balance, so the wallet keeps the set it has instead
          const rawUtxos: BitcoinUtxo[] = await bitcoinApi.getUtxos(addr);

          if (rawUtxos.length > 0) {
            consecutiveUnused = 0; // Reset gap counter on used address
            const parsed = parseBitcoinUtxos(rawUtxos, addr);
            for (const utxo of parsed) {
              const key = `${utxo.txHash}:${utxo.index}`;
              if (!utxoSeen.has(key)) {
                utxoSeen.add(key);
                utxo.derivationChain = chain;
                utxo.derivationIndex = idx;
                allUtxos.push(utxo);
              }
            }
          } else {
            consecutiveUnused++;
          }
          addressToDerivation.set(addr, { chain, index: idx });
          idx++;
        }
      }

      debugLog(`📦 Fetched ${allUtxos.length} Bitcoin UTXOs across ${addressToDerivation.size} addresses`);

      return allUtxos;
    } catch (error) {
      console.error('Failed to fetch Bitcoin UTXOs:', error);
      throw error;
    }
  }

  /**
   * Sync Bitcoin wallet data (UTXOs and balance)
   * Called during wallet login and periodic sync
   */
  async syncBitcoinWallet(): Promise<void> {
    try {
      debugLog('🔄 Syncing Bitcoin wallet...');

      // Fetch UTXOs
      const utxos = await this.fetchBitcoinUtxos();

      // Update wallet store with UTXOs (balance is calculated automatically in setUtxos)
      WalletStore.setUtxos(utxos);

      debugLog('✅ Bitcoin wallet sync complete');
    } catch (error) {
      console.error('Failed to sync Bitcoin wallet:', error);
      throw error;
    }
  }

  /**
   * Sync Bitcoin transaction history
   * Discovers used addresses and fetches transaction history
   */
  async syncBitcoinTransactions(): Promise<void> {
    try {
      debugLog('🔄 Syncing Bitcoin transactions...');

      const { syncBitcoinTransactions } = await import('@/chains/bitcoin/bitcoinTransactionSync');
      const { BitcoinApi } = await import('@/api/bitcoin-api');

      // Get current block height for confirmation calculation
      const bitcoinApi = new BitcoinApi({ chain: this.chain, network: this.network }, this.provider);
      const tip = await bitcoinApi.getTip();

      // Sync transaction history
      const transactions = await syncBitcoinTransactions(
        {
          chain: this.chain,
          network: this.network,
          publicKey: this.publicKey,
          addressType: this.addressType || 'segwit',
        },
        this.provider,
        tip.height
      );

      // Update wallet store with transactions
      WalletStore.setTransactions(transactions);
      forgetConfirmedSends(this.id, transactions);

      debugLog(`✅ Bitcoin transaction sync complete: ${transactions.length} transactions`);
    } catch (error) {
      console.error('Failed to sync Bitcoin transactions:', error);
      throw error;
    }
  }

  /**
   * Complete Bitcoin wallet sync (UTXOs + transactions)
   * Called periodically and after transactions
   */
  async syncBitcoinWalletComplete(): Promise<void> {
    try {
      debugLog('🔄 Starting complete Bitcoin wallet sync...');

      // History first: it says how deep the used addresses reach, so how far to look for coins
      try {
        await this.syncBitcoinTransactions();
        await this.growBitcoinWatchDepthFromHistory();
      } catch (error) {
        // The coins are still read as deep as the last history reached
        console.error('Failed to sync Bitcoin history:', error);
      }

      // Then the UTXOs (updates balance)
      await this.syncBitcoinWallet();

      debugLog('✅ Complete Bitcoin wallet sync finished');
    } catch (error) {
      console.error('Failed to sync Bitcoin wallet:', error);
      // Don't throw - allow partial sync to succeed
    }
  }

  /** Without Gero Sync nothing else deepens the watched set (sync.service does it on a push). */
  private async growBitcoinWatchDepthFromHistory(): Promise<void> {
    const { depth } = bitcoinAddressUse(
      this.bitcoinAccountKey(),
      (WalletStore.state.transactions ?? []) as unknown as Parameters<typeof usedBitcoinDerivations>[1],
      [],
      { from: this.getBitcoinWatchDepth(), lookahead: DEFAULT_BITCOIN_GAP_LIMIT },
    );
    await this.growBitcoinWatchDepth(depth);
  }

  // Bitcoin sync interval tracking
  private bitcoinSyncInterval: NodeJS.Timeout | null = null;
  private readonly BITCOIN_SYNC_INTERVAL_MS = 60000; // 1 minute

  /**
   * Start periodic Bitcoin wallet sync
   * Syncs UTXOs and transactions every minute
   */
  startBitcoinPeriodicSync(): void {
    if (this.chain !== Blockchain.BITCOIN) {
      debugLog('⚠️ Not a Bitcoin wallet, skipping periodic sync');
      return;
    }

    // Clear any existing interval
    this.stopBitcoinPeriodicSync();

    debugLog('🔄 Starting Bitcoin periodic sync (every 60 seconds)...');

    // Set up periodic sync
    this.bitcoinSyncInterval = setInterval(async () => {
      try {
        await this.syncBitcoinWalletComplete();
      } catch (error) {
        console.error('Bitcoin periodic sync failed:', error);
      }
    }, this.BITCOIN_SYNC_INTERVAL_MS);
  }

  /**
   * Stop periodic Bitcoin wallet sync
   */
  stopBitcoinPeriodicSync(): void {
    if (this.bitcoinSyncInterval) {
      clearInterval(this.bitcoinSyncInterval);
      this.bitcoinSyncInterval = null;
      debugLog('🛑 Bitcoin periodic sync stopped');
    }
  }

  /**
   * This record's Midnight keys, derived from `mnemonic` at its account. An added
   * account (#1 and up) is refused when the phrase does not derive the unshielded
   * address its record stores, so it never signs with another account's keys.
   * Signing needs no Cardano twin keys, so their derivation is skipped (it is also
   * the part the background bundle's pbkdf2 shim has broken before).
   */
  private async deriveMidnightAccountKeys(mnemonic: string, network: string): Promise<MidnightDerivedKeys> {
    const { deriveMidnightKeys } = await import('@/chains/midnight/midnightKeyManager');
    const { midnightTimer } = await import('@/chains/midnight/midnightTiming');
    const timer = midnightTimer('derive account keys');
    const derived = await timer.time('derive', () => deriveMidnightKeys(mnemonic, network, this.accountIndex, { skipCardano: true }));
    timer.done();
    if (this.accountIndex > 0 && !isSameWalletKey(Blockchain.MIDNIGHT, JSON.stringify(derived.addresses), this.publicKey)) {
      derived.unshieldedSecretKey.fill(0);
      derived.dustSecretKey.fill(0);
      derived.zswapSecretKey.fill(0);
      derived.seed.fill(0);
      throw new InvalidAccountIndexError('The signing key does not belong to this account');
    }
    return derived;
  }

  /**
   * An added Bitcoin account signs at its own index, so its recovery phrase (its
   * account #0's) must derive the record's xpub there: any other key would sign
   * for addresses the wallet does not show. A wallet with a BIP-39 passphrase is
   * checked at account #0 too, since the passphrase is part of its keys. Account #0
   * records without one predate the check and sign as before.
   */
  private async assertBitcoinAccount(seed: SeedSecret): Promise<void> {
    if (this.accountIndex === 0 && !seed.passphrase) return;
    const { deriveBitcoinAccountXpub } = await import('@/chains/bitcoin/bitcoinKeyManager');
    if (deriveBitcoinAccountXpub(seed, this.network, this.addressType, this.accountIndex) !== this.publicKey) {
      throw new InvalidAccountIndexError('The signing key does not belong to this account');
    }
  }

  /**
   * Sign Bitcoin PSBT transaction (software wallets)
   * Supports both password and PRF wallet encryption
   *
   * @param psbtHex PSBT in hexadecimal format
   * @param password Wallet password (for password wallets)
   * @param prfSecret PRF secret from WebAuthn (for PRF wallets)
   * @param silentPaymentRecipients BIP-352 recipients the PSBT pays through placeholder outputs
   * @returns Signed transaction with hex and txid
   */
  async signBitcoinTransaction(
    psbtHex: string,
    password?: string,
    prfSecret?: Uint8Array,
    silentPaymentRecipients?: readonly SilentPaymentRecipient[],
  ): Promise<{ txHex: string; txId: string }> {
    const { signAndFinalizePsbt } = await import('@/chains/bitcoin/bitcoinSigner');
    // Found silent payment outputs this wallet may spend, verified when they were stored
    const silentPayments = {
      recipients: silentPaymentRecipients,
      found: await foundSilentPaymentTweaks(this.id),
    };

    try {
      debugLog('🔐 Signing Bitcoin transaction...');
      if (this.encryptionMethod === 'prf' && !this.webAuthnCredentialId) {
        throw new Error('PRF wallet missing credential ID');
      }
      // The phrase (and passphrase, if the wallet has one), opened with the PassKey output or the password
      const seed = await this.openBitcoinSeed(password, prfSecret);

      // Sign and finalize PSBT, with this account's keys
      await this.assertBitcoinAccount(seed);
      const signedTx = await signAndFinalizePsbt(
        psbtHex, seed, this.network, this.addressType, this.accountIndex, silentPayments,
      );

      debugLog('✅ Bitcoin transaction signed');
      return { txHex: signedTx.hex, txId: signedTx.id };
    } catch (error) {
      console.error('Failed to sign Bitcoin transaction:', error);
      const errorMessage = error instanceof Error ? error.message : String(error);
      throw new Error(`Transaction signing failed: ${errorMessage}`);
    }
  }

  /**
   * Payjoin (chains/bitcoin/payjoin/payjoinSend.ts): signs and finalizes only `inputIndices` of a
   * proposal the worker already checked (`checkProposal`), with this account's keys, and answers
   * the whole transaction. The receiver's inputs are already final and are never signed here.
   */
  async signBitcoinPayjoinInputs(
    psbt: bitcoin.Psbt,
    inputIndices: readonly number[],
    password?: string,
    prfSecret?: Uint8Array,
  ): Promise<bitcoin.Transaction> {
    const { signPsbtWithMnemonic } = await import('@/chains/bitcoin/bitcoinSigner');
    const seed = await this.openBitcoinSeed(password, prfSecret);
    await this.assertBitcoinAccount(seed);
    // A coin found by silent payment scanning is spent with its own tweak, here too
    const found = await foundSilentPaymentTweaks(this.id);
    const signed = signPsbtWithMnemonic(psbt, seed, this.network, this.addressType, this.accountIndex, inputIndices, { found });
    for (const i of inputIndices) signed.finalizeInput(i);
    // The fee is held by the Payjoin checks and the send guards, not by bitcoinjs' own rule
    return signed.extractTransaction(true);
  }

  /**
   * True for an output script that pays one of this wallet's watched Bitcoin addresses (the derived
   * set, which grows with use, `bitcoinWatchDepth.ts`). An address past that set reads as foreign;
   * for Payjoin that only matters to `receiverInputIsOurs`, and the receiver cannot sign for it.
   */
  isOwnBitcoinScript(script: Uint8Array): boolean {
    try {
      const address = bitcoin.address.fromOutputScript(Buffer.from(script), getBitcoinNetwork(this.network));
      return Object.hasOwn(this.deriveBitcoinAddressSet().derivationMap, address);
    } catch {
      return false;
    }
  }

  /**
   * Signs a native SOL transfer from this record's account (software wallets: password or
   * PassKey). The key is derived from the recovery phrase at `m/44'/501'/accountIndex'/0'`
   * and must give the address the record stores, so a mismatched record never signs. The
   * secret key is wiped before returning.
   */
  async signSolanaTransfer(
    params: Omit<SolTransferParams, 'from'>,
    password?: string,
    prfSecret?: Uint8Array,
  ): Promise<{ signature: string; base64: string }> {
    return this.withSolanaKeypair(password, prfSecret, (keypair) =>
      buildSignedSolTransfer({ ...params, from: keypair.address }, keypair.secretKey));
  }

  /**
   * Signs a dApp's approved `solana:signMessage` bytes (ed25519 over the raw bytes) with this
   * record's account. Bytes that parse as a Solana transaction are refused here too, whatever
   * the caller checked: a signature over them would be a valid transaction signature.
   */
  async signSolanaMessage(message: Uint8Array, password?: string, prfSecret?: Uint8Array): Promise<Uint8Array> {
    const refusal = solanaSignMessageRefusal(message);
    if (refusal) throw new Error(`Solana message refused: ${refusal}`);
    return this.withSolanaKeypair(password, prfSecret, (keypair) => signSolanaBytes(message, keypair.secretKey));
  }

  /**
   * Signs a message the worker built for Gero's own send (a token transfer, chrome/solanaSend.ts
   * `sendSolanaToken`) or staking (chrome/solanaStake.ts `sendSolanaStake`): never a page's or a
   * dApp's bytes.
   */
  async signSolanaSendMessage(message: Uint8Array, password?: string, prfSecret?: Uint8Array): Promise<Uint8Array> {
    return this.withSolanaKeypair(password, prfSecret, (keypair) => signSolanaBytes(message, keypair.secretKey));
  }

  /**
   * Signs the message of a dApp's Solana transaction (ed25519 over the message bytes) with this
   * record's account. Only the SIGN_SOLANA_TRANSACTION handler calls it, and only after
   * consuming the allowance the worker granted when it decoded and previewed that exact message
   * (solanaTxAllowance.ts): this method does not check that itself.
   */
  async signSolanaDappTransaction(messageBytes: Uint8Array, password?: string, prfSecret?: Uint8Array): Promise<Uint8Array> {
    return this.withSolanaKeypair(password, prfSecret, (keypair) => signSolanaBytes(messageBytes, keypair.secretKey));
  }

  /**
   * Runs `use` with this record's Solana keypair (software wallets: password or PassKey). The
   * key is derived from the recovery phrase at `m/44'/501'/accountIndex'/0'` and must give the
   * address the record stores, so a mismatched record never signs. The secret key is wiped after.
   */
  private async withSolanaKeypair<T>(
    password: string | undefined,
    prfSecret: Uint8Array | undefined,
    use: (keypair: { address: string; secretKey: Uint8Array }) => T,
  ): Promise<T> {
    if (this.chain !== Blockchain.SOLANA) throw new Error('Solana signing called on a non-Solana wallet');
    let mnemonic: string;
    if (this.encryptionMethod === 'prf') {
      if (!this.prfEncryptedMnemonic) throw new Error('PRF wallet has no encrypted mnemonic');
      if (!prfSecret) throw new Error('PRF secret is required for PRF wallet signing');
      if (!this.webAuthnCredentialId) throw new Error('PRF wallet missing credential ID');
      const { decryptMnemonicWithPrfOutput } = await import('@/shared/utils/webauthn-prf');
      mnemonic = await decryptMnemonicWithPrfOutput(
        this.prfEncryptedMnemonic, prfSecret, this.webAuthnCredentialId, this.secretsWalletId.toString(),
      );
    } else {
      if (!password) throw new Error('Password is required for password wallet signing');
      mnemonic = await this.openMnemonicWithPassword(password);
    }
    const keypair = deriveSolanaKeypairFromMnemonic(mnemonic, this.accountIndex);
    try {
      if (!isSameWalletKey(Blockchain.SOLANA, keypair.address, this.publicKey)) {
        throw new InvalidAccountIndexError('The signing key does not belong to this account');
      }
      return use(keypair);
    } finally {
      keypair.secretKey.fill(0);
    }
  }

  /**
   * Sign Bitcoin PSBT with hardware wallet
   *
   * NOTE: Hardware wallet signing for Bitcoin is not yet implemented in the background context.
   * Hardware wallets (Ledger, Trezor, Keystone) require frontend APIs (WebUSB, WebBLE, QR codes)
   * and cannot run in the service worker background context.
   *
   * Bitcoin hardware wallet support will be implemented in the frontend,
   * similar to how Cardano hardware wallet signing works.
   *
   * @throws Error indicating hardware wallet signing is not supported in background
   */
  async signBitcoinTransactionWithHardware(): Promise<{
    success: boolean;
    error?: string;
  }> {
    return {
      success: false,
      error: 'Bitcoin hardware wallet signing must be handled in the frontend context. Please use a software wallet or implement frontend hardware wallet support.',
    };
  }

  /**
   * Get the compressed public key (33 bytes hex) for the active Bitcoin receiving address.
   * Used by bitcoin_getPublicKey DApp API.
   */
  async getBitcoinPublicKey(): Promise<string> {
    const { HDKey } = await import('@scure/bip32');
    const accountNode = HDKey.fromExtendedKey(this.publicKey);
    const childNode = accountNode.derive('m/0/0');
    if (!childNode.publicKey) throw new Error('Failed to derive Bitcoin public key');
    return Buffer.from(childNode.publicKey).toString('hex');
  }

  /**
   * Sign a PSBT for a DApp request (Unisat-compatible bitcoin_signPsbt / bitcoin_signPsbts).
   *
   * Signs exactly the inputs the approval view showed (`reviewBitcoinPsbt`):
   * the listed `toSignInputs`, each of which must spend from this wallet, or
   * without that list every input that does. Refuses the PSBT when an input it
   * would sign has no previous-output value or asks for a sighash other than ALL.
   *
   * @param psbtHex   - PSBT as hex or base64 string
   * @param options   - { autoFinalized?, toSignInputs? }, or a bare toSignInputs list (WalletConnect).
   *                    autoFinalized false returns the signed PSBT hex instead of tx hex
   * @param password  - Spending password (password wallets)
   * @param prfSecret - Raw PRF output bytes (PRF wallets)
   * @param ownUtxos  - The wallet's UTxOs, which own-input values are checked against
   * @returns         - Signed PSBT hex, or finalized tx hex when autoFinalized !== false
   *                    and every input of the transaction is signed
   */
  async signBitcoinDappPsbt(
    psbtHex: string,
    options?: { autoFinalized?: boolean; toSignInputs?: unknown[] } | unknown[],
    password?: string,
    prfSecret?: Uint8Array,
    ownUtxos: ReadonlyArray<{ txHash: string; index: number; value: bigint | number | string; address?: string }> = [],
  ): Promise<string> {
    const { signPsbtWithMnemonic } = await import('@/chains/bitcoin/bitcoinSigner');

    // Decide what gets signed before any key is decrypted.
    const psbt = parsePsbt(psbtHex, this.network);
    const review = reviewBitcoinPsbt(psbt, {
      network: this.network,
      ownAddresses: bitcoinOwnAddresses(this.publicKey, this.addressType, this.network, ownUtxos, this.getBitcoinWatchDepth()),
      ownUtxos,
      signOptions: options,
    });
    assertPsbtSignable(review);

    // Open the phrase (and passphrase, if the wallet has one)
    const seed = await this.openBitcoinSeed(password, prfSecret);

    await this.assertBitcoinAccount(seed);
    const signedPsbt = signPsbtWithMnemonic(psbt, seed, this.network, this.addressType, this.accountIndex, review.signIndices,
      // Found silent payment outputs are coins of the wallet too (sendTransfer over WalletConnect may pick one)
      { found: await foundSilentPaymentTweaks(this.id) });

    const autoFinalized = Array.isArray(options) ? undefined : options?.autoFinalized;
    if (autoFinalized !== false) {
      for (const i of review.signIndices) signedPsbt.finalizeInput(i);
      // A transaction exists only once every input is final; inputs left to
      // other signers keep it a PSBT.
      const complete = signedPsbt.data.inputs.every((input) => input.finalScriptSig || input.finalScriptWitness);
      return complete ? signedPsbt.extractTransaction().toHex() : signedPsbt.toHex();
    }
    return signedPsbt.toHex();
  }

  /**
   * The recovery phrase of a software Bitcoin wallet, with its BIP-39 passphrase if it
   * has one (sealed with the phrase, seedSecret.ts), opened with its password or PassKey.
   * Every Bitcoin key the worker signs with comes from what this returns.
   */
  private async openBitcoinSeed(password?: string, prfSecret?: Uint8Array): Promise<SeedSecret> {
    if (this.encryptionMethod === 'prf') {
      if (!this.prfEncryptedMnemonic) throw new Error('PRF wallet has no encrypted mnemonic');
      if (!prfSecret) throw new Error('PRF secret is required for PRF wallet signing');
      const { decryptMnemonicWithPrfOutput } = await import('@/shared/utils/webauthn-prf');
      return openSeedText(await decryptMnemonicWithPrfOutput(
        this.prfEncryptedMnemonic, prfSecret, this.webAuthnCredentialId!, this.secretsWalletId.toString()
      ));
    }
    if (!password) throw new Error('Password is required for password wallet signing');
    if (!this.encryptedMnemonic) throw new Error('Wallet has no encrypted mnemonic');
    return openSeedText(await this.openMnemonicWithPassword(password));
  }

  /**
   * Sign a message for a DApp (Unisat-compatible bitcoin_signMessage).
   *
   * @param message   - UTF-8 message string
   * @param type      - 'ecdsa' (default) or 'bip322-simple'
   * @param password  - Spending password (password wallets)
   * @param prfSecret - Raw PRF output bytes (PRF wallets)
   * @param address   - Own address to sign with (WalletConnect); the first one when absent
   * @returns         - Base64-encoded signature
   */
  async signBitcoinDappMessage(
    message: string,
    type: 'ecdsa' | 'bip322-simple' = 'ecdsa',
    password?: string,
    prfSecret?: Uint8Array,
    address?: string,
  ): Promise<string> {
    const { deriveBitcoinRootKey } = await import('@/chains/bitcoin/bitcoinKeyManager');
    // The path comes from the wallet's own addresses, never from the request
    if (address !== undefined && !this.isOwnBitcoinAddress(address)) throw new Error(BITCOIN_MESSAGE_ADDRESS_NOT_OWNED);
    const at = address === undefined ? { chain: 0, index: 0 } : this.deriveBitcoinAddressSet().derivationMap[address];

    const seed = await this.openBitcoinSeed(password, prfSecret);

    await this.assertBitcoinAccount(seed);
    const rootKey = deriveBitcoinRootKey(seed);
    const signingKey = rootKey.derive(bitcoinAddressPath(this.network, this.addressType || 'segwit', this.accountIndex, at.chain === 1, at.index));
    if (!signingKey.privateKey || !signingKey.publicKey) throw new Error('Failed to derive signing key');
    const key = { privateKey: signingKey.privateKey, publicKey: signingKey.publicKey };

    // BIP-322 proves the BIP-86 output of the key on a Taproot wallet, its P2WPKH output otherwise
    if (type === 'bip322-simple') {
      return signBip322Simple(message, key, this.addressType === 'taproot' ? 'taproot' : 'segwit');
    }
    // ECDSA: the Bitcoin Core signmessage format (BIP-137, compressed key)
    return signBip137(message, key);
  }

  /**
   * Turns on BIP-352 silent payment receiving for this account (software wallets: password or
   * PassKey). The scan and spend keys come from the recovery phrase at m/352'/coin'/account'/1'/0
   * and /0'/0; the worker keeps the scan key and the spend PUBLIC key, never the spend key.
   * Payments are scanned from a few blocks below the current tip, or from a "received since"
   * time (`sinceMs`, user decision 2b), at most 30 days back.
   *
   * OX Agent: held by the release flag, read from the private-store mirror: the address must not
   * be offered before gero-sync scans for it.
   */
  async enableBitcoinSilentPayments(password?: string, prfSecret?: Uint8Array, sinceMs: number | null = null): Promise<{ address: string }> {
    if (this.chain !== Blockchain.BITCOIN) throw new Error('Not a Bitcoin wallet');
    if (!(await silentPaymentsReceiveOffered())) throw new Error(SILENT_PAYMENTS_UNAVAILABLE);
    const tip = NetworkStore.state.tip;
    if (!isBitcoinTip(tip) || tip.height <= 0) throw new Error('The Bitcoin tip is not known yet');
    const { deriveBitcoinRootKey } = await import('@/chains/bitcoin/bitcoinKeyManager');
    // The phrase and passphrase, so a wallet with a passphrase derives its own scan and spend keys
    const seed = await this.openBitcoinSeed(password, prfSecret);
    await this.assertBitcoinAccount(seed);
    const keys = deriveSilentPaymentKeys(deriveBitcoinRootKey(seed), this.network, this.accountIndex);
    try {
      const state = await enableSilentPayments(
        this.id,
        this.network,
        { scan: keys.scan, spendPublicKey: publicKeyOf(keys.spend) },
        silentPaymentBirthday(tip.height, Date.now(), sinceMs),
      );
      return { address: silentPaymentAddressOfState(state) };
    } finally {
      keys.scan.fill(0);
      keys.spend.fill(0);
    }
  }

  /** Turns receiving off: the scan key is deleted, the coins already found stay spendable. */
  async disableBitcoinSilentPayments(): Promise<void> {
    if (this.chain !== Blockchain.BITCOIN) throw new Error('Not a Bitcoin wallet');
    await disableSilentPayments(this.id);
  }

  /** The silent payment receiving state a page may see: never a key. */
  async bitcoinSilentPaymentStatus(): Promise<{ offered: boolean; enabled: boolean; address?: string; found: number }> {
    const offered = this.chain === Blockchain.BITCOIN && await silentPaymentsReceiveOffered();
    const state = this.chain === Blockchain.BITCOIN ? await readSilentPaymentState(this.id) : null;
    const found = this.chain === Blockchain.BITCOIN ? (await readFoundSilentPayments(this.id)).length : 0;
    if (!offered || !state || state.network !== this.network) return { offered, enabled: false, found };
    return { offered, enabled: true, address: silentPaymentAddressOfState(state), found };
  }

  /**
   * The Bitcoin SUBSCRIBE's silent payment extras: found addresses are always watched (their coins
   * stay visible and spendable with the flag off); the scan is asked for only while the flag is on.
   */
  async silentPaymentSubscribeExtras(): Promise<BitcoinSubscribeExtras> {
    if (this.chain !== Blockchain.BITCOIN) return {};
    const extraAddresses = await foundSilentPaymentAddresses(this.id);
    const state = await readSilentPaymentState(this.id);
    const scan = !!state && state.network === this.network && await silentPaymentsReceiveOffered();
    return { extraAddresses, silentPayments: scan && state ? subscribeFieldOf(state) : null };
  }

  /**
   * Sign a message with one of this wallet's own watched addresses (the Sign and verify
   * screen): BIP-322 simple for SegWit and Taproot, BIP-137 for legacy P2PKH. The address
   * must be in the set the worker derives from the wallet's own account key; its path comes
   * from there, never from the request.
   */
  async signBitcoinMessageWithAddress(
    address: string,
    message: string,
    password?: string,
    prfSecret?: Uint8Array,
  ): Promise<{ signature: string; format: 'bip322-simple' | 'bip137' }> {
    const { derivationMap } = this.deriveBitcoinAddressSet();
    const info = Object.prototype.hasOwnProperty.call(derivationMap, address) ? derivationMap[address] : undefined;
    if (!info) throw new Error(BITCOIN_MESSAGE_ADDRESS_NOT_OWNED);
    const { deriveBitcoinRootKey } = await import('@/chains/bitcoin/bitcoinKeyManager');
    if (new TextEncoder().encode(message).length > MAX_MESSAGE_BYTES) throw new Error('Message is too long');

    const seed = await this.openBitcoinSeed(password, prfSecret);
    await this.assertBitcoinAccount(seed);
    const node = deriveBitcoinRootKey(seed).derive(
      bitcoinAddressPath(this.network, info.addressType, this.accountIndex, info.chain === 1, info.index),
    );
    if (!node.privateKey || !node.publicKey) throw new Error('Failed to derive signing key');
    const key = { privateKey: node.privateKey, publicKey: node.publicKey };
    // The key must pay the address asked for, or the signature would prove another one
    if (!outputScriptFor(key, info.addressType).equals(addressOutputScript(address) ?? Buffer.alloc(0))) {
      throw new Error(BITCOIN_MESSAGE_ADDRESS_NOT_OWNED);
    }
    return { signature: signBitcoinMessage(message, key, info.addressType), format: signingFormatFor(info.addressType) };
  }

  /**
   * Whether `password` is this wallet's spending password. Counted toward the
   * shared back-off of the secrets record (unlockGuards.ts), so this is not a
   * second, unthrottled way to guess it: during a wait it throws
   * UnlockThrottledError. `counted: false` is for a caller that counts the attempt
   * itself (walletManager's unlock). A PRF wallet without a spending password has
   * no secret to check: it answers true and touches no counter.
   */
  async verifySpendingPassword(password: string, { counted = true }: { counted?: boolean } = {}): Promise<boolean> {
    if (this.encryptionMethod === 'prf' && !this.prfSpendingPassword) return true; // Pure PRF mode (no password)
    if (!counted) return this.checkSpendingPassword(password);
    return withUnlockThrottle(this.secretsWalletId, () => this.checkSpendingPassword(password), { rejected: (ok) => !ok });
  }

  private async checkSpendingPassword(password: string): Promise<boolean> {
    if (this.encryptionMethod === 'prf') {
      // PRF wallet with password unlock enabled: verify the password hash.
      try {
        const { verifySpendingPassword } = await import('@/shared/utils/webauthn-prf');
        return await verifySpendingPassword(password, this.prfSpendingPassword!);
      } catch (e) {
        return false;
      }
    }

    // Password wallet: verify by decryption.
    let rootKey: Buffer;
    try {
      rootKey = decryptPrivateKey(this.encryptedPrivateKey, password);
    } catch (e) {
      return false;
    }
    // A verified password is the moment to upgrade stored secrets (unlock
    // verifies here). Non-blocking, never affects the answer.
    void this.upgradeStoredSecrets(rootKey, password);
    return true;
  }

  /**
   * The recovery phrase, opened with the spending password, under the same
   * back-off as every other check of that password. A wrong password throws.
   */
  private async openMnemonicWithPassword(password: string): Promise<string> {
    const encryptedMnemonic = this.encryptedMnemonic;
    if (!encryptedMnemonic) throw new Error('Wallet has no encrypted mnemonic');
    const startedAt = Date.now();
    try {
      return await withUnlockThrottle(this.secretsWalletId, async () => decrypt(encryptedMnemonic, password, SecretPurpose.Mnemonic), { rejected: () => false });
    } finally {
      if (this.chain === Blockchain.MIDNIGHT) console.debug('[midnight-timing] open mnemonic', { totalMs: Date.now() - startedAt });
    }
  }

  /**
   * Cardano JS SDK transaction signing method
   * @param txInput - Either a CBOR hex string or Cardano.Tx object (Cardano JS SDK)
   * @param password - Wallet password for software wallets
   * @param pageUtxos - UTXOs for reference (a verified Gero Drops claim uses its own)
   * @param pageAddresses - The key set (a verified Gero Drops claim uses its own)
   * @returns Promise with witness set hex string
   */
  async signTx(
    txInput: string | Cardano.Tx,
    password: string,
    pageUtxos: Cardano.Utxo[],
    pageAddresses: Keys,
    privateKeyBytes?: Uint8Array, // Optional pre-decrypted private key for PRF wallets
    assertAuthorized?: () => void,
  ): Promise<{ witnesses: string }> {
    let transaction: Cardano.Tx;

    // Convert input to Cardano JS SDK transaction
    if (typeof txInput === 'string') {
      // Deserialize CBOR hex string to Cardano JS SDK transaction
      transaction = deserializeCardanoJsSdkTx(txInput);
    } else {
      // Already a Cardano JS SDK transaction object
      transaction = txInput;
    }

    // A Gero Drops claim DROPS_PREPARE_CLAIM verified (dropClaimSigning.ts): its witnesses are
    // planned from exactly the verified wallet inputs and key set, never from the UTxOs or keys
    // the caller sends, and a transaction spending anything else is refused. Read before the
    // root key is decrypted, used up only once the witness set is built. A claim id prepared
    // before whose record is gone (used, expired, replaced, lost with the worker) is refused:
    // it never falls back to the caller's UTxOs.
    let utxos = pageUtxos;
    let addresses = pageAddresses;
    const dropClaim = peekDropClaimSigning(this.id, transaction.id);
    if (!dropClaim && await isPreparedDropClaim(transaction.id)) {
      debugLog('Gero Drops: refusing to sign, the claim has no live record');
      throw new Error(DROP_CLAIM_EXPIRED_MESSAGE);
    }
    if (dropClaim) {
      // OX Agent: Authorization prevented by refusing a verified claim's id unless it spends exactly the verified inputs
      if (!spendsExactlyVerifiedInputs(dropClaim, transaction)) {
        debugLog('Gero Drops: refusing to sign, inputs differ from the verified claim');
        throw new Error(DROP_CLAIM_SIGN_REFUSAL_MESSAGE);
      }
      utxos = [...dropClaim.walletInputs];
      addresses = dropClaim.keys;
    }

    // CIP-113 defence in depth. The dApp-facing handlers refuse these before the
    // approval UI opens; this catches any caller that reaches the signer directly.
    // Checked before the root key is decrypted. The one exception is a transfer Gero's own
    // Send built and verified (CIP113_PREPARE_TRANSFER): its exact id holds a one-shot
    // allowance, used up below just before the signature.
    const programmableInputs = this.findProgrammableInputs(transaction);
    if (programmableInputs.length > 0 && !hasCip113SignAllowance(this.id, transaction.id, programmableInputs)) {
      debugLog('CIP-113: refusing to sign, programmable inputs:', programmableInputs);
      throw new Error(CIP113_SIGN_REFUSAL_MESSAGE);
    }
    // A transaction marked to fail only forfeits its collateral, which an input's witness can
    // authorise on its own: refused whoever asks, before the root key is decrypted.
    if (isMarkedToFail(transaction)) throw new Error(MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE);

    // The Gero NFT market, the same shape: a transaction that creates a listing or spends one of
    // this wallet's own is signed only with an authorization for its exact id (used up below,
    // just before the signature): the one-shot allowance a market prepare handler granted after
    // verifying what Nexus built, or the pass the worker opened when a dApp's signing request
    // arrived with this very CBOR (marketAllowance.ts; the dApp's approval screen previews what
    // it creates or spends). Neither exists for anything else, so an unverified market
    // transaction a page hands over is refused here, whoever built it.
    const marketHits = this.findMarketTouch(transaction);
    // OX Agent: Authorization prevented by refusing to sign a market transaction without an allowance or dApp pass for its exact id
    if (marketHits.length > 0 && !hasMarketAuthorization(this.id, transaction.id, marketHits)) {
      debugLog('NFT market: refusing to sign, unverified market transaction:', marketHits);
      throw new Error(NFT_MARKET_SIGN_REFUSAL_MESSAGE);
    }

    // GeroVault: a vault owner's signature is given on the vault screen only. Refused here, before
    // the root key is decrypted: a CIP-1854 key other than 0/0 in the plan, or a transaction that
    // touches a known vault (vaultSignGuard.ts). This signer derives every key under its 1852'
    // account, so it never made a 1854' witness; the rule keeps it that way for every caller.
    await assertNoVaultSignature(transaction, addresses, utxos);

    // Get root private key
    let rootPrivateKey: Bip32PrivateKey;
    if (privateKeyBytes) {
      // Use pre-decrypted private key (PRF wallet - already authenticated in browser context)
      const { Bip32PrivateKey } = await import('@cardano-sdk/crypto');
      rootPrivateKey = Bip32PrivateKey.fromBytes(privateKeyBytes);
    } else {
      // Decrypt root private key (password-based wallets)
      rootPrivateKey = await this.decryptRootPrivateKey(password);
    }
    password = null; // Clear password from memory

    assertAuthorized?.();
    if (programmableInputs.length > 0 && !consumeCip113SignAllowance(this.id, transaction.id, programmableInputs)) {
      throw new Error(CIP113_SIGN_REFUSAL_MESSAGE);
    }
    // OX Agent: Authorization prevented by using whichever authorization matched up right before the signature
    if (marketHits.length > 0 && !consumeMarketAuthorization(this.id, transaction.id, marketHits)) {
      throw new Error(NFT_MARKET_SIGN_REFUSAL_MESSAGE);
    }
    const accountPrivateKey: Bip32PrivateKey = deriveSigningAccountKey(rootPrivateKey, this.accountIndex, this.publicKey);

    // Create a signature map for the witness
    const signatures = new Map<string, string>();

    // Analyze transaction to determine required signatures
    const requiredSigners = analyzeTransactionForSignatures(transaction, utxos, addresses);

    // Sign with each required key
    for (const signer of requiredSigners) {
      const privateKey: Bip32PrivateKey = accountPrivateKey.derive(signer.derivationPath);
      const rawPublicKey: Ed25519PublicKey = privateKey.toRawKey().toPublic();
      const signature = privateKey.toRawKey().sign(HexBlob(transaction.id));
      signatures.set(rawPublicKey.hex(), signature.hex());
    }

    // Create a witness set - ensure a signature map is properly set
    const witness: Cardano.Witness = {
      signatures: new Map(signatures), // Create a new Map to ensure it's properly set
    };
    // Serialize witness to CBOR hex
    const witnesses = Serialization.TransactionWitnessSet.fromCore(witness).toCbor();
    // The verified claim is used up only now that its witness set exists.
    if (dropClaim) consumeDropClaimSigning(this.id, transaction.id);
    return { witnesses };
  }

  /**
   * Submit transaction using Cardano JS SDK
   * @param txInput - Either a legacy Transaction object, CBOR hex string, or Cardano.Tx object (Cardano JS SDK)
   * @param _utxos - UTXOs for transaction schema conversion
   * @returns Promise with transaction ID
   */
  /**
   * Stores a transaction this wallet submitted as a pending row of its history, which Gero Sync's
   * push of the same transaction confirms. Only a transaction that is the wallet's own
   * (`submittedTxConcernsWallet`): Gero Sync never pushes another one, such as a GeroVault
   * proposal, so its row would stay pending forever. When the wallet's keys cannot be derived the
   * row is stored as before, since `pendingSpends` keeps a spent UTxO out of the next send by it.
   */
  async recordSubmittedTx(txIdResponse: string, txCbor: string): Promise<void> {
    const txDeserialized: Cardano.Tx = Serialization.TxCBOR.deserialize(Serialization.TxCBOR(txCbor));
    let concerns = true;
    try {
      concerns = submittedTxConcernsWallet(txDeserialized, {
        payment: new Set(this.derivePaymentCredentials()),
        stake: this.ownStakeCredential(),
      });
    } catch (e) {
      debugLog('Pending row: could not derive the wallet keys, storing the row', e);
    }
    if (!concerns) {
      debugLog(`Submitted ${txIdResponse} is not this wallet's own: no pending row`);
      return;
    }
    // A certificate changes what the stake account delegates to, which Gero Sync's account
    // push never carries: have the sync read the account again once this one is confirmed.
    if (txDeserialized.body.certificates?.length) {
      this.syncService?.expectStakeAccountChange(txIdResponse);
    }
    const pendingTx = {
      id: txIdResponse, // Required for a database key path
      tx_hash: txIdResponse,
      block_hash: '',
      block_height: 0,
      epoch_no: 0,
      absolute_slot: 0,
      tx_timestamp: Math.floor(Date.now() / 1000),
      tx_size: 0,
      cbor: txCbor,
      pending: true,
      utxo: null, // No UTXO data for submitted transactions
      ...txDeserialized, // Spreads body, witness, auxiliaryData, isValid, etc.
    };
    await this.setAccountTransactions([pendingTx]);
  }

  async submitTx(txInput: string | Cardano.Tx, _utxos: unknown[]): Promise<string> {
    let txCbor: string;

    // Handle different input types and convert to CBOR hex
    if (typeof txInput === 'string') {
      // Already a CBOR hex string
      txCbor = txInput;
    } else {
      // Cardano JS SDK transaction object
      txCbor = Serialization.Transaction.fromCore(txInput).toCbor();
    }

    try {
      // Submit through the router: the wallet's Submit API if one is saved, else the
      // same Gero call as before (fromAxiosSubmit keeps its value and error shape).
      const outcome = await submitCardanoTx({
        cbor: txCbor,
        walletId: this.id,
        network: this.network,
        defaultSubmit: fromAxiosSubmit(() => this.api.submitTx(txCbor)),
      });
      if (outcome.ok === false) throw routedSubmitError(outcome);
      const txIdResponse = outcome.body as string;

      const isValidTxId = /^[a-f0-9]{64}$/i.test(txIdResponse);
      if (!isValidTxId) {
        console.error(txIdResponse);
        // Tagged, so the catch below reports what the endpoint actually said instead
        // of treating a status-less error as a lost response.
        throw unexpectedSubmitResponseError(txIdResponse);
      }
      this.recordSubmittedTx(txIdResponse, txCbor).catch(e => console.error('Error storing transaction:', e));

      return txIdResponse;
    } catch (error) {
      console.error('Transaction submission error:', error);

      // Keep the node's rejection reason, or explain that a lost response leaves
      // the submission outcome unknown.
      if (isUnexpectedSubmitResponseError(error) || isRoutedSubmitError(error)) throw error;
      const response = error?.['response'];
      throw new Error(describeSubmitFailure(response?.status, response?.data));
    }
  }

  /**
   * Midnight: sign a list of intent-hash segments with the user's role-derived
   * key. Used by the Midnight send pipeline — Nexus builds an
   * `UnprovenTransaction` server-side, the wallet signs each emitted segment
   * locally so the SDK never sees raw key material.
   *
   * The signing primitive is the SDK's `UnshieldedKeystore.signData(bytes)`
   * which produces the BIP-340-compatible `Signature` (hex string) that
   * `signUnprovenTransaction` expects in its callback.
   *
   * **Role mapping**:
   *  - `NightExternal` (HD role 0) — unshielded NIGHT spends + DUST registration
   *  - `Zswap`         (HD role 3) — shielded NIGHT spends (Phase 3)
   *
   * The mnemonic is decrypted on every call and the derived key is wiped on
   * exit; nothing is cached on the WalletBg instance.
   *
   * @param segments  Array of `{ index, role, dataHex }` from Nexus's build response
   * @param password  Spending password (password wallets)
   * @param prfSecret Raw PRF output bytes (PRF/PassKey wallets)
   * @returns         Array of `{ index, signatureHex }` matching input order
   */
  /** Unlock a private balance session without persisting a spending key or submitting a transaction. */
  /**
   * DApp Connector `balanceUnsealedTransaction`: fund + fee-pay a dapp's
   * proven, unbound tx and return the SEALED hex. Same credential handling
   * and key hygiene as balanceAndSignMidnightUnshieldedTransfer; the DUST fee
   * proof is generated wallet-side, on this device in Gero Cloud mode or on
   * the user's proof server otherwise, never through Gero Cloud, so the
   * dapp's contract proofs and the wallet's witness stay off our servers.
   * With `sealed`, the tx is another party's sealed part (DApp Connector
   * `balanceSealedTransaction`): the wallet adds its own intent and the fee
   * (midnightSealedBalancer9.ts).
   */
  async balanceMidnightConnectorTransaction(
    txHex: string,
    password?: string,
    prfSecret?: Uint8Array,
    /** `balanceSealedTransaction`: the tx is another party's sealed part (ledger 9 only). */
    sealed = false,
    /**
     * Progress of a sealed balance, for the swap screens: the DUST fee sync, then proving.
     * `forSwap`: the wallet's own swap, which on preprod proves with the Local proof server
     * only (sendProofServerPreference); a connected site's request keeps the stored choice.
     */
    progress?: { onDustSyncProgress?: (percent: number, detail: string) => void; onProving?: () => void; forSwap?: boolean },
  ): Promise<{ tx: string }> {
    if (this.chain !== Blockchain.MIDNIGHT) {
      throw new Error('balanceMidnightConnectorTransaction called on non-Midnight wallet');
    }
    if (typeof txHex !== 'string' || txHex.length === 0) throw new Error('tx is required');

    const network = this.network;
    const { walletStore } = await import('@/stores/walletStore');
    {
      // A sealed transaction is completed from the wallet's own synced coins: nothing is unlocked before that sync (review S1).
      const { midnightStore } = await import('@/stores/midnightStore');
      if (sealed && !connectorIntentSyncReady(midnightStore)) throw new Error(MIDNIGHT_WALLET_NOT_SYNCED);
    }
    const assertSession = captureMidnightSigningSession(this.id, network, () => ({
      walletId: walletStore.loggedWallet?.id, network: walletStore.loggedWallet?.network,
      locked: walletStore.isLocked, epoch: midnightPrivateSessionEpoch(),
    }));

    let mnemonic: string;
    if (this.encryptionMethod === 'prf') {
      if (!this.prfEncryptedMnemonic) throw new Error('PRF wallet has no encrypted mnemonic');
      if (!prfSecret) throw new Error('PRF secret is required for PRF wallet signing');
      if (!this.webAuthnCredentialId) throw new Error('PRF wallet missing credential ID');
      const { decryptMnemonicWithPrfOutput } = await import('@/shared/utils/webauthn-prf');
      mnemonic = await decryptMnemonicWithPrfOutput(
        this.prfEncryptedMnemonic, prfSecret, this.webAuthnCredentialId, this.secretsWalletId.toString(),
      );
    } else {
      if (!password) throw new Error('Password is required for password wallet signing');
      if (!this.encryptedMnemonic) throw new Error('Wallet has no encrypted mnemonic');
      mnemonic = await this.openMnemonicWithPassword(password);
    }

    try {
      const { getMidnightEndpoints } = await import('@/chains/midnight/midnightConfig');
      const { midnightStore } = await import('@/stores/midnightStore');
      const derived = await this.deriveMidnightAccountKeys(mnemonic, network);
      try {
        assertSession();
        const endpoints = getMidnightEndpoints(network);
        if (!endpoints) throw new Error(`No Midnight endpoints configured for network ${network}`);
        // The fee proof is the wallet's own DUST spend. In Gero Cloud mode it is
        // made on this device (Gero Cloud never proves a dapp's transaction, and
        // the DUST secret must not leave the wallet); otherwise on the proof
        // server the user chose.
        let proving: WalletProvingRequest;
        const ps = progress?.forSwap ? sendProofServerPreference(network, midnightStore.proofServer) : midnightStore.proofServer;
        const feeProver = walletProverFor(network, ps, 'unshielded', await localProvingOffersFor(ps));
        if (feeProver === 'device') {
          proving = { device: true };
        } else if (feeProver === 'helper') {
          proving = { helper: true };
        } else {
          const target = resolveDappProvingTarget(network, ps, midnightStore.shieldedProvingConsent);
          proving = { url: target.url, headers: target.headers };
        }
        // Registration lower bound for the dust snapshot bootstrap (see
        // balanceAndSignMidnightUnshieldedTransfer): creation time, else a
        // conservative 90-day lookback.
        // The chain's ledger decides the path, never the network's name.
        if (await resolveMidnightLedger(endpoints.sdkNetworkId) === 9) {
          // The coins of the wallet's open swap offers stay out: spending one cancels that offer.
          const selectable = withoutReservedCoins(midnightStore.utxos, await reservedSwapCoinsFor(network, this.id));
          if (sealed) {
            const sealed9 = await asBuildStep(() => balanceSealedTransaction9({
              sdkNetworkId: endpoints.sdkNetworkId,
              endpoints,
              txHex,
              unshieldedSecretKey: derived.unshieldedSecretKey,
              dustSecretSeed: derived.dustSecretKey,
              utxos: selectable,
              sync: midnightStore,
              proving,
              onDustSyncProgress: progress?.onDustSyncProgress,
              onProving: progress?.onProving,
            }));
            assertSession();
            return { tx: sealed9.txHex };
          }
          // The build itself: a failure here is the wallet's, not the user's (midnightBuildFailure.ts).
          const result9 = await asBuildStep(() => balanceDappTransaction9({
            sdkNetworkId: endpoints.sdkNetworkId,
            endpoints,
            txHex,
            unshieldedSecretKey: derived.unshieldedSecretKey,
            dustSecretSeed: derived.dustSecretKey,
            utxos: selectable,
            proving,
          }));
          assertSession();
          return { tx: result9.txHex };
        }
        if (sealed) throw new Error('balanceSealedTransaction needs a ledger 9 network');
        const createdMs = this.createdAt ? Date.parse(this.createdAt) : NaN;
        const result = await asBuildStep(() => balanceDappTransaction({
          sdkNetworkId: endpoints.sdkNetworkId,
          endpoints,
          txHex,
          unshieldedSecretKey: derived.unshieldedSecretKey,
          dustSecretSeed: derived.dustSecretKey,
          dustRegisteredAt: Number.isFinite(createdMs)
            ? new Date(createdMs)
            : new Date(Date.now() - 90 * 24 * 3_600_000),
          proving,
        }));
        assertSession();
        return { tx: result.txHex };
      } finally {
        derived.unshieldedSecretKey.fill(0); derived.dustSecretKey.fill(0);
        derived.zswapSecretKey.fill(0); derived.seed.fill(0);
      }
    } finally {
      mnemonic = '';
    }
  }

  /**
   * DApp Connector `makeIntent`: build the purposefully imbalanced swap
   * intent the user approved (what the wallet gives, what it wants) and
   * return it SEALED. `request` must come from `validateConnectorIntentRequest`.
   * Same credential handling, key hygiene and fee proving as
   * balanceMidnightConnectorTransaction; nothing is proved when the dapp asks
   * the wallet not to pay fees. The chain's ledger picks the builder; on
   * ledger 9 the coins come from the wallet's own sync, so nothing is
   * unlocked before that sync has run (review S1).
   */
  async buildMidnightConnectorIntent(
    request: ConnectorIntentRequest,
    password?: string,
    prfSecret?: Uint8Array,
    /**
     * Ledger 9 only. `ttl`: the intent's expiry (default: the connector's 55
     * minutes). `onlyCoins`: the coins to select from (`intentHash#outputNo`),
     * in place of every synced coin not set aside for an open swap offer (a
     * withdrawal re-spends exactly the offered coins).
     */
    opts: {
      ttl?: Date;
      onlyCoins?: ReadonlySet<string>;
      /** The wallet's own swap: on preprod the Local proof server only (sendProofServerPreference). */
      forSwap?: boolean;
    } = {},
  ): Promise<{ tx: string; segmentId: number }> {
    if (this.chain !== Blockchain.MIDNIGHT) {
      throw new Error('buildMidnightConnectorIntent called on non-Midnight wallet');
    }

    const network = this.network;
    const { walletStore } = await import('@/stores/walletStore');
    {
      const { midnightStore } = await import('@/stores/midnightStore');
      if (await resolveMidnightLedger(network) === 9 && !connectorIntentSyncReady(midnightStore)) {
        throw new Error(MIDNIGHT_WALLET_NOT_SYNCED);
      }
    }
    const assertSession = captureMidnightSigningSession(this.id, network, () => ({
      walletId: walletStore.loggedWallet?.id, network: walletStore.loggedWallet?.network,
      locked: walletStore.isLocked, epoch: midnightPrivateSessionEpoch(),
    }));

    let mnemonic: string;
    if (this.encryptionMethod === 'prf') {
      if (!this.prfEncryptedMnemonic) throw new Error('PRF wallet has no encrypted mnemonic');
      if (!prfSecret) throw new Error('PRF secret is required for PRF wallet signing');
      if (!this.webAuthnCredentialId) throw new Error('PRF wallet missing credential ID');
      const { decryptMnemonicWithPrfOutput } = await import('@/shared/utils/webauthn-prf');
      mnemonic = await decryptMnemonicWithPrfOutput(
        this.prfEncryptedMnemonic, prfSecret, this.webAuthnCredentialId, this.secretsWalletId.toString(),
      );
    } else {
      if (!password) throw new Error('Password is required for password wallet signing');
      if (!this.encryptedMnemonic) throw new Error('Wallet has no encrypted mnemonic');
      mnemonic = await this.openMnemonicWithPassword(password);
    }

    try {
      const { getMidnightEndpoints } = await import('@/chains/midnight/midnightConfig');
      const { midnightStore } = await import('@/stores/midnightStore');
      const derived = await this.deriveMidnightAccountKeys(mnemonic, network);
      try {
        assertSession();
        const endpoints = getMidnightEndpoints(network);
        if (!endpoints) throw new Error(`No Midnight endpoints configured for network ${network}`);
        // Same prover choice as the connector balance: the fee is the wallet's
        // own DUST spend, proved on this device in Gero Cloud mode.
        let proving: WalletProvingRequest;
        const ps = opts.forSwap ? sendProofServerPreference(network, midnightStore.proofServer) : midnightStore.proofServer;
        const feeProver = walletProverFor(network, ps, 'unshielded', await localProvingOffersFor(ps));
        if (feeProver === 'device') {
          proving = { device: true };
        } else if (feeProver === 'helper') {
          proving = { helper: true };
        } else {
          const target = resolveDappProvingTarget(network, ps, midnightStore.shieldedProvingConsent);
          proving = { url: target.url, headers: target.headers };
        }
        // The chain's ledger decides the path, never the network's name.
        if (await resolveMidnightLedger(endpoints.sdkNetworkId) === 9) {
          // The build itself: a failure here is the wallet's, not the user's (midnightBuildFailure.ts).
          // The coins of the wallet's open swap offers stay out: spending one cancels that offer.
          const coinFilter = opts.onlyCoins
            ? { only: opts.onlyCoins }
            : { exclude: await reservedSwapCoinsFor(network, this.id) };
          const result9 = await asBuildStep(() => buildConnectorIntent9({
            sdkNetworkId: endpoints.sdkNetworkId,
            endpoints,
            request,
            unshieldedSecretKey: derived.unshieldedSecretKey,
            dustSecretSeed: derived.dustSecretKey,
            utxos: midnightStore.utxos,
            sync: midnightStore,
            coinFilter,
            proving,
            ttl: opts.ttl,
          }));
          assertSession();
          return { tx: result9.txHex, segmentId: result9.segmentId };
        }
        const createdMs = this.createdAt ? Date.parse(this.createdAt) : NaN;
        const result = await asBuildStep(() => buildConnectorIntent({
          sdkNetworkId: endpoints.sdkNetworkId,
          endpoints,
          request,
          unshieldedSecretKey: derived.unshieldedSecretKey,
          dustSecretSeed: derived.dustSecretKey,
          dustRegisteredAt: Number.isFinite(createdMs)
            ? new Date(createdMs)
            : new Date(Date.now() - 90 * 24 * 3_600_000),
          proving,
        }));
        assertSession();
        return { tx: result.txHex, segmentId: result.segmentId };
      } finally {
        derived.unshieldedSecretKey.fill(0); derived.dustSecretKey.fill(0);
        derived.zswapSecretKey.fill(0); derived.seed.fill(0);
      }
    } finally {
      mnemonic = '';
    }
  }

  /**
   * The keys, coins and prover a private swap (midnightPrivateSwap9.ts) needs,
   * for `use` only: every secret buffer is wiped when it settles. Same
   * credential handling as buildMidnightConnectorIntent. The prover is chosen
   * as for a private send, and refused (SWAP_PRIVATE_PROVER) before anything
   * is unlocked when it cannot prove Zswap circuits: Gero Cloud proves only
   * whole wallet-built sends, and this computer only with the hosted key set.
   * Ledger 9 only; the coins come from the wallet's own sync, so nothing is
   * unlocked before that sync has run.
   */
  private async withMidnightSwapKeys<T>(
    password: string | undefined,
    prfSecret: Uint8Array | undefined,
    use: (keys: {
      sdkNetworkId: string;
      endpoints: MidnightNetworkEndpoints;
      zswapSecretKeySeed: Uint8Array;
      unshieldedSecretKey: Uint8Array;
      dustSecretSeed: Uint8Array;
      proving: WalletProvingRequest;
    }) => Promise<T>,
  ): Promise<T> {
    if (this.chain !== Blockchain.MIDNIGHT) throw new Error('A private swap needs a Midnight wallet');
    const network = this.network;
    const { walletStore } = await import('@/stores/walletStore');
    const { midnightStore } = await import('@/stores/midnightStore');
    if (await resolveMidnightLedger(network) !== 9) throw new Error('A private swap needs a ledger 9 network');
    if (!connectorIntentSyncReady(midnightStore)) throw new Error(MIDNIGHT_WALLET_NOT_SYNCED);
    const keysHosted = midnightShieldedKeysHosted();
    // On preprod a swap proves with the Local proof server only (sendProofServerPreference).
    const ps = sendProofServerPreference(network, midnightStore.proofServer);
    const prover = walletProverFor(network, ps, 'shielded', {
      shieldedOnDevice: keysHosted, ...await localProvingOffersFor(ps),
    });
    if (!canProvePrivateSwap(prover, keysHosted)) throw new MidnightSwapError('SWAP_PRIVATE_PROVER');
    let proving: WalletProvingRequest;
    if (prover === 'device') {
      proving = { device: true };
    } else if (prover === 'helper') {
      proving = { helper: true };
    } else {
      const target = resolveDappProvingTarget(network, ps, midnightStore.shieldedProvingConsent);
      proving = { url: target.url, headers: target.headers };
    }
    const assertSession = captureMidnightSigningSession(this.id, network, () => ({
      walletId: walletStore.loggedWallet?.id, network: walletStore.loggedWallet?.network,
      locked: walletStore.isLocked, epoch: midnightPrivateSessionEpoch(),
    }));

    let mnemonic: string;
    if (this.encryptionMethod === 'prf') {
      if (!this.prfEncryptedMnemonic) throw new Error('PRF wallet has no encrypted mnemonic');
      if (!prfSecret) throw new Error('PRF secret is required for PRF wallet signing');
      if (!this.webAuthnCredentialId) throw new Error('PRF wallet missing credential ID');
      const { decryptMnemonicWithPrfOutput } = await import('@/shared/utils/webauthn-prf');
      mnemonic = await decryptMnemonicWithPrfOutput(
        this.prfEncryptedMnemonic, prfSecret, this.webAuthnCredentialId, this.secretsWalletId.toString(),
      );
    } else {
      if (!password) throw new Error('Password is required for password wallet signing');
      if (!this.encryptedMnemonic) throw new Error('Wallet has no encrypted mnemonic');
      mnemonic = await this.openMnemonicWithPassword(password);
    }

    try {
      const { getMidnightEndpoints } = await import('@/chains/midnight/midnightConfig');
      const derived = await this.deriveMidnightAccountKeys(mnemonic, network);
      try {
        assertSession();
        const endpoints = getMidnightEndpoints(network);
        if (!endpoints) throw new Error(`No Midnight endpoints configured for network ${network}`);
        // The keys must be the record's: the private coins the swap spends are found by them.
        const parsed = (() => { try { return this.publicKey ? JSON.parse(this.publicKey) : null; } catch { return null; } })();
        if (typeof parsed?.shielded === 'string' && parsed.shielded !== derived.addresses.shielded) {
          throw new Error('The keys derived for this swap do not match the wallet\'s private address');
        }
        const result = await use({
          sdkNetworkId: endpoints.sdkNetworkId,
          endpoints,
          zswapSecretKeySeed: derived.zswapSecretKey,
          unshieldedSecretKey: derived.unshieldedSecretKey,
          dustSecretSeed: derived.dustSecretKey,
          proving,
        });
        assertSession();
        return result;
      } finally {
        derived.unshieldedSecretKey.fill(0); derived.dustSecretKey.fill(0);
        derived.zswapSecretKey.fill(0); derived.seed.fill(0);
      }
    } finally {
      mnemonic = '';
    }
  }

  /**
   * Make a swap offer with at least one private leg (midnightPrivateSwap9.ts):
   * sealed, no fee (the taker pays it). Public coins come from the wallet's
   * own sync minus those of its open offers; private coins skip
   * `avoidNullifiers` (the private coins of its open offers).
   */
  async buildMidnightPrivateSwapOffer(
    args: { terms: PrivateSwapTerms; ttl?: Date; avoidNullifiers: readonly string[]; onProving?: () => void },
    password?: string,
    prfSecret?: Uint8Array,
  ): Promise<BuildPrivateSwapOffer9Result> {
    return this.withMidnightSwapKeys(password, prfSecret, async (keys) => {
      const { midnightStore } = await import('@/stores/midnightStore');
      const utxos = withoutReservedCoins(midnightStore.utxos, await reservedSwapCoinsFor(this.network, this.id));
      return buildPrivateSwapOffer9({
        ...keys, utxos, sync: midnightStore, terms: args.terms, ttl: args.ttl,
        avoidNullifiers: args.avoidNullifiers, onProving: args.onProving,
      });
    });
  }

  /**
   * Take a swap offer with at least one private leg: the wallet's mirror, the
   * DUST fee, proofs, and the completed swap (sealed hex, for submit-proven).
   * `approved` is what the user was shown (describePrivateSwapOffer9's
   * `taker`); anything else in the bytes is refused.
   */
  async takeMidnightPrivateSwapOffer(
    args: {
      offerHex: string;
      approved: PrivateSwapTakerTerms;
      avoidNullifiers: readonly string[];
      onDustSyncProgress?: (percent: number, detail: string) => void;
      onProving?: () => void;
    },
    password?: string,
    prfSecret?: Uint8Array,
  ): Promise<TakePrivateSwapOffer9Result> {
    return this.withMidnightSwapKeys(password, prfSecret, async (keys) => {
      const { midnightStore } = await import('@/stores/midnightStore');
      const utxos = withoutReservedCoins(midnightStore.utxos, await reservedSwapCoinsFor(this.network, this.id));
      return takePrivateSwapOffer9({
        ...keys, utxos, sync: midnightStore, offerHex: args.offerHex, approved: args.approved,
        avoidNullifiers: args.avoidNullifiers, onDustSyncProgress: args.onDustSyncProgress, onProving: args.onProving,
      });
    });
  }

  async startMidnightPrivateSync(password?: string, prfSecret?: Uint8Array): Promise<void> {
    if (this.chain !== Blockchain.MIDNIGHT) {
      throw new Error('Private token synchronization requires a Midnight wallet');
    }
    const { walletStore } = await import('@/stores/walletStore');
    const epoch = midnightPrivateSessionEpoch();
    const network = this.network;
    const isCurrent = () => !walletStore.isLocked && walletStore.loggedWallet?.id === this.id
      && walletStore.loggedWallet?.network === network && midnightPrivateSessionEpoch() === epoch;
    if (!isCurrent()) throw new Error('Unlock the active wallet before synchronizing private tokens');
    let mnemonic = '';
    try {
      if (this.encryptionMethod === 'prf') {
        if (!this.prfEncryptedMnemonic || !prfSecret || !this.webAuthnCredentialId) throw new Error('PassKey authorization is required');
        const { decryptMnemonicWithPrfOutput } = await import('@/shared/utils/webauthn-prf');
        mnemonic = await decryptMnemonicWithPrfOutput(this.prfEncryptedMnemonic, prfSecret, this.webAuthnCredentialId, String(this.secretsWalletId));
      } else {
        if (!password || !this.encryptedMnemonic) throw new Error('Spending password is required');
        mnemonic = await this.openMnemonicWithPassword(password);
      }
      const derived = await this.deriveMidnightAccountKeys(mnemonic, network);
      try {
        if (!isCurrent()) throw new Error('Wallet changed while authorizing private synchronization');
        prepareMidnightPrivateSession(this.id, network, derived.zswapSecretKey, epoch);
        await activateMidnightPrivateSession(this.id, network);
      } finally {
        derived.unshieldedSecretKey.fill(0); derived.dustSecretKey.fill(0);
        derived.zswapSecretKey.fill(0); derived.seed.fill(0);
      }
    } finally { mnemonic = ''; }
  }

  async signMidnightSegments(
    segments: Array<{ index: number; role: 'NightExternal' | 'Zswap'; dataHex: string }>,
    password?: string,
    prfSecret?: Uint8Array,
    unprovenTxHex?: string,
    /**
     * The DUST address the user chose to register for. This route signs the
     * native NIGHT DUST registration Nexus builds, and that transaction is
     * checked against it (and the wallet's own keys) before anything is signed.
     */
    dustReceiverAddressBech32?: string,
  ): Promise<Array<{ index: number; signatureHex: string }>> {
    if (this.chain !== Blockchain.MIDNIGHT) {
      throw new Error('signMidnightSegments called on non-Midnight wallet');
    }
    if (segments.length === 0) return [];
    if (!unprovenTxHex || !dustReceiverAddressBech32) {
      throw new Error('The registration transaction and DUST address are required to check it before signing');
    }
    await resolveMidnightLedger(this.network);
    await validateMidnightSigningSegments(this.network, unprovenTxHex, segments);

    // Decrypt the mnemonic once for the batch — we wipe it before returning.
    let mnemonic: string;
    if (this.encryptionMethod === 'prf') {
      if (!this.prfEncryptedMnemonic) throw new Error('PRF wallet has no encrypted mnemonic');
      if (!prfSecret) throw new Error('PRF secret is required for PRF wallet signing');
      if (!this.webAuthnCredentialId) throw new Error('PRF wallet missing credential ID');
      const { decryptMnemonicWithPrfOutput } = await import('@/shared/utils/webauthn-prf');
      mnemonic = await decryptMnemonicWithPrfOutput(
        this.prfEncryptedMnemonic, prfSecret, this.webAuthnCredentialId, this.secretsWalletId.toString(),
      );
    } else {
      if (!password) throw new Error('Password is required for password wallet signing');
      if (!this.encryptedMnemonic) throw new Error('Wallet has no encrypted mnemonic');
      mnemonic = await this.openMnemonicWithPassword(password);
    }

    try {
      // Phase 1 supports NightExternal only; Zswap lands in Phase 3 alongside
      // the shielded send flow (requires `wallet-sdk-shielded` integration).
      const usesZswap = segments.some(s => s.role === 'Zswap');
      if (usesZswap) {
        throw new Error('Zswap (shielded) signing is not yet supported. Phase 3 work pending.');
      }

      // NightExternal signing doesn't need Cardano material, so the derivation
      // skips it (deriveMidnightAccountKeys).
      const derived = await this.deriveMidnightAccountKeys(mnemonic, this.network);
      try {
        // Map our project's `Network` constant to the SDK's NetworkId string.
        // We avoid duplicating the mapping here — `midnightNetworkId` lives in
        // `midnightKeyManager` and is already used during address derivation.
        const { Network } = await import('@/models/types');
        let networkId: string;
        switch (this.network) {
          case Network.MAINNET: networkId = 'mainnet'; break;
          case Network.PREVIEW: networkId = 'preview'; break;
          case Network.PREPROD: networkId = 'preprod'; break;
          case Network.TESTNET: networkId = 'testnet'; break;
          default: throw new Error(`Unsupported Midnight network: ${this.network}`);
        }

        const keystore = await midnightKeystore(derived.unshieldedSecretKey, networkId);

        // Sanity: the BG-derived public key must match the one persisted at
        // wallet creation. A mismatch means the BG bundle's HD-derivation chain
        // is producing wrong bytes (historically: a broken sha512/HMAC polyfill
        // — see the skipCardano workaround above) and every signature would
        // fail Substrate-side with "Custom error: 1". Fail fast instead of
        // signing garbage; debugLog only (never log key material in prod).
        const bgPublicKey = schnorrHex(keystore.getPublicKey());
        const storedPublicKey = this.publicKey
          ? (JSON.parse(this.publicKey).publicKeyHex as string | undefined)
          : undefined;
        if (storedPublicKey && bgPublicKey !== storedPublicKey) {
          debugLog('[MidnightSign] BG-derived pubkey does not match stored pubkey — aborting sign');
          throw new Error('Midnight signing key mismatch. Re-add this wallet');
        }

        // The segment signature authorizes every input of the intent, so sign only
        // a registration of this wallet's own NIGHT for the DUST address the user chose.
        await assertMidnightDustRegistrationMatches(
          networkId, unprovenTxHex,
          { ownKeyHex: bgPublicKey, ownAddressHex: derived.addressHex },
          dustReceiverAddressBech32,
        );

        const results: Array<{ index: number; signatureHex: string }> = [];
        for (const segment of segments) {
          // Strip an optional 0x prefix BEFORE hex-decoding. Buffer.from(hex)
          // stops at the first non-hex char, so a 0x-prefixed payload (which
          // Nexus's /tx/build-unshielded segments carry) would silently decode
          // to an EMPTY buffer and we'd sign nothing. The DUST-registration
          // caller sends bare hex, so this is a no-op there.
          const bareHex = segment.dataHex.startsWith('0x')
            ? segment.dataHex.slice(2)
            : segment.dataHex;
          if (!/^[0-9a-fA-F]+$/.test(bareHex) || bareHex.length % 2 !== 0) {
            throw new Error(`Segment ${segment.index}: dataHex is not valid hex`);
          }
          const dataBytes = Buffer.from(bareHex, 'hex');
          const signature = keystore.signData(dataBytes);
          // The SDK's `Signature` type is `string` (hex). Pass it through as-is
          // so Nexus can hand it back to `signUnprovenTransaction`.
          results.push({ index: segment.index, signatureHex: schnorrHex(signature) });
        }

        return results;
      } finally {
        // Best-effort wipe on every path (a refused build throws above) —
        // Uint8Array can be zeroed; the BIP39 string lives in the GC heap and is
        // hard to clear directly, so we drop the reference.
        derived.unshieldedSecretKey.fill(0);
        derived.dustSecretKey.fill(0);
        derived.zswapSecretKey.fill(0);
        derived.seed.fill(0);
      }
    } finally {
      // Even on throw, drop the mnemonic reference so the GC can reclaim it.
      mnemonic = '';
      void mnemonic;
    }
  }

  /**
   * DApp Connector `signData` — signs arbitrary dapp-supplied bytes with the
   * NightExternal (unshielded) key, per @midnightntwrk/dapp-connector-api
   * v4.1.0 (`keyType: 'unshielded'` is the only value the spec currently
   * defines). Distinct from `signMidnightSegments` (which signs Nexus-built
   * TRANSACTION segments) — this signs arbitrary APPLICATION data, so per the
   * spec's own security requirement it must be prefixed with
   * `midnight_signed_message:<data_size>:` (data_size = the byte length of
   * `dataBytes`, NOT including the prefix) before signing. Without this, a
   * malicious dapp could ask the wallet to "sign data" that happens to be a
   * valid raw transaction segment and get a usable signature without the
   * transaction-signing approval flow ever firing.
   *
   * Returns the exact bytes that were cryptographically signed (prefix +
   * data, hex-encoded) as `data`, so a third party can independently verify
   * `signature` against `verifyingKey` without needing to know the prefixing
   * rule out-of-band. The background handler adds `scheme: 'schnorr_bip340'`
   * (4.1.0's optional `Signature.scheme`), which is what this signs with.
   */
  async signMidnightConnectorData(
    dataBytes: Uint8Array,
    password?: string,
    prfSecret?: Uint8Array,
  ): Promise<{ dataHex: string; signatureHex: string; verifyingKeyHex: string }> {
    if (this.chain !== Blockchain.MIDNIGHT) {
      throw new Error('signMidnightConnectorData called on non-Midnight wallet');
    }

    let mnemonic: string;
    if (this.encryptionMethod === 'prf') {
      if (!this.prfEncryptedMnemonic) throw new Error('PRF wallet has no encrypted mnemonic');
      if (!prfSecret) throw new Error('PRF secret is required for PRF wallet signing');
      if (!this.webAuthnCredentialId) throw new Error('PRF wallet missing credential ID');
      const { decryptMnemonicWithPrfOutput } = await import('@/shared/utils/webauthn-prf');
      mnemonic = await decryptMnemonicWithPrfOutput(
        this.prfEncryptedMnemonic, prfSecret, this.webAuthnCredentialId, this.secretsWalletId.toString(),
      );
    } else {
      if (!password) throw new Error('Password is required for password wallet signing');
      if (!this.encryptedMnemonic) throw new Error('Wallet has no encrypted mnemonic');
      mnemonic = await this.openMnemonicWithPassword(password);
    }

    try {
      const derived = await this.deriveMidnightAccountKeys(mnemonic, this.network);

      const { Network } = await import('@/models/types');
      let networkId: string;
      switch (this.network) {
        case Network.MAINNET: networkId = 'mainnet'; break;
        case Network.PREVIEW: networkId = 'preview'; break;
        case Network.PREPROD: networkId = 'preprod'; break;
        case Network.TESTNET: networkId = 'testnet'; break;
        default: throw new Error(`Unsupported Midnight network: ${this.network}`);
      }

      const keystore = await midnightKeystore(derived.unshieldedSecretKey, networkId);

      const bgPublicKey = schnorrHex(keystore.getPublicKey());
      const storedPublicKey = this.publicKey
        ? (JSON.parse(this.publicKey).publicKeyHex as string | undefined)
        : undefined;
      if (storedPublicKey && bgPublicKey !== storedPublicKey) {
        debugLog('[MidnightConnector signData] BG-derived pubkey does not match stored pubkey — aborting sign');
        throw new Error('Midnight signing key mismatch. Re-add this wallet');
      }

      const prefix = Buffer.from(`midnight_signed_message:${dataBytes.length}:`, 'utf-8');
      const prefixedBytes = new Uint8Array(prefix.length + dataBytes.length);
      prefixedBytes.set(prefix, 0);
      prefixedBytes.set(dataBytes, prefix.length);

      const signature = keystore.signData(prefixedBytes);

      derived.unshieldedSecretKey.fill(0);
      derived.dustSecretKey.fill(0);
      derived.seed.fill(0);

      return {
        dataHex: Buffer.from(prefixedBytes).toString('hex'),
        signatureHex: schnorrHex(signature),
        verifyingKeyHex: bgPublicKey,
      };
    } finally {
      mnemonic = '';
      void mnemonic;
    }
  }

  /**
   * BG-side DUST-balance + sign of an unshielded NIGHT transfer Nexus built.
   *
   * Returns the SIGNED but UNPROVEN tx hex, ready for the sidecar's
   * /tx/finalize (prove + bind + submit).
   *
   * Why this lives in BG: the DUST fee step (`dustWallet.balanceTransactions`)
   * needs the user's real dust secret to derive spend nullifiers. Same
   * constraint the reference implementation lives with. The NIGHT input selection / change / offer
   * construction is done by Nexus (UTxOs are public; indexer view is canonical).
   */
  async balanceAndSignMidnightUnshieldedTransfer(
    unprovenTxHex: string,
    ttlMs: number,
    password?: string,
    prfSecret?: Uint8Array,
    /**
     * Pay the DUST fee from ANOTHER wallet the user owns.
     *
     * Midnight fees are paid in DUST, which is generated by holding NIGHT and
     * cannot be transferred, so a wallet holding only tokens cannot send at
     * all. Balancing splits by key though: the fee needs only a DUST secret,
     * while the inputs are signed with THIS wallet's NightExternal key. A
     * sponsored send is therefore this same method with a different
     * `dustSecretSeed`.
     *
     * The credential belongs to the SPONSOR and is consumed here — used once
     * to derive the seed, never held across UI steps. Deliberately
     * unlock-at-send: the DUST state cache has no TTL and a warm sync measured
     * ~0.5s on mainnet, so holding a second wallet's key through a review step
     * would buy half a second at a permanent security cost.
     */
    sponsor?: {
      readonly walletId: number;
      readonly password?: string;
      readonly prfSecret?: Uint8Array;
    },
    /**
     * What the user asked Nexus to build (the `outputs` of its build request).
     * Nexus's transaction is checked against them before anything is signed.
     */
    intendedOutputs: ReadonlyArray<{ address: string; amount: string; token: string }> = [],
  ): Promise<string> {
    if (this.chain !== Blockchain.MIDNIGHT) {
      throw new Error('balanceAndSignMidnightUnshieldedTransfer called on non-Midnight wallet');
    }
    if (typeof unprovenTxHex !== 'string' || unprovenTxHex.length === 0) {
      throw new Error('unprovenTxHex is required');
    }
    if (intendedOutputs.length === 0) {
      throw new Error('The requested outputs are required to check the transaction before signing');
    }

    const network = this.network;
    const { walletStore } = await import('@/stores/walletStore');
    const assertSession = captureMidnightSigningSession(this.id, network, () => ({
      walletId: walletStore.loggedWallet?.id, network: walletStore.loggedWallet?.network,
      locked: walletStore.isLocked, epoch: midnightPrivateSessionEpoch(),
    }));
    // Decrypt mnemonic (same pattern as signMidnightSegments above).
    let mnemonic: string;
    if (this.encryptionMethod === 'prf') {
      if (!this.prfEncryptedMnemonic) throw new Error('PRF wallet has no encrypted mnemonic');
      if (!prfSecret) throw new Error('PRF secret is required for PRF wallet signing');
      if (!this.webAuthnCredentialId) throw new Error('PRF wallet missing credential ID');
      const { decryptMnemonicWithPrfOutput } = await import('@/shared/utils/webauthn-prf');
      mnemonic = await decryptMnemonicWithPrfOutput(
        this.prfEncryptedMnemonic, prfSecret, this.webAuthnCredentialId, this.secretsWalletId.toString(),
      );
    } else {
      if (!password) throw new Error('Password is required for password wallet signing');
      if (!this.encryptedMnemonic) throw new Error('Wallet has no encrypted mnemonic');
      mnemonic = await this.openMnemonicWithPassword(password);
    }

    try {
      const { Network } = await import('@/models/types');
      const { getMidnightEndpoints } = await import('@/chains/midnight/midnightConfig');
      const { balanceAndSignUnshieldedTransfer } = await import('@/chains/midnight/midnightTxBuilder');
      const { midnightActions } = await import('@/stores/midnightStore');

      // A Midnight transfer needs no Cardano keys (deriveMidnightAccountKeys skips them).
      const derived = await this.deriveMidnightAccountKeys(mnemonic, network);
      // Everything from here to the matching finally runs with live key
      // material in memory. The wipe used to begin only at the SDK call, which
      // left the sponsor-derivation block outside it: a wrong sponsor password
      // — the likeliest failure on that path — threw straight past the wipe and
      // left the sender's keys in memory.
      let sponsorDustSeed: Uint8Array | undefined;
      try {
        assertSession();
        let sdkNetworkId: string;
        switch (network) {
          case Network.MAINNET: sdkNetworkId = 'mainnet'; break;
          case Network.PREVIEW: sdkNetworkId = 'preview'; break;
          case Network.PREPROD: sdkNetworkId = 'preprod'; break;
          case Network.TESTNET: sdkNetworkId = 'testnet'; break;
          default: throw new Error(`Unsupported Midnight network: ${this.network}`);
        }
        const endpoints = getMidnightEndpoints(network);
        if (!endpoints) {
          throw new Error(`No Midnight endpoints configured for network ${this.network}`);
        }

        // Sanity check: the publicKey BG re-derives from the mnemonic MUST
        // match the publicKey stored in the wallet record (which Nexus used
        // to build the unproven tx's inputs). If they diverge, BG signatures
        // won't verify against Nexus's input.owner field → the SDK rejects
        // with "Invalid signature value" inside the ledger WASM. This is a
        // hard signal that bip39/HD derivation differs between the bundle
        // that created the wallet and the BG bundle that's now signing.
        let storedPublicKeyHex: string | undefined;
        try {
          const parsed = this.publicKey ? JSON.parse(this.publicKey) : null;
          storedPublicKeyHex = parsed?.publicKeyHex;
        } catch { /* ignore — fall through to throw below if needed */ }
        if (storedPublicKeyHex) {
          const livePublicKeyHex = derived.publicKeyHex;
          if (livePublicKeyHex !== storedPublicKeyHex) {
            throw new Error(
              `Midnight key derivation mismatch: BG-derived publicKey ` +
              `(${livePublicKeyHex.slice(0, 16)}…) doesn't match the wallet record's ` +
              `stored publicKey (${storedPublicKeyHex.slice(0, 16)}…). The wallet ` +
              `was created with a different bundle's bip39/HD derivation than the ` +
              `BG bundle uses now; signatures would not verify.`,
            );
          }
        }

        // Nexus built this transaction. Every unshielded input it spends is this
        // wallet's and the signature below authorizes all of them, so sign only
        // a transaction that is exactly the send the user asked for.
        // A refusal here and the balancing below are build failures (midnightBuildFailure.ts);
        // the sponsor's credential in between is not.
        await asBuildStep(() => assertMidnightTransferMatches(
          sdkNetworkId, unprovenTxHex,
          { ownKeyHex: derived.publicKeyHex, ownAddressHex: derived.addressHex },
          intendedOutputs,
        ));
        // Nexus picks the coins: refuse a send that would spend one set aside for an open swap offer.
        await assertSpendsNoReservedCoins(sdkNetworkId, unprovenTxHex, await reservedSwapCoinsFor(network, this.id));

        // Registration lower bound for the dust snapshot bootstrap: the wallet
        // can't have registered for DUST before it was created. For restored
        // wallets (creation = restore time, registration possibly earlier) a
        // too-new snapshot degrades safely to the cold-replay fallback inside
        // the builder. Missing createdAt → conservative 90-day lookback.
        // Whose DUST pays — and therefore whose registration time bounds the
        // snapshot fast path. Using THIS wallet's createdAt for a sponsored send
        // would silently disable the accelerator and force a full cold replay of
        // the dust ledger on every send.
        let dustOwner: { createdAt?: string } = this;
        if (sponsor) {
          const { getAllWallets } = await import('@/db/gero-db');
          // getAllWallets returns a MAP keyed by wallet id, not an array.
          // createdAt is stored on the record but is not on the base Wallet
          // interface (WalletBg takes it as a constructor-level extension), so
          // widen it here rather than lose the sync accelerator's bound.
          const wallets = (await getAllWallets()) as unknown as
            Record<number, Wallet & { createdAt?: string }>;
          const sponsorWallet = wallets[sponsor.walletId];
          if (!sponsorWallet) throw new Error('Sponsor wallet not found');
          // Throws on a structurally ineligible sponsor BEFORE decrypting.
          sponsorDustSeed = await deriveSponsorDustSeed(
            {
              // An added account's phrase and PassKey are its account #0's.
              sponsor: withGroupSecrets(sponsorWallet, wallets),
              network,
              credential: { password: sponsor.password, prfSecret: sponsor.prfSecret },
            },
            this.id,
          );
          dustOwner = sponsorWallet;
        }

        const createdMs = dustOwner.createdAt ? Date.parse(dustOwner.createdAt) : NaN;
        const dustRegisteredAt = Number.isFinite(createdMs)
          ? new Date(createdMs)
          : new Date(Date.now() - 90 * 24 * 3_600_000);

        assertSession();
        const signedTxHex = await asBuildStep(() => balanceAndSignUnshieldedTransfer({
          sdkNetworkId,
          endpoints,
          // Always THIS wallet's signing key: a sponsor authorises a fee,
          // never a transfer.
          unshieldedSecretKey: derived.unshieldedSecretKey,
          dustSecretSeed: sponsorDustSeed ?? derived.dustSecretKey,
          unprovenTxHex,
          ttl: new Date(ttlMs),
          // Deprecated and unread: compact DUST sync finds registrations on chain,
          // on either ledger (a restore timestamp proves nothing anyway).
          dustRegisteredAt,
          // Forward the (long) DUST-ledger sync percentage to the store so the
          // send dialog's stage timeline renders a real bar. Broadcast-only,
          // cleared in the finally below.
          onDustSyncProgress: (percent, detail) => {
            midnightActions.setSendProgress({ phase: 'syncingDust', percent, detail });
          },
        }));
        assertSession();
        return signedTxHex;
      } finally {
        // Clear the transient progress bar (success or failure) so a stale
        // percentage can't linger on the next send's opening frame.
        midnightActions.setSendProgress(null);
        // Wipe the derived secrets regardless of success/failure. The
        // mnemonic itself is cleared in the outer finally.
        derived.unshieldedSecretKey.fill(0);
        derived.dustSecretKey.fill(0);
        derived.seed.fill(0);
        // The sponsor's seed is ours to wipe (midnightSponsorKeys hands
        // ownership to the caller) and must not outlive this send.
        sponsorDustSeed?.fill(0);
      }
    } finally {
      mnemonic = '';
      void mnemonic;
    }
  }

  /** Open this Midnight wallet's recovery phrase with its password or its PassKey output. */
  private async openMidnightMnemonic(password?: string, prfSecret?: Uint8Array): Promise<string> {
    if (this.encryptionMethod === 'prf') {
      if (!this.prfEncryptedMnemonic) throw new Error('PRF wallet has no encrypted mnemonic');
      if (!prfSecret) throw new Error('PRF secret is required for PRF wallet signing');
      if (!this.webAuthnCredentialId) throw new Error('PRF wallet missing credential ID');
      const { decryptMnemonicWithPrfOutput } = await import('@/shared/utils/webauthn-prf');
      return decryptMnemonicWithPrfOutput(
        this.prfEncryptedMnemonic, prfSecret, this.webAuthnCredentialId, this.secretsWalletId.toString(),
      );
    }
    if (!password) throw new Error('Password is required for password wallet signing');
    if (!this.encryptedMnemonic) throw new Error('Wallet has no encrypted mnemonic');
    return this.openMnemonicWithPassword(password);
  }

  /**
   * Check, sign and SEAL an unshielded send Nexus built, with NO DUST fee:
   * Gero's fee station pays it (midnightStationSeal.ts). The same checks as
   * balanceAndSignMidnightUnshieldedTransfer before anything is signed, plus
   * the balance check a transaction handed to a third party needs. No DUST
   * key is used.
   */
  async sealMidnightTransferForStation(
    unprovenTxHex: string,
    password: string | undefined,
    prfSecret: Uint8Array | undefined,
    intendedOutputs: ReadonlyArray<{ address: string; amount: string; token: string }>,
  ): Promise<{ sealedTxHex: string; identifiers: string[] }> {
    if (this.chain !== Blockchain.MIDNIGHT) throw new Error('sealMidnightTransferForStation called on non-Midnight wallet');
    if (typeof unprovenTxHex !== 'string' || unprovenTxHex.length === 0) throw new Error('unprovenTxHex is required');
    if (intendedOutputs.length === 0) throw new Error('The requested outputs are required to check the transaction before signing');
    const network = this.network;
    const { walletStore } = await import('@/stores/walletStore');
    const assertSession = captureMidnightSigningSession(this.id, network, () => ({
      walletId: walletStore.loggedWallet?.id, network: walletStore.loggedWallet?.network,
      locked: walletStore.isLocked, epoch: midnightPrivateSessionEpoch(),
    }));
    let mnemonic = await this.openMidnightMnemonic(password, prfSecret);
    try {
      const { getMidnightEndpoints } = await import('@/chains/midnight/midnightConfig');
      const endpoints = getMidnightEndpoints(network);
      if (!endpoints) throw new Error(`No Midnight endpoints configured for network ${network}`);
      // Refuses an added account whose phrase does not derive its unshielded address.
      const derived = await this.deriveMidnightAccountKeys(mnemonic, network);
      try {
        assertSession();
        // Nexus built this transaction: sign only the send the user asked for.
        await assertMidnightTransferMatches(
          endpoints.sdkNetworkId, unprovenTxHex,
          { ownKeyHex: derived.publicKeyHex, ownAddressHex: derived.addressHex },
          intendedOutputs,
        );
        // Nexus picks the coins: refuse a send that would spend one set aside for an open swap offer.
        await assertSpendsNoReservedCoins(endpoints.sdkNetworkId, unprovenTxHex, await reservedSwapCoinsFor(network, this.id));
        const sealed = await sealTransferForStation({
          sdkNetworkId: endpoints.sdkNetworkId, unprovenTxHex, unshieldedSecretKey: derived.unshieldedSecretKey,
        });
        assertSession();
        return sealed;
      } finally {
        derived.unshieldedSecretKey.fill(0);
        derived.dustSecretKey.fill(0);
        derived.seed.fill(0);
      }
    } finally {
      mnemonic = '';
      void mnemonic;
    }
  }

  /**
   * Sign a fee-station challenge with this Midnight wallet's Cardano twin STAKE
   * key: the same account of the same phrase (midnightStationChallenge.ts). An
   * added account's key must be the twin its record stores, as for the DUST
   * registration signer. The address signed for is the key's own.
   */
  async signMidnightStationChallenge(
    subject: string,
    password?: string,
    prfSecret?: Uint8Array,
  ): Promise<{ coseSign1: string; coseKey: string; stakeAddress: string }> {
    if (this.chain !== Blockchain.MIDNIGHT) throw new Error('signMidnightStationChallenge called on non-Midnight wallet');
    let mnemonic = await this.openMidnightMnemonic(password, prfSecret);
    try {
      const { resolvePrivateKey } = await import('@/shared/utils/resolver');
      const { cardanoTwinNetwork } = await import('@/chains/midnight/midnightConfig');
      const rootKey = resolvePrivateKey(mnemonic);
      const accountKey = this.accountIndex === 0
        ? rootKey.derive([WalletTypePurpose.CIP1852, CoinTypes.CARDANO, HARDENED + 0])
        : deriveSigningAccountKey(rootKey, this.accountIndex, (await this.getMidnightWalletKeys()).cardanoXpub);
      const stakeKey = accountKey.derive([2, 0]).toRawKey();
      const networkId = networks.resolveNetworkId(Blockchain.CARDANO, cardanoTwinNetwork(this.network));
      return signStationChallenge(stakeKey, networkId, subject);
    } finally {
      mnemonic = '';
      void mnemonic;
    }
  }

  /**
   * BG-side build + sign of a shielded NIGHT transfer.
   *
   * Unlike unshielded, the wallet owns the ENTIRE pre-prove pipeline because
   * shielded notes are encrypted to the user's Zswap viewing key — Nexus
   * can't see them so it can't build the inputs/change/outputs. The SDK's
   * {@code transferTransaction} reads the wallet's note set, picks inputs,
   * builds change, signs with the Zswap secrets, and returns an
   * UnprovenTransaction.
   *
   * Default (no {@code proving}): returns the SIGNED but UNPROVEN tx hex
   * (markers SignatureEnabled / PreProof / PreBinding), ready for the
   * sidecar's /tx/prove-and-submit (prove + bind + submit).
   *
   * With {@code proving}: proves + binds locally against the given proof
   * server first, so `signedTxHex` is a finalized tx ready for
   * /tx/submit-proven instead — no witness data leaves this machine. See
   * midnightShieldedBuilder.ts.
   *
   * Privacy: when `proven` is false the returned hex embeds the witness
   * data the prover needs. Caller (UI) has surfaced consent that we're
   * routing it through Gero Cloud — see ShieldedProvingConsentDialog. This
   * method itself stays blind to the consent flag because by the time it's
   * invoked, consent has already been recorded. When `proven` is true the
   * hex carries no witness data (the proof is zero-knowledge).
   */
  async buildAndSignMidnightShieldedTransfer(
    outputs: ReadonlyArray<{ receiverAddress: string; amount: bigint; tokenType?: string }>,
    password?: string,
    prfSecret?: Uint8Array,
    proving?: WalletProvingRequest,
    sponsor?: { walletId: number; password?: string; prfSecret?: Uint8Array },
  ): Promise<{ signedTxHex: string; proven: boolean; ledgerTxHash?: string }> {
    if (this.chain !== Blockchain.MIDNIGHT) {
      throw new Error('buildAndSignMidnightShieldedTransfer called on non-Midnight wallet');
    }
    if (!Array.isArray(outputs) || outputs.length === 0) {
      throw new Error('At least one output is required');
    }
    const network = this.network;
    const { walletStore } = await import('@/stores/walletStore');
    const assertSession = captureMidnightSigningSession(this.id, network, () => ({
      walletId: walletStore.loggedWallet?.id, network: walletStore.loggedWallet?.network,
      locked: walletStore.isLocked, epoch: midnightPrivateSessionEpoch(),
    }));
    for (const output of outputs) validateShieldedTokenType(output.tokenType ?? '');

    // Decrypt mnemonic — same pattern as the unshielded path. PRF wallets
    // need the raw PRF output; password wallets need the password.
    let mnemonic: string;
    if (this.encryptionMethod === 'prf') {
      if (!this.prfEncryptedMnemonic) throw new Error('PRF wallet has no encrypted mnemonic');
      if (!prfSecret) throw new Error('PRF secret is required for PRF wallet signing');
      if (!this.webAuthnCredentialId) throw new Error('PRF wallet missing credential ID');
      const { decryptMnemonicWithPrfOutput } = await import('@/shared/utils/webauthn-prf');
      mnemonic = await decryptMnemonicWithPrfOutput(
        this.prfEncryptedMnemonic, prfSecret, this.webAuthnCredentialId, this.secretsWalletId.toString(),
      );
    } else {
      if (!password) throw new Error('Password is required for password wallet signing');
      if (!this.encryptedMnemonic) throw new Error('Wallet has no encrypted mnemonic');
      mnemonic = await this.openMnemonicWithPassword(password);
    }

    try {
      const { Network } = await import('@/models/types');
      const { getMidnightEndpoints } = await import('@/chains/midnight/midnightConfig');
      const { buildAndSignShieldedTransfer, LocalProvingError } = await import('@/chains/midnight/midnightShieldedBuilder');
      const { midnightActions } = await import('@/stores/midnightStore');
      const provedByHelper = !!proving && 'helper' in proving;

      // Cardano material isn't needed for a shielded send (deriveMidnightAccountKeys skips it).
      const derived = await this.deriveMidnightAccountKeys(mnemonic, network);
      let sponsorDustSeed: Uint8Array | undefined;
      try {
      assertSession();
      let sdkNetworkId: string;
      switch (network) {
        case Network.MAINNET: sdkNetworkId = 'mainnet'; break;
        case Network.PREVIEW: sdkNetworkId = 'preview'; break;
        case Network.PREPROD: sdkNetworkId = 'preprod'; break;
        case Network.TESTNET: sdkNetworkId = 'testnet'; break;
        default: throw new Error(`Unsupported Midnight network: ${this.network}`);
      }
      const endpoints = getMidnightEndpoints(network);
      if (!endpoints) {
        throw new Error(`No Midnight endpoints configured for network ${this.network}`);
      }

      // Sanity check the wallet record's shielded address matches the keys we
      // just re-derived. If they diverge, the local note set belongs to a
      // different key than this tx and the tx may try to spend phantom inputs.
      // Fail loud rather than build a tx the chain will reject. (Compared on the
      // PUBLIC shielded address: the viewing key is no longer stored.)
      try {
        const parsed = this.publicKey ? JSON.parse(this.publicKey) : null;
        const storedShielded = parsed?.shielded;
        if (storedShielded && storedShielded !== derived.addresses.shielded) {
          throw new Error(
            'Midnight shielded-address mismatch: the keys derived for this send do not ' +
            "match the wallet record's shielded address, so the local note set is unsound.",
          );
        }
      } catch (e) {
        if (e instanceof Error && e.message.startsWith('Midnight shielded-address mismatch')) throw e;
        // Parse failures fall through: a malformed publicKey JSON cannot be
        // compared, and the build will still produce a valid tx.
      }

      {
        let built: Awaited<ReturnType<typeof buildAndSignShieldedTransfer>>;
        if (sponsor) {
          const { getAllWallets } = await import('@/db/gero-db');
          const wallets = await getAllWallets();
          const sponsorWallet = wallets[sponsor.walletId];
          if (!sponsorWallet) throw new Error('Sponsor wallet not found');
          sponsorDustSeed = await deriveSponsorDustSeed({
            sponsor: withGroupSecrets(sponsorWallet, wallets), network,
            credential: { password: sponsor.password, prfSecret: sponsor.prfSecret },
          }, this.id);
        }
        // The private coins of the wallet's open swap offers: spending one cancels that offer, so the
        // send is refused before its fee, signature or proof (the SDK picks the coins and cannot skip some).
        const offered = await reservedSwapNullifiersFor(network, this.id);
        try {
          assertSession();
          built = await buildAndSignShieldedTransfer({
            sdkNetworkId,
            endpoints,
            zswapSecretKeySeed: derived.zswapSecretKey,
            dustSecretSeed: sponsorDustSeed ?? derived.dustSecretKey,
            ttl: new Date(Date.now() + 30 * 60_000),
            onDustSyncProgress: (percent, detail) => midnightActions.setSendProgress({ phase: 'syncingDust', percent, detail }),
            // The send timeline names its prover from here, not from the start of this call.
            onProving: () => midnightActions.setSendProgress({ phase: 'proving', percent: -1 }),
            outputs: outputs.map((o) => ({
              receiverAddress: o.receiverAddress,
              amount: o.amount,
              tokenType: o.tokenType!,
            })),
            proving,
            checkSpends: offered.size ? ({ nullifiers }) => {
              if (nullifiers.some(nullifier => offered.has(nullifier))) throw new Error(MIDNIGHT_SEND_SPENDS_PRIVATE_OFFER_COINS);
            } : undefined,
          });
        } catch (err) {
          // Only LocalProvingError carries a duration worth recording — any
          // other failure (signing, sync, network) happened before proving
          // started, or the remote path was used (no history there; Gero
          // Cloud proving happens entirely inside the Nexus sidecar, which
          // this wallet has no visibility into). Record, then rethrow the
          // SAME error unchanged so existing error handling is unaffected.
          if (err instanceof LocalProvingError) {
            // Read (and so cleared) even for a failure: the next transaction's row is its own.
            if (provedByHelper) helperProofProcessor();
            midnightActions.recordLocalProvingAttempt({
              durationMs: err.durationMs,
              success: false,
              error: err.message,
            });
          }
          throw err;
        }
        if (built.proven && typeof built.proveDurationMs === 'number') {
          midnightActions.recordLocalProvingAttempt({
            durationMs: built.proveDurationMs,
            success: true,
            // Gero Prover says which processor made the proofs.
            ...(provedByHelper ? helperProofProcessor() : {}),
          });
        }
        assertSession();
        return { signedTxHex: built.txHex, proven: built.proven, ledgerTxHash: built.ledgerTxHash };
      }
      } finally {
        midnightActions.setSendProgress(null);
        sponsorDustSeed?.fill(0);
        // Wipe all derived secrets. The mnemonic itself is cleared in the
        // outer finally.
        derived.unshieldedSecretKey.fill(0);
        derived.dustSecretKey.fill(0);
        derived.zswapSecretKey.fill(0);
        derived.seed.fill(0);
      }
    } finally {
      mnemonic = '';
      void mnemonic;
    }
  }

  /** Native NIGHT cannot change privacy class without an application contract. */
  async buildAndSignMidnightShield(
    _amount: bigint,
    _password?: string,
    _prfSecret?: Uint8Array,
    _proving?: WalletProvingRequest,
  ): Promise<{ signedTxHex: string; proven: boolean }> {
    return assertNativeNightConversionSupported();
  }
  /**
   * Return the `publicKeyHex` and `addressHex` the Nexus sidecar needs to
   * reconstruct this wallet seedlessly via `UnshieldedWallet.startWithPublicKey`.
   *
   * Fast path (no decryption): if the wallet record already stores these (set at
   * creation/restore time, or persisted by a previous slow-path call), reads them
   * directly from `this.publicKey` JSON.
   *
   * Slow path (one-time migration): decrypts the mnemonic, derives the keystore,
   * writes the keys back to the DB for next time, wipes the mnemonic.
   */
  /**
   * Return the cached Midnight + Cardano material persisted at wallet creation.
   * New Midnight wallets derive both chains' keys from the same mnemonic and
   * write the full set to the `publicKey` JSON blob in one pass — see
   * `midnightKeyManager.deriveMidnightKeys`. No mnemonic decryption is needed
   * at read time.
   *
   * `password` / `prfSecret` are accepted for forward compat with the BG
   * message signature but unused; they can be dropped once no caller passes
   * them.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async getMidnightWalletKeys(
    _password?: string,
    _prfSecret?: Uint8Array,
  ): Promise<{
    publicKeyHex: string;
    addressHex: string;
    cardanoXpub?: string;
    cardanoBaseAddress?: string;
    cardanoStakeAddress?: string;
    cardanoPaymentKeyHashHex?: string;
  }> {
    if (this.chain !== Blockchain.MIDNIGHT) {
      throw new Error('getMidnightWalletKeys called on non-Midnight wallet');
    }
    let parsed: {
      publicKeyHex?: string;
      addressHex?: string;
      cardanoXpub?: string;
      cardanoBaseAddress?: string;
      cardanoStakeAddress?: string;
      cardanoPaymentKeyHashHex?: string;
    } | null = null;
    try {
      parsed = this.publicKey ? JSON.parse(this.publicKey) : null;
    } catch {
      parsed = null;
    }
    if (!parsed?.publicKeyHex || !parsed?.addressHex) {
      throw new Error('Midnight wallet record is missing derived keys. Recreate the wallet.');
    }
    return {
      publicKeyHex: parsed.publicKeyHex,
      addressHex: parsed.addressHex,
      cardanoXpub: parsed.cardanoXpub,
      cardanoBaseAddress: parsed.cardanoBaseAddress,
      cardanoStakeAddress: parsed.cardanoStakeAddress,
      cardanoPaymentKeyHashHex: parsed.cardanoPaymentKeyHashHex,
    };
  }

  /**
   * Sign + submit the Cardano-side DUST registration tx for a Midnight wallet.
   *
   * Both the Midnight HD keys and the Cardano CIP-1852 keys are derived from
   * the same mnemonic (matching the reference implementation), so a Midnight wallet can natively sign
   * Cardano txs without requiring a separate Cardano wallet.
   *
   * Flow:
   *   1. Decrypt the mnemonic (password for password wallets / PRF for PRF
   *      wallets).
   *   2. Derive the Cardano root key, then this record's account's
   *      external-chain index-0 payment key (matches `cardanoBaseAddress`).
   *   3. Sign `txCborHex.id` with that key, plus the stake key if the tx
   *      needs it (for collateral_return on stake-bound addresses).
   *   4. Apply the witness set to the tx and submit to the Cardano network
   *      that mirrors this Midnight wallet's network (preview ↔ preview).
   *
   * Note: this is a focused signing path. It only handles the DUST
   * registration tx shape — single payment-key signature plus optional stake
   * key. Full address-resolution / multi-input signing is not needed here
   * because Nexus's tx builder selects UTxOs only from `cardanoBaseAddress`.
   */
  async signAndSubmitDustRegistrationTx(
    txCborHex: string,
    password?: string,
    prfSecret?: Uint8Array,
  ): Promise<{ txHash: string }> {
    if (this.chain !== Blockchain.MIDNIGHT) {
      throw new Error('signAndSubmitDustRegistrationTx called on non-Midnight wallet');
    }

    // 1. Decrypt the mnemonic.
    let mnemonic: string;
    if (this.encryptionMethod === 'prf') {
      if (!this.prfEncryptedMnemonic) throw new Error('PRF wallet has no encrypted mnemonic');
      if (!prfSecret) throw new Error('PRF secret required to sign DUST registration tx');
      if (!this.webAuthnCredentialId) throw new Error('PRF wallet missing credential ID');
      const { decryptMnemonicWithPrfOutput } = await import('@/shared/utils/webauthn-prf');
      mnemonic = await decryptMnemonicWithPrfOutput(
        this.prfEncryptedMnemonic, prfSecret, this.webAuthnCredentialId, this.secretsWalletId.toString(),
      );
    } else {
      if (!password) throw new Error('Password required to sign DUST registration tx');
      if (!this.encryptedMnemonic) throw new Error('Wallet has no encrypted mnemonic');
      mnemonic = await this.openMnemonicWithPassword(password);
    }

    try {
      // 2. Derive Cardano keys from the same mnemonic, at this record's account:
      // a Midnight account's Cardano twin is the same account of the phrase. An
      // added account's key must be the twin its record stores (cardanoXpub).
      const { resolvePrivateKey } = await import('@/shared/utils/resolver');
      const rootKey = resolvePrivateKey(mnemonic);
      const accountKey = this.accountIndex === 0
        ? rootKey.derive([WalletTypePurpose.CIP1852, CoinTypes.CARDANO, HARDENED + 0])
        : deriveSigningAccountKey(rootKey, this.accountIndex, (await this.getMidnightWalletKeys()).cardanoXpub);
      const paymentKey = accountKey.derive([0, 0]).toRawKey(); // external chain, index 0
      const stakeKey = accountKey.derive([2, 0]).toRawKey();   // staking chain

      // 3. Deserialize the tx, sign the body hash with the payment + stake keys.
      const transaction = deserializeCardanoJsSdkTx(txCborHex);
      const signatures = new Map<string, string>();
      const payPub = paymentKey.toPublic();
      const paySig = paymentKey.sign(HexBlob(transaction.id));
      signatures.set(payPub.hex(), paySig.hex());
      // Sign with the stake key too — the validator may also require this for
      // collateral_return witnesses, and a redundant signature is harmless.
      const stakePub = stakeKey.toPublic();
      const stakeSig = stakeKey.sign(HexBlob(transaction.id));
      signatures.set(stakePub.hex(), stakeSig.hex());

      const witnessSet = Serialization.TransactionWitnessSet.fromCore({ signatures });

      // 4. Attach the witness set and submit via the chain-agnostic submit
      // endpoint, explicitly targeting the Cardano network that mirrors the
      // Midnight wallet's network (cardanoTwinNetwork: each Midnight network
      // pairs with the Cardano network of the same name).
      const { cardanoTwinNetwork } = await import('@/chains/midnight/midnightConfig');
      const cardanoNetwork = cardanoTwinNetwork(this.network);
      const txDeserialized = Serialization.Transaction.fromCbor(HexBlob(txCborHex));
      // Splice the witness CBOR into the tx by re-serializing.
      const txCore = txDeserialized.toCore();
      const signedTx: Cardano.Tx = {
        ...txCore,
        witness: witnessSet.toCore(),
      };
      const signedCbor = Serialization.Transaction.fromCore(signedTx).toCbor();

      const response = await submitTxFn(signedCbor, Blockchain.CARDANO, cardanoNetwork);
      if (!response.ok) {
        const body = await response.text();
        throw new Error(`Submit failed (${response.status}): ${body}`);
      }
      const txHashResp = (await response.text()).trim().replace(/^"|"$/g, '');
      if (!/^[a-f0-9]{64}$/i.test(txHashResp)) {
        throw new Error(`Unexpected submit response: ${txHashResp}`);
      }
      return { txHash: txHashResp };
    } finally {
      mnemonic = '';
      void mnemonic;
    }
  }

  async signData(
    address: Cardano.PaymentAddress | Cardano.RewardAccount | string,
    payload: string,
    password: string,
    keys: Keys,
    privateKeyBytes?: Uint8Array, // Optional pre-decrypted root key for PRF wallets
    assertAuthorized?: () => void,
  ) {
    // Use Cardano SDK's cip30signData implementation directly (per the CIP-30 standard)
    // This ensures 100% compatibility with the Cardano SDK standard

    const signWith = addrToSignWith(address);
    const knownAddresses = this.convertKeysToGroupedAddresses(keys);

    // Create a minimal KeyAgent-like object that implements the required interface
    const keyAgent = {
      derivePublicKey: async (derivationPath: { role: number; index: number }) => {
        // Derive public key based on role
        if (derivationPath.role === ChainDerivations.DREP) {
          return getDrepKey(this.publicKey, derivationPath.index).hex();
        } else if (derivationPath.role === ChainDerivations.CHIMERIC_ACCOUNT) {
          return getStakeKey(this.publicKey, derivationPath.index).hex();
        } else if (derivationPath.role === ChainDerivations.EXTERNAL) {
          return getPaymentKeyExternal(this.publicKey, derivationPath.index).hex();
        } else if (derivationPath.role === ChainDerivations.INTERNAL) {
          return getPaymentKeyInternal(this.publicKey, derivationPath.index).hex();
        }
        throw new Error(`Unknown derivation role: ${derivationPath.role}`);
      },
      signBlob: async (derivationPath: { role: number; index: number }, blob: string) => {
        assertAuthorized?.();
        // Determine key type from role
        let keyType: 'payment' | 'change' | 'stake' | 'drep';
        if (derivationPath.role === ChainDerivations.DREP) {
          keyType = 'drep';
        } else if (derivationPath.role === ChainDerivations.CHIMERIC_ACCOUNT) {
          keyType = 'stake';
        } else if (derivationPath.role === ChainDerivations.EXTERNAL) {
          keyType = 'payment';
        } else if (derivationPath.role === ChainDerivations.INTERNAL) {
          keyType = 'change';
        } else {
          throw new Error(`Unknown derivation role: ${derivationPath.role}`);
        }

        // Get the private key. PRF wallets pass the pre-decrypted root key
        // bytes (already authenticated in the browser via WebAuthn PRF); all
        // other wallets decrypt the root key with the spending password. The
        // derivation is identical in both branches.
        const privateKey = privateKeyBytes
          ? this.requestAccountKeyFromBytes(keyType, privateKeyBytes, derivationPath.index)
          : await this.requestAccountKey(keyType, password, derivationPath.index);

        // Sign the blob
        assertAuthorized?.();
        const signature = privateKey.sign(HexBlob(blob));

        return {
          publicKey: privateKey.toPublic().hex(),
          signature: signature.hex()
        };
      }
    };

    // Call custom CIP-8 signing implementation (avoids blocking cip8 import)
    // This implementation matches the SDK's cip30signData behavior
    const result = await signDataCip8(keyAgent, knownAddresses, signWith, payload);
    password = null; // Clear password reference from memory (mirrors signTx)
    return result;
  }

  /**
   * Convert Gero's Keys structure to SDK's GroupedAddress[] format
   * @private
   */
  private convertKeysToGroupedAddresses(keys: Keys): GroupedAddress[] {
    const accountIndex = this.accountIndex;
    const networkId = this.networkId();
    const stakeAddress = this.stakeAddress;
    const groupedAddresses: GroupedAddress[] = [];

    // Convert payment addresses
    keys.payment.forEach((key) => {
      groupedAddresses.push({
        type: ChainDerivations.EXTERNAL, // AddressType.External = 0
        index: hdPathToArray(key.path)[4],
        networkId,
        accountIndex,
        address: key.address,
        rewardAccount: stakeAddress,
      });
    });

    // Convert change addresses
    keys.change.forEach((key) => {
      groupedAddresses.push({
        type: ChainDerivations.INTERNAL, // AddressType.Internal = 1
        index: hdPathToArray(key.path)[4],
        networkId,
        accountIndex,
        address: key.address,
        rewardAccount: stakeAddress,
      });
    });

    return groupedAddresses;
  }

  isEnterpriseAddress(): boolean {
    // Non-Cardano chains have no enterprise/script-address concept and use
    // address formats the Cardano SDK can't parse (Bitcoin: bech32 with
    // different HRP; Midnight: bech32m with `mn_addr_*` HRP).
    if (this.chain === Blockchain.BITCOIN || this.chain === Blockchain.MIDNIGHT) {
      return false;
    }

    // Guard against empty address (async initialization)
    if (!this.baseAddress) {
      return false;
    }

    try {
      return Cardano.Address.fromBech32(this.baseAddress).getType() === Cardano.AddressType.EnterpriseScript;
    } catch (error) {
      console.error('Error parsing address in isEnterpriseAddress:', error);
      return false;
    }
  }

  public async getDb(): Promise<Dexie> {
    return getDb(this.id);
  }

  public async getBlockchainDb(): Promise<Dexie> {
    const db = await getBlockchainDb(this.chain, this.network);
    if (!db) throw new Error(`Blockchain database unavailable: ${this.chain}_${this.network}`);
    return db;
  }

}
