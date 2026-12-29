import { Cardano, Serialization } from '@cardano-sdk/core';
import { formatLovelace } from './lovelace';
import { readPublicMessage } from './cip20';
import { auxiliaryHash } from './cip20Cbor';
import { decodeListingDatum, sellerShare, type ListingFeeParams, type Payee } from '@/chrome/nftMarket/listingDatum';
import { paymentScriptHash } from '@/chrome/nftMarket/marketGuard';
import { reviveOwnListings, singleNftUnit, verifyOwnListing, type OwnListing } from '@/chrome/nftMarket/ownListings';
import { classifyUtxoAddress } from '@/chrome/serialization';
import { inlineDatumCbor } from '@/shared/utils/utxoCbor';
import { MAX_LISTING_DEPOSIT, MAX_ROYALTIES, MIN_SELLER_SHARE, ROYALTY_RATE_CAP, type NftMarketDeployment } from '@/utils/nftMarketDeployments';
import { credSet, stakeKeyFor, type KeySet } from '@/shared/utils/keyCreds';
import { inputRefOf, scriptSpentInputRefs } from './txIntentGuard';

/**
 * What a dApp signTx approval must show: every effect of the transaction the
 * user is about to sign, derived from the decoded body (the same bytes the
 * signer hashes). Pure and UI-free so the side panel and the popup fallback
 * render the same thing and it can be unit tested.
 *
 * Ownership is judged against the wallet's own credentials (key hashes from
 * WalletStore keys), never against anything the dApp supplies.
 */

export interface ApprovalAssetInfo {
  name: string;
  decimals: number;
}

export interface ApprovalContext {
  /** bech32 addresses of the wallet's external (receive) keys. */
  paymentAddresses: ReadonlySet<string>;
  /** bech32 addresses of the wallet's internal (change) keys. */
  changeAddresses: ReadonlySet<string>;
  /** Payment key hashes (hex) the wallet can sign for. */
  ownPaymentKeyHashes: ReadonlySet<string>;
  /** Stake key hashes (hex) the wallet can sign for. */
  ownStakeKeyHashes: ReadonlySet<string>;
  /**
   * Whether a reward account (stake1… / stake_test1…) is the wallet's: its stake key carries
   * the account's key hash or sits at that address, as the signers decide it (`stakeKeyFor`).
   */
  isOwnRewardAccount(account: string): boolean;
  /** DRep key hashes (hex) of the wallet. */
  ownDrepKeyHashes: ReadonlySet<string>;
  /** Constitutional-committee hot key hashes (hex) of the wallet. */
  ownCcHotKeyHashes: ReadonlySet<string>;
  /** Constitutional-committee cold key hashes (hex) of the wallet. */
  ownCcColdKeyHashes: ReadonlySet<string>;
  /** Network of the active wallet, or null when unknown. */
  walletNetworkId: Cardano.NetworkId | null;
  resolveAsset(unit: string): ApprovalAssetInfo;
  /**
   * The wallet's UTxOs (collateral included). With them the summary counts what
   * the wallet's own inputs put in; without them it falls back to an estimate
   * from the outputs, fee and deposits.
   */
  ownUtxos?: readonly Cardano.Utxo[];
  /** Protocol deposits for certificates that do not carry their own amount. */
  deposits?: ApprovalDeposits;
  /**
   * The transaction as it was handed over, hex CBOR. With it a public message is checked
   * against the bytes the body commits to (`committedPublicMessage`); without it only a
   * message in the canonical encoding can be shown.
   */
  txCbor?: string;
  /**
   * The wallet's own, verified Gero listings by `txId#index` (lower case), read from
   * `walletStore.listedListings` and revived (`approvalMarketContext`). An input in this map is
   * "your listing": its NFT and price come from the datum the wallet stored, never from the
   * transaction. A listing UTxO not in it (someone else's, or a fake naming the wallet) is not.
   */
  ownListings: ReadonlyMap<string, OwnListing>;
  /**
   * The payment script hashes (lower-case hex) of every deployed version of the Gero listing
   * contract on the wallet's network, from `networks.resolveNftMarketDeployments`. An output paid
   * to one of them, whatever its stake part, creates a market listing. Empty where the market is
   * unsupported.
   */
  listingScriptHashes: ReadonlySet<string>;
  /**
   * The fee parameters of each deployed version, by script hash (lower-case hex): what the seller
   * of a created listing would keep is its price less the fee these give and its royalties. A
   * script hash missing here has no known fee, so its share cannot be shown and is warned about.
   */
  listingFees: ReadonlyMap<string, ListingFeeParams>;
  /**
   * The deployments themselves, newest first (`networks.resolveNftMarketDeployments`): what the
   * wallet's own-listing discovery (`verifyOwnListing`) is run with, to tell a created listing Gero
   * would show and let the user cancel from one it would not. Empty means none is tracked.
   */
  listingDeployments: readonly NftMarketDeployment[];
}

/**
 * The market part of an {@link ApprovalContext}: the wallet's listings, the listing scripts and
 * their fees. Required wherever a context is built (no empty default): a surface that forgot it
 * would show a created listing as nothing at all.
 */
export type ApprovalMarketContext = Pick<ApprovalContext, 'ownListings' | 'listingScriptHashes' | 'listingFees' | 'listingDeployments'>;

export interface ApprovalDeposits {
  /** keyDeposit, for the pre-Conway stake (de)registration certificates. */
  stakeKey?: bigint;
  /** poolDeposit, locked by a pool registration. */
  pool?: bigint;
}

export type ApprovalOutputKind = 'change' | 'payment' | 'external';

export interface ApprovalAsset {
  unit: string;
  label: string;
  quantity: string;
  formattedQuantity: string;
}

export interface ApprovalOutput {
  address: string;
  ada: string;
  lovelace: bigint;
  kind: ApprovalOutputKind;
  isOwn: boolean;
  assets: ApprovalAsset[];
}

export interface ApprovalCertificate {
  type: Cardano.CertificateType;
  /** Full bech32 pool id, when the certificate names a pool. */
  poolId?: string;
  depositAda?: string;
  /** 'alwaysAbstain' | 'alwaysNoConfidence' for the sentinel DRep targets. */
  drepSentinel?: 'alwaysAbstain' | 'alwaysNoConfidence';
  /** Full CIP-129 DRep id for a delegation to a specific DRep. */
  drepId?: string;
  /** Whether the certificate's stake credential is the wallet's own; null when the certificate has none. */
  stakeCredentialIsOwn: boolean | null;
  /** 'paid' when the certificate locks `depositAda`, 'refunded' when it returns it. */
  depositDirection?: 'paid' | 'refunded';
  /** Reward account a pool registration's deposit is refunded to. */
  refundAccount?: string;
  /**
   * For a deposit the transaction pays: whether its refund comes back to the
   * wallet (false: someone else gets it back). Null when it cannot be told.
   */
  refundIsOwn?: boolean | null;
  /** Epoch a pool retirement takes effect. */
  retirementEpoch?: number;
  /** The terms a pool registration sets. */
  pool?: ApprovalPoolTerms;
}

export interface ApprovalPoolTerms {
  marginPercent: string;
  costAda: string;
  pledgeAda: string;
  /** The pool's reward account is `refundAccount`; these are its owners. */
  owners: Array<{ account: string; isOwn: boolean }>;
  metadataUrl?: string;
}

export interface ApprovalWithdrawal {
  rewardAccount: string;
  ada: string;
  lovelace: bigint;
  isOwn: boolean;
}

export type ApprovalVoteChoice = 'yes' | 'no' | 'abstain';

export interface ApprovalVote {
  voterType: Cardano.VoterType;
  voterHash: string;
  /** True only for a DRep / CC-hot key voter the wallet owns. */
  isOwnVoter: boolean;
  actions: Array<{ txId: string; index: number; vote: ApprovalVoteChoice }>;
}

export interface ApprovalProposal {
  actionType: string;
  depositAda: string;
  rewardAccount: string;
  isOwnRewardAccount: boolean;
  /** Who a treasury withdrawal pays, and how much. Empty for every other action. */
  recipients: Array<{ account: string; ada: string; isOwn: boolean }>;
  /** The document the proposal points at. */
  anchorUrl?: string;
}

export interface ApprovalMint {
  unit: string;
  label: string;
  formattedQuantity: string;
  isBurn: boolean;
}

/** An input of the transaction that is one of the wallet's own Gero listings. */
export interface ApprovalListedInput {
  /** The listing UTxO, `txId#index`. */
  ref: string;
  /** Policy id and asset name (hex) of the listed NFT, from the stored listing. */
  unit: string;
  /** The NFT's display name (`ctx.resolveAsset`). */
  label: string;
  /** The price the wallet's stored datum lists it at, in lovelace. */
  priceLovelace: bigint;
  /**
   * The NFT does not land in one of the wallet's own addresses, nor in a created listing that
   * names the wallet as owner and seller: it leaves the wallet (sent to a stranger, or burned).
   */
  nftLeavesWallet: boolean;
}

/**
 * What the transaction's datum says about a listing it creates (an output at a listing script).
 * Anyone can put an NFT at the script with a datum of their choosing, so a dApp can list the
 * user's NFT with itself as owner and seller: the preview must read the datum, not just count it.
 */
export type ApprovalListingDatumStatus =
  /** An inline datum that decodes strictly as a Gero listing. */
  | 'ok'
  /** The output carries a datum hash: the terms are not in the transaction. */
  | 'datumHash'
  /** The output carries no datum. */
  | 'missing'
  /** An inline datum that is not a listing, is not readable, or the wallet's network is unknown. */
  | 'undecodable';

export interface ApprovalCreatedListing {
  /** The output's index in the transaction. */
  outputIndex: number;
  datum: ApprovalListingDatumStatus;
  /** Null unless the datum is `ok`, as is every field below it except the booleans. */
  priceLovelace: bigint | null;
  royaltyCount: number;
  royaltyTotalLovelace: bigint | null;
  /** Price less fee and royalties (what the seller keeps), or null when unknown. */
  sellerShareLovelace: bigint | null;
  /** The datum's owner is one of the wallet's own payment keys. */
  ownerIsOwn: boolean;
  /** The datum's seller address is one of the wallet's own addresses. */
  sellerIsOwn: boolean;
  /** A named buyer: only that key can buy it. */
  hasBuyer: boolean;
  /** The named buyer is not one of the wallet's own keys: only another wallet can buy it, at this price. */
  buyerIsOther: boolean;
  /**
   * The datum is not readable, or names an owner or a seller that is not the wallet: whoever it
   * does name cancels it or is paid for it, not the user.
   */
  paysSomeoneElse: boolean;
  /** More royalty payees than the wallet itself ever writes (MAX_ROYALTIES). */
  tooManyRoyalties: boolean;
  /** Royalties above the rate cap (10%) of the price, or a negative royalty. */
  highRoyalties: boolean;
  /** The seller's share is below MIN_SELLER_SHARE (exactly it is what the worker lists), or cannot be worked out. */
  lowSellerShare: boolean;
  /**
   * The output does not hold exactly the one NFT: whatever else it holds (other tokens, the NFT
   * twice, no NFT at all) goes to whoever buys it. Judged from the output's value, whatever its datum says.
   */
  holdsOtherAssets: boolean;
  /** The ADA locked in the output (the deposit that returns to the seller). */
  depositLovelace: bigint;
  /** The deposit is above MAX_LISTING_DEPOSIT, which no listing of Gero's ever locks. */
  depositTooHigh: boolean;
  /**
   * The datum names the wallet as owner and seller, yet Gero's own-listing discovery would never
   * show this listing (a stake part that is not the wallet's stake key, no stake part, more than
   * the one NFT): the user could not cancel it from Gero.
   */
  untrackedByGero: boolean;
  /**
   * The same transaction spends one of the wallet's own listings of this very NFT, and this
   * listing's royalties are not that one's (another payee, another amount, another order, one more
   * or fewer): a "reprice" that rewrites who is paid. Gero's own reprice never does. False when
   * nothing of the wallet's is spent for this NFT (a new listing has nothing to compare with) and
   * when the datum is unreadable (that is warned about as such).
   */
  royaltiesChanged: boolean;
}

/** Whether a created listing needs the user's explicit acknowledgement before Sign unlocks. */
export function createdListingWarns(listing: ApprovalCreatedListing): boolean {
  return listing.paysSomeoneElse || listing.tooManyRoyalties || listing.highRoyalties || listing.lowSellerShare
    || listing.buyerIsOther || listing.holdsOtherAssets || listing.depositTooHigh || listing.untrackedByGero
    || listing.royaltiesChanged;
}

export interface TxApprovalSummary {
  outputs: ApprovalOutput[];
  feeAda: string;
  withdrawals: ApprovalWithdrawal[];
  certificates: ApprovalCertificate[];
  mints: ApprovalMint[];
  votes: ApprovalVote[];
  proposals: ApprovalProposal[];
  collateralCount: number;
  collateralReturn: ApprovalOutput | null;
  totalCollateralAda: string | null;
  referenceInputCount: number;
  requiredSigners: Array<{ keyHash: string; isOwn: boolean }>;
  hasMetadata: boolean;
  publicMessage?: readonly string[];
  validityStartSlot: number | null;
  ttlSlot: number | null;
  /** body.network_id is set and differs from the wallet's network. */
  bodyNetworkMismatch: boolean;
  /** Any output (own included) or the collateral return is on another network. */
  outputNetworkMismatch: boolean;
  /** A certificate acts on a stake credential the wallet doesn't own. */
  hasForeignStakeCertificate: boolean;
  /**
   * What the wallet stands to lose if a script fails: its own collateral
   * inputs minus what returns to it. Null when the inputs can't be resolved.
   */
  collateralAtRiskAda: string | null;
  /**
   * Inputs that are neither the wallet's known UTxOs nor spent by a script.
   * When any exist, `youPayAda` is an estimate from the outputs, fee and deposits.
   */
  unmatchedInputCount: number;
  /**
   * A deposit is paid whose refund goes to someone else, or the wallet's
   * collateral returns to an address that is not its own. Sign waits for an
   * explicit acknowledgement.
   */
  requiresForeignValueAck: boolean;
  /**
   * Conway `donation` (body field 22): ADA moved to the treasury, paid by the
   * wallet and never returned. Null when the body carries none.
   */
  treasuryDonationAda: string | null;
  /**
   * Own Gero listings this transaction spends (cancel or reprice), in input order. Taken from the
   * wallet's stored listings, never from the transaction's own data. Empty for a transaction that
   * spends none of them.
   */
  listedInputs: ApprovalListedInput[];
  /** An output is paid to a Gero listing script (a listing is created, whoever owns it). */
  createsListing: boolean;
  /** How many outputs are paid to a Gero listing script. */
  createdListingCount: number;
  /** One entry per such output, in output order, with what its datum says. */
  createdListings: ApprovalCreatedListing[];
  /**
   * A created listing warns (it pays someone else, its terms cannot be read, its royalties or
   * the seller's share are off, or a reprice changes its royalties) or a spent own listing's NFT
   * leaves the wallet. Sign waits for an
   * explicit acknowledgement, as for `requiresForeignValueAck`.
   */
  requiresMarketAck: boolean;
  totals: {
    totalSendingAda: string;
    feeAda: string;
    /** Only the wallet's own withdrawals offset what the user pays. */
    ownWithdrawalAda?: string;
    youPayAda: string;
    isInternal: boolean;
  };
  isInternal: boolean;
}

export { formatLovelace };

export function formatTokenQuantity(rawQuantity: string, decimals: number): string {
  if (!rawQuantity) return '0';
  if (decimals <= 0) return rawQuantity;
  try {
    const raw = BigInt(rawQuantity);
    const negative = raw < 0n;
    const absRaw = negative ? -raw : raw;
    const divisor = 10n ** BigInt(decimals);
    const intStr = (absRaw / divisor).toString();
    const fracPart = absRaw % divisor;
    if (fracPart === 0n) return negative ? `-${intStr}` : intStr;
    const fracStr = fracPart.toString().padStart(decimals, '0').replace(/0+$/, '');
    return `${negative ? '-' : ''}${intStr}.${fracStr}`;
  } catch {
    return rawQuantity;
  }
}

function entries(map: unknown): Array<[string, unknown]> {
  if (!map) return [];
  if (map instanceof Map) return Array.from(map.entries()).map(([k, v]) => [String(k), v]);
  if (typeof map === 'object') return Object.entries(map as Record<string, unknown>);
  return [];
}

function addressNetworkId(address: string): Cardano.NetworkId | null {
  try {
    const parsed = Cardano.Address.fromString(address);
    return parsed ? parsed.getNetworkId() : null;
  } catch {
    return null;
  }
}

function stakeCredentialOf(cert: Cardano.Certificate): { hash: string; type: unknown } | null {
  const c = cert as { stakeCredential?: { hash?: unknown; type?: unknown } };
  return c.stakeCredential && typeof c.stakeCredential.hash === 'string' ? { hash: c.stakeCredential.hash, type: c.stakeCredential.type } : null;
}

function coinsOf(txOut: Cardano.TxOut | undefined): bigint {
  try {
    return BigInt(String(txOut?.value?.coins ?? 0));
  } catch {
    return 0n;
  }
}

const PAYS_DEPOSIT: ReadonlySet<string> = new Set([
  Cardano.CertificateType.StakeRegistration,
  Cardano.CertificateType.Registration,
  Cardano.CertificateType.StakeRegistrationDelegation,
  Cardano.CertificateType.VoteRegistrationDelegation,
  Cardano.CertificateType.StakeVoteRegistrationDelegation,
  Cardano.CertificateType.RegisterDelegateRepresentative,
  Cardano.CertificateType.PoolRegistration,
]);
const REFUNDS_DEPOSIT: ReadonlySet<string> = new Set([
  Cardano.CertificateType.StakeDeregistration,
  Cardano.CertificateType.Unregistration,
  Cardano.CertificateType.UnregisterDelegateRepresentative,
]);

/**
 * The deposit a certificate locks or returns. Conway certificates carry the
 * amount; the pre-Conway stake certificates and a pool registration use the
 * protocol's keyDeposit / poolDeposit. (A pool re-registration locks nothing,
 * which the transaction alone can't tell, so the pool deposit is an upper bound.)
 */
export function certificateDeposit(
  cert: Cardano.Certificate,
  deposits: ApprovalDeposits | undefined,
): { lovelace: bigint; direction: 'paid' | 'refunded' } | null {
  const type = cert.__typename as string;
  const direction = PAYS_DEPOSIT.has(type) ? 'paid' : REFUNDS_DEPOSIT.has(type) ? 'refunded' : null;
  if (!direction) return null;
  let lovelace: bigint | undefined;
  if ('deposit' in cert && cert.deposit != null) lovelace = BigInt(cert.deposit as unknown as bigint);
  else if (type === Cardano.CertificateType.PoolRegistration) lovelace = deposits?.pool;
  else lovelace = deposits?.stakeKey;
  return lovelace !== undefined && lovelace > 0n ? { lovelace, direction } : null;
}

/**
 * Whether the deposit a certificate concerns is refunded to the wallet: a pool's
 * to its reward account, a DRep's to whoever controls the DRep credential, a
 * stake registration's to the stake credential.
 */
function refundIsOwn(cert: Cardano.Certificate, ctx: ApprovalContext, stakeCredentialIsOwn: boolean | null): boolean | null {
  if (cert.__typename === Cardano.CertificateType.PoolRegistration) {
    const account = (cert as Cardano.PoolRegistrationCertificate).poolParameters?.rewardAccount;
    return account ? ctx.isOwnRewardAccount(String(account)) : null;
  }
  // As for stake credentials, a script DRep credential is never the wallet's, whatever its hash.
  const drepCredential = (cert as { dRepCredential?: { hash?: unknown; type?: unknown } }).dRepCredential;
  if (drepCredential && typeof drepCredential.hash === 'string') {
    return drepCredential.type === Cardano.CredentialType.KeyHash && ctx.ownDrepKeyHashes.has(drepCredential.hash.toLowerCase());
  }
  return stakeCredentialIsOwn;
}

function voteChoice(vote: Cardano.Vote): ApprovalVoteChoice {
  if (vote === Cardano.Vote.yes) return 'yes';
  if (vote === Cardano.Vote.no) return 'no';
  return 'abstain';
}

/** ROYALTY_RATE_CAP in basis points (0.1 is 1000), for bigint arithmetic. */
const ROYALTY_CAP_BPS = BigInt(Math.round(ROYALTY_RATE_CAP * 10_000));

/** What an output's own value says about a listing, whatever its datum says. */
interface ListingValue {
  holdsOtherAssets: boolean;
  depositLovelace: bigint;
  depositTooHigh: boolean;
}

/** A created listing whose terms cannot be read: every flag that matters is on. */
function unreadableListing(
  outputIndex: number,
  datum: Exclude<ApprovalListingDatumStatus, 'ok'>,
  value: ListingValue,
): ApprovalCreatedListing {
  return {
    outputIndex,
    datum,
    priceLovelace: null,
    royaltyCount: 0,
    royaltyTotalLovelace: null,
    sellerShareLovelace: null,
    ownerIsOwn: false,
    sellerIsOwn: false,
    hasBuyer: false,
    buyerIsOther: false,
    paysSomeoneElse: true,
    tooManyRoyalties: false,
    highRoyalties: false,
    lowSellerShare: false,
    untrackedByGero: false,
    royaltiesChanged: false,
    ...value,
  };
}

/**
 * The output's value against what a Gero listing holds: exactly the one NFT (`singleNftUnit`, the
 * wallet's own-listing predicate) and at most MAX_LISTING_DEPOSIT of ADA (the cap `checkNewListing`
 * holds the wallet's own listings to). Never throws: an unreadable value is "other assets".
 */
function listingValue(output: Cardano.TxOut): ListingValue {
  let depositLovelace = 0n;
  try {
    depositLovelace = BigInt(output.value?.coins ?? 0n);
    return {
      holdsOtherAssets: singleNftUnit(output.value) === null,
      depositLovelace,
      depositTooHigh: depositLovelace > MAX_LISTING_DEPOSIT,
    };
  } catch {
    return { holdsOtherAssets: true, depositLovelace, depositTooHigh: false };
  }
}

/**
 * Whether Gero would show this created listing as the wallet's own, so the user could cancel it
 * from Gero. It runs the wallet's own discovery on the output as the worker does on a synced UTxO:
 * `classifyUtxoAddress` (a base address at a listing script under the wallet's STAKE key) and then
 * `verifyOwnListing` (a deployed script, a strict datum naming the wallet as owner and seller, one
 * NFT). Anything that throws is "not tracked".
 */
function geroTracksListing(
  tx: Cardano.Tx,
  index: number,
  output: Cardano.TxOut,
  ctx: ApprovalContext,
  ownAddresses: ReadonlySet<string>,
): boolean {
  try {
    if (ctx.walletNetworkId === null) return false;
    const partition = classifyUtxoAddress(
      String(output.address),
      new Set(ctx.ownPaymentKeyHashes),
      new Set(),
      new Set(),
      new Set(ctx.listingScriptHashes),
      new Set(ctx.ownStakeKeyHashes),
    );
    if (partition !== 'listed') return false;
    const verdict = verifyOwnListing(
      [{ txId: tx.id, index, address: output.address } as Cardano.HydratedTxIn, output],
      { networkId: ctx.walletNetworkId, deployments: ctx.listingDeployments, own: { paymentKeyHashes: ctx.ownPaymentKeyHashes, addresses: ownAddresses } },
    );
    return 'listing' in verdict;
  } catch {
    return false;
  }
}

/**
 * Read the datum of an output paid to a listing script, strictly (`decodeListingDatum`, the same
 * decoder that decides which UTxOs are the wallet's own listings), and judge it against the
 * wallet's own keys and addresses. Never throws: the approval views drop the whole summary on an
 * exception, so anything unreadable, an unknown network included, is reported as such and warned
 * about, never skipped.
 */
function inspectCreatedListing(
  tx: Cardano.Tx,
  outputIndex: number,
  output: Cardano.TxOut,
  scriptHash: string,
  ctx: ApprovalContext,
  ownAddresses: ReadonlySet<string>,
  spentRoyalties: ReadonlyMap<string, ReadonlyArray<Payee[]>>,
): ApprovalCreatedListing {
  const value = listingValue(output);
  try {
    if (output.datum == null) return unreadableListing(outputIndex, output.datumHash ? 'datumHash' : 'missing', value);
    const cbor = inlineDatumCbor(output.datum);
    if (!cbor || ctx.walletNetworkId === null) return unreadableListing(outputIndex, 'undecodable', value);
    const datum = decodeListingDatum(cbor, ctx.walletNetworkId);

    const royaltyTotal = datum.royalties.reduce((sum, royalty) => sum + royalty.lovelace, 0n);
    const fees = ctx.listingFees.get(scriptHash);
    const share = fees ? sellerShare(datum, fees) : null;
    const ownerIsOwn = ctx.ownPaymentKeyHashes.has(datum.owner.toLowerCase());
    const sellerIsOwn = ownAddresses.has(datum.sellerAddress);
    const paysSomeoneElse = !ownerIsOwn || !sellerIsOwn;
    return {
      outputIndex,
      datum: 'ok',
      priceLovelace: datum.price,
      royaltyCount: datum.royalties.length,
      royaltyTotalLovelace: royaltyTotal,
      sellerShareLovelace: share,
      ownerIsOwn,
      sellerIsOwn,
      hasBuyer: datum.buyer !== null,
      buyerIsOther: datum.buyer !== null && !ctx.ownPaymentKeyHashes.has(datum.buyer.toLowerCase()),
      paysSomeoneElse,
      tooManyRoyalties: datum.royalties.length > MAX_ROYALTIES,
      // Strictly above the cap (exactly 10% is what a collection may ask for); a negative royalty
      // is not a royalty and would hide the real total, so it counts as too high.
      highRoyalties: royaltyTotal * 10_000n > datum.price * ROYALTY_CAP_BPS || datum.royalties.some((royalty) => royalty.lovelace < 0n),
      // Strictly below: the worker (checkSellerShare, verifyList) accepts exactly MIN_SELLER_SHARE, so
      // a listing at the floor is one Gero itself would write and must not read as a warning here.
      lowSellerShare: share === null || share < MIN_SELLER_SHARE,
      // A listing that already pays someone else says so; "Gero will not show it" is for the ones
      // that name the wallet and still would not be tracked.
      untrackedByGero: !paysSomeoneElse && !geroTracksListing(tx, outputIndex, output, ctx, ownAddresses),
      royaltiesChanged: royaltiesDifferFromSpent(output, datum.royalties, spentRoyalties),
      ...value,
    };
  } catch {
    return unreadableListing(outputIndex, 'undecodable', value);
  }
}

/**
 * Whether `royalties` (a created listing's) differ from those of every own listing of the same NFT
 * this transaction spends (`spentRoyalties`, by lower-case unit): that is a reprice that rewrites
 * who is paid. False when the output does not hold exactly the one NFT, or when no own listing of
 * it is spent: there is nothing of the wallet's to compare against.
 */
function royaltiesDifferFromSpent(
  output: Cardano.TxOut,
  royalties: readonly Payee[],
  spentRoyalties: ReadonlyMap<string, ReadonlyArray<Payee[]>>,
): boolean {
  const unit = singleNftUnit(output.value);
  const before = unit === null ? undefined : spentRoyalties.get(unit.toLowerCase());
  if (!before || before.length === 0) return false;
  return !before.some((old) => sameRoyalties(old, royalties));
}

/** The same payees, each with the same amount, in the same order (addresses by their text, case aside). */
function sameRoyalties(a: readonly Payee[], b: readonly Payee[]): boolean {
  return a.length === b.length && a.every((payee, i) => (
    payee.address.toLowerCase() === b[i].address.toLowerCase() && payee.lovelace === b[i].lovelace
  ));
}

/** The quantity of `unit` in a value's assets, whatever form the map takes. */
function quantityOf(assets: unknown, unit: string): bigint {
  const wanted = unit.toLowerCase();
  let total = 0n;
  for (const [held, quantity] of entries(assets)) {
    if (held.toLowerCase() === wanted) total += BigInt(String(quantity));
  }
  return total;
}

/**
 * How the transaction touches the Gero market, for the approval screen. A dApp transaction that
 * spends one of the wallet's own listings or puts something at a listing script is signable once
 * the user approves it, so this preview is the user's only protection there. It follows the signing
 * guard's own rules (marketGuard.ts `findMarketTouch`): inputs only (reference inputs and
 * collateral are not spent), outputs at a deployed script whatever the stake part.
 *
 * What is shown for a spent listing is the wallet's stored one, matched by reference: nothing the
 * dApp wrote in the transaction decides the NFT or the price, and a listing UTxO the wallet did not
 * verify as its own (a stranger's, or a fake that names the wallet) is simply not "yours". A
 * created listing is different: its terms ARE the dApp's, so each is read and judged.
 */
function marketEffects(
  tx: Cardano.Tx,
  outputs: readonly ApprovalOutput[],
  ctx: ApprovalContext,
): { listedInputs: ApprovalListedInput[]; createdListings: ApprovalCreatedListing[] } {
  const ownByRef = new Map<string, OwnListing>();
  for (const [ref, listing] of ctx.ownListings) ownByRef.set(ref.toLowerCase(), listing);
  const spent: Array<[string, OwnListing]> = [];
  const seen = new Set<string>();
  for (const input of tx.body.inputs ?? []) {
    const ref = inputRefOf(input);
    const listing = ownByRef.get(ref);
    if (!listing || seen.has(ref)) continue;
    seen.add(ref);
    spent.push([ref, listing]);
  }

  // The royalties of each spent own listing, by its NFT: what a created listing of the same NFT is
  // compared with (a "reprice" that changes who is paid). From the store's own copy, never the transaction's.
  const spentRoyalties = new Map<string, Payee[][]>();
  for (const [, listing] of spent) {
    const unit = listing.unit.toLowerCase();
    const royalties = listing.datum.royalties.map((royalty) => ({ address: String(royalty.address), lovelace: BigInt(royalty.lovelace) }));
    spentRoyalties.set(unit, [...(spentRoyalties.get(unit) ?? []), royalties]);
  }

  const createdListings: ApprovalCreatedListing[] = [];
  if (ctx.listingScriptHashes.size > 0) {
    const ownAddresses = new Set([...ctx.paymentAddresses, ...ctx.changeAddresses]);
    const txOutputs = tx.body.outputs ?? [];
    outputs.forEach((output, index) => {
      const hash = paymentScriptHash(output.address)?.toLowerCase();
      if (hash && ctx.listingScriptHashes.has(hash)) {
        createdListings.push(inspectCreatedListing(tx, index, txOutputs[index], hash, ctx, ownAddresses, spentRoyalties));
      }
    });
  }

  // Net flow of each spent listing's NFT: it leaves the wallet when less of it reaches the wallet's
  // own outputs than the wallet's own inputs put in. Own inputs are the spent listings themselves
  // (each holds exactly one) and the wallet's own UTxOs the transaction spends; own outputs are
  // outputs at one of its addresses and created listings it is both owner and seller of (a reprice
  // puts the NFT back at the script). Presence in some own output is not enough: a second copy
  // coming back would hide the first one leaving.
  const ownListingOutputs = new Set(
    createdListings.filter((l) => l.datum === 'ok' && l.ownerIsOwn && l.sellerIsOwn).map((l) => l.outputIndex),
  );
  const ownUtxoByRef = new Map<string, Cardano.TxOut>();
  for (const [txIn, txOut] of ctx.ownUtxos ?? []) ownUtxoByRef.set(inputRefOf(txIn), txOut);
  const ownInputsOf = (unit: string): bigint => {
    let total = spent.reduce((sum, [, listing]) => (listing.unit.toLowerCase() === unit.toLowerCase() ? sum + 1n : sum), 0n);
    for (const input of tx.body.inputs ?? []) {
      const held = ownUtxoByRef.get(inputRefOf(input));
      if (held) total += quantityOf(held.value?.assets, unit);
    }
    return total;
  };
  const ownOutputsOf = (unit: string): bigint => outputs.reduce(
    (sum, output, index) => (output.isOwn || ownListingOutputs.has(index)
      ? sum + output.assets.reduce((held, asset) => (asset.unit.toLowerCase() === unit.toLowerCase() ? held + BigInt(asset.quantity) : held), 0n)
      : sum),
    0n,
  );

  const listedInputs: ApprovalListedInput[] = spent.map(([ref, listing]) => ({
    ref,
    unit: listing.unit,
    label: ctx.resolveAsset(listing.unit).name,
    priceLovelace: BigInt(listing.datum.price),
    nftLeavesWallet: ownOutputsOf(listing.unit) < ownInputsOf(listing.unit),
  }));
  return { listedInputs, createdListings };
}

/**
 * The CIP-20 message this transaction will put on chain, or nothing. A signature covers the
 * body, and the body commits to the metadata only by its hash: text that does not hash to that
 * commitment is not what gets published, so it is never shown as if it were (the caller still
 * says the transaction includes metadata). With the transaction's own bytes the hash is taken
 * over the metadata exactly as it was sent. Without them it is taken over the canonical
 * encoding, which leaves out a message written in another encoding rather than trust it.
 */
function committedPublicMessage(tx: Cardano.Tx, txCbor?: string): string[] | undefined {
  const commitment = tx.body.auxiliaryDataHash;
  if (!commitment) return undefined;
  try {
    if (txCbor) {
      const data = Serialization.Transaction.fromCbor(Serialization.TxCBOR(txCbor)).auxiliaryData();
      if (!data || auxiliaryHash(data.toCbor()) !== commitment) return undefined;
      return readPublicMessage(data.toCore().blob);
    }
    if (!tx.auxiliaryData || Cardano.computeAuxiliaryDataHash(tx.auxiliaryData) !== commitment) return undefined;
    return readPublicMessage(tx.auxiliaryData.blob);
  } catch {
    return undefined;
  }
}

function poolTerms(params: Cardano.PoolParameters, ctx: ApprovalContext): ApprovalPoolTerms {
  const { numerator, denominator } = params.margin;
  return {
    // Up to 4 decimals, so a small margin never reads as 0.
    marginPercent: String(Number(((numerator / denominator) * 100).toFixed(4))),
    costAda: formatLovelace(BigInt(params.cost)),
    pledgeAda: formatLovelace(BigInt(params.pledge)),
    owners: params.owners.map((owner) => ({ account: String(owner), isOwn: ctx.isOwnRewardAccount(String(owner)) })),
    ...(params.metadataJson?.url ? { metadataUrl: String(params.metadataJson.url) } : {}),
  };
}

function treasuryRecipients(action: Cardano.GovernanceAction, ctx: ApprovalContext): ApprovalProposal['recipients'] {
  if (action.__typename !== Cardano.GovernanceActionType.treasury_withdrawals_action) return [];
  return [...action.withdrawals].map(({ rewardAccount, coin }) => ({
    account: String(rewardAccount),
    ada: formatLovelace(BigInt(coin)),
    isOwn: ctx.isOwnRewardAccount(String(rewardAccount)),
  }));
}

export function buildTxApprovalSummary(tx: Cardano.Tx, ctx: ApprovalContext): TxApprovalSummary {
  const body = tx.body;

  const classify = (address: string): ApprovalOutputKind => {
    if (ctx.changeAddresses.has(address)) return 'change';
    if (ctx.paymentAddresses.has(address)) return 'payment';
    return 'external';
  };

  const toOutput = (o: Cardano.TxOut): ApprovalOutput => {
    const address = String(o.address);
    const kind = classify(address);
    const lovelace = BigInt(o.value?.coins ?? 0n);
    const assets: ApprovalAsset[] = entries(o.value?.assets).map(([unit, quantity]) => {
      const info = ctx.resolveAsset(unit);
      const raw = String(quantity);
      return { unit, label: info.name, quantity: raw, formattedQuantity: formatTokenQuantity(raw, info.decimals) };
    });
    return { address, ada: formatLovelace(lovelace), lovelace, kind, isOwn: kind !== 'external', assets };
  };

  const outputs = (body.outputs ?? []).map(toOutput);
  const feeLovelace = BigInt(body.fee ?? 0n);

  const withdrawals: ApprovalWithdrawal[] = (body.withdrawals ?? []).map((w) => {
    const lovelace = BigInt(w.quantity ?? 0n);
    const rewardAccount = String(w.stakeAddress);
    return { rewardAccount, ada: formatLovelace(lovelace), lovelace, isOwn: ctx.isOwnRewardAccount(rewardAccount) };
  });

  let depositsPaidLovelace = 0n;
  let ownRefundsLovelace = 0n;
  const certificates: ApprovalCertificate[] = ((body.certificates ?? []) as Cardano.Certificate[]).map((cert) => {
    const row: ApprovalCertificate = {
      type: cert.__typename as Cardano.CertificateType,
      stakeCredentialIsOwn: null,
    };
    // A script credential is never the wallet's, whatever its hash: no signer witnesses it.
    const stakeCredential = stakeCredentialOf(cert);
    if (stakeCredential !== null) {
      row.stakeCredentialIsOwn = stakeCredential.type === Cardano.CredentialType.KeyHash
        && ctx.ownStakeKeyHashes.has(stakeCredential.hash.toLowerCase());
    }
    if ('poolId' in cert && cert.poolId) row.poolId = String(cert.poolId);
    if (cert.__typename === Cardano.CertificateType.PoolRegistration) {
      const params = (cert as Cardano.PoolRegistrationCertificate).poolParameters;
      if (params?.id) row.poolId = String(params.id);
      if (params?.rewardAccount) row.refundAccount = String(params.rewardAccount);
      if (params) row.pool = poolTerms(params, ctx);
    }
    if (cert.__typename === Cardano.CertificateType.PoolRetirement) row.retirementEpoch = Number(cert.epoch);
    const deposit = certificateDeposit(cert, ctx.deposits);
    if (deposit) {
      row.depositAda = formatLovelace(deposit.lovelace);
      row.depositDirection = deposit.direction;
      const toWallet = refundIsOwn(cert, ctx, row.stakeCredentialIsOwn);
      if (deposit.direction === 'paid') {
        depositsPaidLovelace += deposit.lovelace;
        row.refundIsOwn = toWallet;
      } else if (toWallet === true) {
        ownRefundsLovelace += deposit.lovelace;
      }
    }
    if ('dRep' in cert && cert.dRep) {
      const drep = cert.dRep as Cardano.DelegateRepresentative;
      if (Cardano.isDRepAlwaysAbstain(drep)) row.drepSentinel = 'alwaysAbstain';
      else if (Cardano.isDRepAlwaysNoConfidence(drep)) row.drepSentinel = 'alwaysNoConfidence';
      else if (Cardano.isDRepCredential(drep)) {
        try {
          row.drepId = String(Cardano.DRepID.cip129FromCredential(drep));
        } catch {
          row.drepId = String(drep.hash);
        }
      }
    }
    return row;
  });

  const mints: ApprovalMint[] = entries(body.mint).map(([unit, quantity]) => {
    const qty = BigInt(String(quantity));
    const info = ctx.resolveAsset(unit);
    const abs = qty < 0n ? -qty : qty;
    return { unit, label: info.name, formattedQuantity: formatTokenQuantity(abs.toString(), info.decimals), isBurn: qty < 0n };
  });

  const votes: ApprovalVote[] = (body.votingProcedures ?? []).map(({ voter, votes: voterVotes }) => {
    const voterHash = String(voter.credential.hash);
    const isOwnVoter =
      (voter.__typename === Cardano.VoterType.dRepKeyHash && ctx.ownDrepKeyHashes.has(voterHash.toLowerCase())) ||
      (voter.__typename === Cardano.VoterType.ccHotKeyHash && ctx.ownCcHotKeyHashes.has(voterHash.toLowerCase()));
    return {
      voterType: voter.__typename,
      voterHash,
      isOwnVoter,
      actions: voterVotes.map((v) => ({
        txId: String(v.actionId.id),
        index: v.actionId.actionIndex,
        vote: voteChoice(v.votingProcedure.vote),
      })),
    };
  });

  const proposals: ApprovalProposal[] = (body.proposalProcedures ?? []).map((p) => {
    const rewardAccount = String(p.rewardAccount);
    depositsPaidLovelace += BigInt(p.deposit ?? 0n);
    return {
      actionType: String(p.governanceAction.__typename),
      depositAda: formatLovelace(BigInt(p.deposit ?? 0n)),
      rewardAccount,
      isOwnRewardAccount: ctx.isOwnRewardAccount(rewardAccount),
      recipients: treasuryRecipients(p.governanceAction, ctx),
      ...(p.anchor?.url ? { anchorUrl: String(p.anchor.url) } : {}),
    };
  });

  const collateralCount = (body.collaterals ?? []).length;
  const collateralReturn = body.collateralReturn ? toOutput(body.collateralReturn) : null;
  const totalCollateralAda = body.totalCollateral != null ? formatLovelace(BigInt(body.totalCollateral)) : null;

  const ownUtxoByRef = new Map<string, Cardano.TxOut>();
  for (const [txIn, txOut] of ctx.ownUtxos ?? []) ownUtxoByRef.set(inputRefOf(txIn), txOut);

  // The wallet's own collateral, and what it loses if a script fails: all of
  // it, less what the collateral return gives back to one of its addresses.
  const collateralHeld = (body.collaterals ?? []).map((c) => ownUtxoByRef.get(inputRefOf(c)));
  const ownCollateralLovelace = collateralHeld.reduce((sum, held) => sum + coinsOf(held), 0n);
  const returnedToOwn = collateralReturn?.isOwn ? collateralReturn.lovelace : 0n;
  let collateralAtRiskAda: string | null = null;
  if (collateralCount > 0 && ctx.ownUtxos && collateralHeld.every((held) => !!held)) {
    const atRisk = ownCollateralLovelace - returnedToOwn;
    collateralAtRiskAda = formatLovelace(atRisk < 0n ? 0n : atRisk);
  }
  // Without the wallet's UTxOs, assume the collateral is the wallet's own.
  const holdsOwnCollateral = collateralCount > 0 && (!ctx.ownUtxos || collateralHeld.some((held) => !!held));
  const referenceInputCount = (body.referenceInputs ?? []).length;
  // Every key the signers sign a required signer with (resolver.ts and keystone.ts) counts as
  // the wallet's own here, so the card never calls a signature the wallet gives foreign.
  const requiredSigners = (body.requiredExtraSignatures ?? []).map((h) => {
    const keyHash = String(h);
    const hash = keyHash.toLowerCase();
    return {
      keyHash,
      isOwn: ctx.ownPaymentKeyHashes.has(hash) || ctx.ownStakeKeyHashes.has(hash)
        || ctx.ownDrepKeyHashes.has(hash) || ctx.ownCcHotKeyHashes.has(hash) || ctx.ownCcColdKeyHashes.has(hash),
    };
  });

  const hasMetadata = !!body.auxiliaryDataHash;
  const validityStartSlot = body.validityInterval?.invalidBefore != null ? Number(body.validityInterval.invalidBefore) : null;
  const ttlSlot = body.validityInterval?.invalidHereafter != null ? Number(body.validityInterval.invalidHereafter) : null;

  const bodyNetworkMismatch = ctx.walletNetworkId !== null && body.networkId !== undefined && body.networkId !== ctx.walletNetworkId;
  const outputNetworkMismatch = ctx.walletNetworkId !== null
    && [...outputs, ...(collateralReturn ? [collateralReturn] : [])].some((o) => {
      const id = addressNetworkId(o.address);
      return id !== null && id !== ctx.walletNetworkId;
    });

  const hasForeignStakeCertificate = certificates.some((c) => c.stakeCredentialIsOwn === false);

  const totalSendingLovelace = outputs.reduce((sum, o) => (o.isOwn ? sum : sum + o.lovelace), 0n);
  const ownWithdrawalLovelace = withdrawals.reduce((sum, w) => (w.isOwn ? sum + w.lovelace : sum), 0n);
  // A treasury donation leaves the wallet like a payment, so it is part of
  // what the user pays and a donating transaction is never "internal".
  const donationLovelace = body.donation != null ? BigInt(body.donation) : 0n;

  // What leaves the wallet. With the wallet's UTxOs known this is exact: its own
  // inputs minus what comes back to its own addresses (deposits, fee and every
  // payment included). Otherwise, or when an input is neither the wallet's nor a
  // script's, estimate from the body: outputs to others, fee, donation and the
  // deposits paid, less only the wallet's own withdrawals and refunds.
  const scriptSpent = scriptSpentInputRefs(tx);
  let ownInputLovelace = 0n;
  let unmatchedInputCount = 0;
  for (const input of body.inputs ?? []) {
    const ref = inputRefOf(input);
    const held = ownUtxoByRef.get(ref);
    if (held) ownInputLovelace += coinsOf(held);
    else if (!scriptSpent.has(ref)) unmatchedInputCount += 1;
  }
  const { listedInputs, createdListings } = marketEffects(tx, outputs, ctx);
  const ownOutputLovelace = outputs.reduce((sum, o) => (o.isOwn ? sum + o.lovelace : sum), 0n);
  const youPayLovelace = ctx.ownUtxos && unmatchedInputCount === 0
    ? ownInputLovelace - ownOutputLovelace
    : feeLovelace + totalSendingLovelace + donationLovelace + depositsPaidLovelace - ownWithdrawalLovelace - ownRefundsLovelace;

  const requiresForeignValueAck =
    certificates.some((c) => c.depositDirection === 'paid' && c.refundIsOwn === false)
    || proposals.some((p) => !p.isOwnRewardAccount)
    || (holdsOwnCollateral && !!collateralReturn && !collateralReturn.isOwn);

  const isInternal = outputs.length > 0 && outputs.every((o) => o.isOwn)
    && certificates.length === 0 && mints.length === 0 && collateralCount === 0
    && votes.length === 0 && proposals.length === 0 && withdrawals.every((w) => w.isOwn)
    && donationLovelace === 0n;

  const feeAda = formatLovelace(feeLovelace);
  return {
    outputs,
    feeAda,
    withdrawals,
    certificates,
    mints,
    votes,
    proposals,
    collateralCount,
    collateralReturn,
    totalCollateralAda,
    referenceInputCount,
    requiredSigners,
    hasMetadata,
    publicMessage: committedPublicMessage(tx, ctx.txCbor),
    validityStartSlot,
    ttlSlot,
    bodyNetworkMismatch,
    outputNetworkMismatch,
    hasForeignStakeCertificate,
    collateralAtRiskAda,
    unmatchedInputCount: ctx.ownUtxos ? unmatchedInputCount : 0,
    requiresForeignValueAck,
    treasuryDonationAda: donationLovelace > 0n ? formatLovelace(donationLovelace) : null,
    listedInputs,
    createsListing: createdListings.length > 0,
    createdListingCount: createdListings.length,
    createdListings,
    requiresMarketAck: createdListings.some(createdListingWarns) || listedInputs.some((l) => l.nftLeavesWallet),
    totals: {
      totalSendingAda: formatLovelace(totalSendingLovelace),
      feeAda,
      ownWithdrawalAda: ownWithdrawalLovelace > 0n ? formatLovelace(ownWithdrawalLovelace) : undefined,
      youPayAda: formatLovelace(youPayLovelace < 0n ? 0n : youPayLovelace),
      isInternal,
    },
    isInternal,
  };
}

/** Ownership context from the wallet's derived key set (WalletStore.state.keys). */
export function approvalContextFromKeys(
  keys: {
    payment?: Array<{ address?: string; cred: string }>;
    change?: Array<{ address?: string; cred: string }>;
    stake?: Array<{ address?: string; cred: string }>;
    drep105?: Array<{ cred: string }>;
    drep129?: Array<{ cred: string }>;
    ccHot?: Array<{ cred: string }>;
    ccCold?: Array<{ cred: string }>;
  } | null | undefined,
  walletNetworkId: Cardano.NetworkId | null,
  resolveAsset: (unit: string) => ApprovalAssetInfo,
  extras: { ownUtxos?: readonly Cardano.Utxo[]; deposits?: ApprovalDeposits; txCbor?: string; market: ApprovalMarketContext },
): ApprovalContext {
  const addrs = (list?: Array<{ address?: string }>) => new Set((list ?? []).map((k) => k.address).filter((a): a is string => !!a));
  return {
    paymentAddresses: addrs(keys?.payment),
    changeAddresses: addrs(keys?.change),
    ownPaymentKeyHashes: credSet(keys?.payment, keys?.change),
    ownStakeKeyHashes: credSet(keys?.stake),
    // The key set's shape here lacks paths, which ownership never reads.
    isOwnRewardAccount: (account) => !!stakeKeyFor(keys as KeySet, account),
    ownDrepKeyHashes: credSet(keys?.drep105, keys?.drep129),
    ownCcHotKeyHashes: credSet(keys?.ccHot),
    ownCcColdKeyHashes: credSet(keys?.ccCold),
    walletNetworkId,
    resolveAsset,
    ownUtxos: extras.ownUtxos,
    deposits: extras.deposits,
    txCbor: extras.txCbor,
    ownListings: extras.market.ownListings,
    listingScriptHashes: extras.market.listingScriptHashes,
    listingFees: extras.market.listingFees,
    listingDeployments: extras.market.listingDeployments,
  };
}

/**
 * The market part of the approval context, for a UI context: the wallet's own listings as the
 * store holds them (`walletStore.listedListings`, whose bigint fields are decimal strings outside
 * the worker, so they are revived here) and the network's deployments
 * (`networks.resolveNftMarketDeployments`): their script hashes and fee parameters. Never gated
 * on the `isNftMarketEnabled` flag: the preview applies whatever the flag says, as the signing
 * guard does. A malformed stored row is skipped; with nothing stored and no deployments every part
 * is empty and the summary is as it was before the market existed.
 */
export function approvalMarketContext(
  listedListings: unknown,
  deployments: readonly NftMarketDeployment[],
): ApprovalMarketContext {
  return {
    ownListings: new Map(reviveOwnListings(listedListings).map((listing) => [listing.ref.toLowerCase(), listing])),
    listingScriptHashes: new Set(deployments.map((deployment) => deployment.scriptHash.toLowerCase())),
    listingFees: new Map(deployments.map((deployment) => [
      deployment.scriptHash.toLowerCase(),
      { feeBps: deployment.feeBps, minFeeLovelace: deployment.minFeeLovelace, maxFeeLovelace: deployment.maxFeeLovelace },
    ])),
    listingDeployments: deployments,
  };
}

/** Protocol deposits from the epoch parameters, whatever form they arrive in. */
export function approvalDepositsFrom(
  params: { stakeKeyDeposit?: unknown; poolDeposit?: unknown } | null | undefined,
): ApprovalDeposits {
  const toLovelace = (value: unknown): bigint | undefined => {
    if (value == null || value === '') return undefined;
    try {
      return BigInt(String(value));
    } catch {
      return undefined;
    }
  };
  return { stakeKey: toLovelace(params?.stakeKeyDeposit), pool: toLovelace(params?.poolDeposit) };
}

/** TransactionDetailsCard props for a summary (outputs, own withdrawals, totals). */
export function toTransactionDetailsCardProps(summary: TxApprovalSummary, truncate: (value: string) => string) {
  const outputs = summary.outputs.map((o) => ({
    kind: (o.kind === 'external' ? 'external' : o.kind === 'change' ? 'change' : 'own') as 'external' | 'change' | 'own',
    truncatedAddress: truncate(o.address),
    fullAddress: o.address,
    ada: o.ada,
    assets: o.assets.map((a) => ({ unit: a.unit, label: a.label, formattedQuantity: a.formattedQuantity })),
    // Always +N regardless of count; names live in the tooltip.
    assetPillLabel: o.assets.length > 0 ? `+${o.assets.length}` : '',
  }));
  const own = summary.withdrawals.filter((w) => w.isOwn);
  const withdrawal = summary.totals.ownWithdrawalAda && own.length > 0
    ? { truncatedStakeAddress: truncate(own[0].rewardAccount), ada: summary.totals.ownWithdrawalAda }
    : null;
  return {
    outputs,
    withdrawal,
    totals: {
      totalSendingAda: summary.totals.totalSendingAda,
      feeAda: summary.totals.feeAda,
      withdrawalAda: summary.totals.ownWithdrawalAda,
      youPayAda: summary.totals.youPayAda,
      isInternal: summary.totals.isInternal,
    },
  };
}
