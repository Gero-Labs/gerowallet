/**
 * Nexus transaction builder API client.
 *
 * Replaces client-side buildCardanoTransaction calls with server-side builds via
 * nexus's /api/tx/build* endpoints. Server-side building is preferable because:
 *   - protocol params are always fresh (server fetches from chain)
 *   - fee calculation matches the canonical Cardano JVM/Aiken impl
 *   - upgrades happen on the server, no extension release required
 *
 * Auth: none on the client. Requests go to gero-backend's Nexus proxy
 * (VITE_NEXUS_URL → <backend>/api/nexus), which injects the Nexus API key
 * server-side. The backend gates the extension by Origin/IP.
 */

import axios, { AxiosError } from 'axios';
import { installSignedResponses } from './signedResponses';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { matchesTransferMessage } from '@/shared/utils/cip20Cbor';
import i18n from '@/plugins/i18n';
import { Network } from '@/models/types';
import { filterOutCollateralFromUTxOs } from '@/chrome/serialization';
import { inlineDatumPlutusData } from '@/shared/utils/utxoCbor';
import { debugLog } from '@/utils/debug';
import {
  drepRegistrationMatches,
  drepUpdateMatches,
  parseDRepTarget,
  stakeCertificatesMatch,
  stakeCredentialOf,
  TxIntentMismatchError,
  verifyTxIntent,
  type IntendedOutput,
  type TxIntent,
} from '@/shared/utils/txIntentGuard';
import { forEachAsset, selectInputCandidates, type InputSelectionOptions } from './nexusInputSelection';
import { parseNftMarketBuildResponse, type NftMarketBuildResponse } from './nftMarketValidation';

export { InputLimitError, NEXUS_MAX_INPUTS, selectInputCandidates } from './nexusInputSelection';
export type { InputSelection, InputSelectionOptions } from './nexusInputSelection';
export type { NftMarketBuildResponse } from './nftMarketValidation';

// ── Request / response types matching nexus's BuildTxRequest / BuildTxResponse ──

/**
 * Nexus expects assets split into policyId (first 56 hex chars) and assetName
 * (remaining hex chars), unlike CIP-30 which uses a single concatenated `unit`.
 */
export interface NexusTxAsset {
  policyId: string;
  assetName: string;
  quantity: string;
}

/**
 * Split a Cardano `unit` (policyId + assetName concatenated as hex) into the
 * separate fields nexus's TxAssetRequest expects.
 *
 * Examples:
 *   "10a49b...4745524f"  → { policyId: "10a49b...", assetName: "4745524f" }  // GERO
 *   "10a49b...0014df10..." → { policyId: "10a49b...", assetName: "0014df10..." }  // ref token
 *   "abc...56hex"        → { policyId: "abc...", assetName: "" }  // empty-name token
 */
function splitAssetUnit(unit: string): { policyId: string; assetName: string } {
  return {
    policyId: unit.slice(0, 56),
    assetName: unit.slice(56),
  };
}

export interface NexusTxOutput {
  address: string;
  lovelace: string;
  assets?: NexusTxAsset[];
}

export interface NexusTxInput {
  txHash: string;
  outputIndex: number;
  address: string;
  lovelace: string;
  assets?: NexusTxAsset[];
  dataHash?: string;
  inlineDatum?: string;
  referenceScriptHash?: string;
}

/**
 * Reward withdrawal attached to a transfer tx. Matches Nexus's TxWithdrawalRequest.
 * Maps to the tx body's `withdrawals` field (separate from `certificates`).
 */
export interface NexusTxWithdrawal {
  stakeAddress: string;
  amount: string;
}

export interface BuildTxRequest {
  outputs: NexusTxOutput[];
  changeAddress: string;
  utxos?: NexusTxInput[];
  senderAddress?: string;
  network?: 'MAINNET' | 'PREPROD';
  ttl?: number;
  metadata?: Record<string, unknown>;
  /** When true, forces selection of ALL UTxOs (used for send-max). */
  selectAll?: boolean;
  /** Optional reward withdrawals to pull into the tx. */
  withdrawals?: NexusTxWithdrawal[];
}

export interface BuildTxResponse {
  tx_cbor: string;
  tx_hash: string;
  estimated_fee?: string;
  estimated_signatures?: number;
}

/**
 * Plain reward-withdrawal build request. Matches nexus `BuildWithdrawalTxRequest`.
 * Note: this endpoint takes a single stakeAddress + amount and does NOT accept extra
 * outputs/metadata — so the CIP-149 donation path stays on the client builder for now.
 */
export interface BuildWithdrawalTxRequest {
  stakeAddress: string;
  amount: string;
  changeAddress: string;
  utxos?: NexusTxInput[];
  senderAddress?: string;
  network?: 'MAINNET' | 'PREPROD';
  ttl?: number;
}

/**
 * Stake-key registration / deregistration build request. Matches nexus
 * `BuildStakeRegistrationTxRequest`. Note: this endpoint does NOT accept a
 * `withdrawals` field, so a deregistration that also claims pending rewards
 * must stay on the client builder until the endpoint gains withdrawal support.
 */
export interface BuildStakeRegistrationTxRequest {
  stakeAddress: string;
  changeAddress: string;
  utxos?: NexusTxInput[];
  senderAddress?: string;
  network?: 'MAINNET' | 'PREPROD';
  deregister: boolean;
  ttl?: number;
}

/**
 * Stake-pool delegation build request. Matches nexus `BuildDelegationTxRequest`.
 * Pool-only (emits a single StakeDelegation cert); set `includeStakeRegistration`
 * to prepend a stake-key registration (deposit folded server-side). No vote cert —
 * for the combined pool+vote first-delegation flow use BuildVoteDelegationTxRequest.
 */
export interface BuildDelegationTxRequest {
  stakeAddress: string;
  poolId: string;
  changeAddress: string;
  utxos?: NexusTxInput[];
  senderAddress?: string;
  network?: 'MAINNET' | 'PREPROD';
  includeStakeRegistration?: boolean;
  ttl?: number;
}

/**
 * Vote-delegation build request. Matches nexus `BuildVoteDelegationTxRequest`.
 * `drepId`: `drep_always_abstain` | `drep_always_no_confidence` | bech32 | hex.
 * `poolId` present → combined pool+vote (StakeVoteDelegCert / StakeVoteRegDelegCert);
 * `includeStakeRegistration` → prepend registration, deposit folded server-side.
 * `compensationBasisPoints` adds the CIP-149 donation metadata.
 * `certificateEncoding: 'separate'` emits individual certs, which Trezor and Ledger's
 * Cardano app 7 need: Ledger sends it, and the built tx is then refused if it carries
 * a combined cert. Leave unset (combined) for software wallets; Trezor stays on the
 * client builder for now.
 */
export interface BuildVoteDelegationTxRequest {
  stakeAddress: string;
  drepId: string;
  changeAddress: string;
  poolId?: string;
  utxos?: NexusTxInput[];
  senderAddress?: string;
  network?: 'MAINNET' | 'PREPROD';
  includeStakeRegistration?: boolean;
  compensationBasisPoints?: number;
  certificateEncoding?: 'combined' | 'separate';
  ttl?: number;
}

/**
 * DRep registration / retirement build request. Matches nexus
 * `BuildDRepRegistrationTxRequest`.
 *
 * Takes the raw 28-byte credential (`drepCredentialHash`, exactly 56 hex chars)
 * plus a `scriptCredential` flag — NOT a bech32 drep id, unlike
 * BuildVoteDelegationTxRequest. Use `parseDRepId()` (or `walletStore.keys.drep129[0].cred`)
 * to get it.
 *
 * `deregister: true` emits `UnregDRepCert` and folds the deposit REFUND in as a
 * negative implicit deposit; otherwise `RegDRepCert` locks the deposit. Either
 * way the deposit comes from the server's own protocol params, so no amount is
 * sent from the client.
 *
 * The anchor is attached only when BOTH `anchorUrl` and `anchorDataHash` are
 * present. Server-side validation: `anchorUrl` must match `^https?://.*` and be
 * at most 128 characters (so an `ipfs://` URI must be given as a gateway URL),
 * and `anchorDataHash` must be exactly 64 hex characters. There is no
 * `certificateEncoding` on this endpoint — the certs it emits are single, not
 * combined, so there is nothing to split for Trezor.
 */
export interface BuildDRepRegistrationTxRequest {
  drepCredentialHash: string;
  changeAddress: string;
  scriptCredential?: boolean;
  anchorUrl?: string;
  anchorDataHash?: string;
  deregister?: boolean;
  utxos?: NexusTxInput[];
  senderAddress?: string;
  network?: 'MAINNET' | 'PREPROD';
  ttl?: number;
}

/**
 * DRep profile update build request. Matches nexus `BuildDRepUpdateTxRequest`
 * (`POST /api/tx/build/drep-update`): a registered DRep publishes a new metadata
 * anchor with an `update_drep_cert`. No deposit is taken or returned and the DRep
 * ID does not change.
 *
 * Same credential form and anchor limits as BuildDRepRegistrationTxRequest. Both
 * anchor fields are required HERE although Nexus takes a request with neither:
 * that builds an update with no anchor, which removes the published profile, and
 * the wallet has no flow that means to do that.
 */
export interface BuildDRepUpdateTxRequest {
  drepCredentialHash: string;
  changeAddress: string;
  scriptCredential?: boolean;
  anchorUrl: string;
  anchorDataHash: string;
  utxos?: NexusTxInput[];
  senderAddress?: string;
  network?: 'MAINNET' | 'PREPROD';
  ttl?: number;
}

/**
 * CIP-113 transfer build request. Matches nexus `Cip113TransferRequest`
 * (`POST /api/tx/build/cip113-transfer`). Nexus re-reads every referenced UTxO from chain.
 */
export interface Cip113TransferBuildRequest {
  /** Policy id followed by the hex asset name. */
  unit: string;
  /** Base units, a positive integer. */
  quantity: string;
  /** The recipient as typed: base or enterprise address, or a PLB address of this deployment. */
  recipientAddress: string;
  /** The wallet's programmable UTxOs to spend, all one owner (at most 20). */
  programmableInputs: { txHash: string; outputIndex: number }[];
  /** The wallet's spendable UTxOs for fee, the ADA that travels with the tokens, and collateral (at most 50). */
  feeInputs: NexusTxInput[];
  changeAddress: string;
  /** Let Nexus lend pool collateral when no fee input is ADA-only and at least 5 ADA. Defaults to true. */
  allowSponsoredCollateral?: boolean;
}

/** Most fee inputs Nexus's CIP-113 transfer builder accepts in one request. */
export const CIP113_MAX_FEE_INPUTS = 50;

/**
 * Matches nexus `Cip113TransferResponse`. Advisory only: the wallet verifies the
 * transaction itself before signing (src/chrome/cip113VerifyTransfer.ts).
 */
export interface Cip113TransferBuildResponse {
  tx_cbor: string;
  tx_hash: string;
  estimated_fee?: string;
  moduleId?: string;
  transferLogicHash?: string;
  recipientProgrammableAddress?: string;
  recipientOwner?: { type?: string; hash?: string };
  lovelaceToRecipient?: string;
  changeProgrammableAddress?: string;
  requiredSigners?: string[];
  registryNodeRef?: string;
  validityStart?: number;
  ttl?: number;
  /** `txHash#index` of Nexus pool collateral; the transaction then needs Nexus's cosign. */
  sponsoredCollateralRef?: string;
}

/**
 * Legacy marketplace cancel build request. Matches nexus `LegacyListingCancelRequest`
 * (`POST /api/tx/build/legacy-listing-cancel`, mainnet only). Nexus re-reads every listed
 * UTxO from chain and answers 422 `LISTING_NOT_FOUND` for one already spent.
 */
export interface LegacyCancelBuildRequest {
  /** The legacy UTxOs to cancel (1 to 10). */
  listings: { txHash: string; outputIndex: number }[];
  /** The wallet's spendable UTxOs for the fee and collateral (at most 50). */
  feeInputs: NexusTxInput[];
  /** Where every asset and the ADA locked in the cancelled UTxOs go. */
  returnAddress: string;
  changeAddress: string;
  /** Let Nexus lend pool collateral when no fee input is ADA-only and at least 5 ADA. */
  allowSponsoredCollateral?: boolean;
}

/**
 * Matches nexus `LegacyListingCancelResponse`. Advisory only: the wallet verifies the
 * transaction itself before signing it.
 */
export interface LegacyCancelBuildResponse {
  tx_cbor: string;
  tx_hash: string;
  estimated_fee?: string;
  requiredSigners?: string[];
  /** `txHash#index` of Nexus pool collateral; the transaction then needs Nexus's cosign. */
  sponsoredCollateralRef?: string;
}

/** A payee of a listing besides the seller and the fee address: a creator royalty. */
export interface NftMarketRoyaltyPayee {
  address: string;
  /** Lovelace, a decimal string. */
  lovelace: string;
}

/** The UTxO of a listing: a Gero listing, or (migrate) a legacy one. */
export interface NftMarketListingRef {
  txHash: string;
  outputIndex: number;
}

/**
 * Gero market list build request (`POST /api/tx/build/nft-market/list`). The worker chooses
 * every value and checks the built datum against them, so `royalties` are the ones it
 * computed, not ones Nexus looks up.
 */
export interface NftMarketListBuildRequest {
  /** Policy id followed by the hex asset name. */
  unit: string;
  /** What the buyer pays the payees, lovelace as a decimal string. */
  priceLovelace: string;
  /** Payment key hash (56 hex) of the address the NFT is listed from; must sign cancels. */
  ownerPkh: string;
  /** Where the seller's proceeds and the deposit go; the datum's `seller_address`. */
  sellerAddress: string;
  /** The seller's stake credential hash (56 hex): the listing sits at the script plus this. */
  stakeCredential: string;
  /** Phase 1 lists publicly only: a private listing (a buyer key) is phase 1b. */
  buyerPkh: null;
  royalties: NftMarketRoyaltyPayee[];
  /** The wallet's spendable UTxOs: the NFT's own, and ADA for the deposit and the fee. */
  feeInputs: NexusTxInput[];
  changeAddress: string;
}

/**
 * Gero market cancel build request (`POST /api/tx/build/nft-market/cancel`). Nexus re-reads
 * the listing from chain and answers 422 `LISTING_NOT_FOUND` for one already spent.
 */
export interface NftMarketCancelBuildRequest {
  listingRef: NftMarketListingRef;
  /** Where the NFT and the ADA locked in the listing go. */
  returnAddress: string;
  feeInputs: NexusTxInput[];
  changeAddress: string;
  /** Let Nexus lend pool collateral when no fee input is ADA-only and at least 5 ADA. */
  allowSponsoredCollateral?: boolean;
}

/**
 * Gero market reprice build request (`POST /api/tx/build/nft-market/reprice`). The new
 * listing keeps the old datum's owner, seller address and buyer; the price is new, and so are
 * the royalties: the worker computes them for the new price from the collection's current terms,
 * exactly as for a list. Nexus sizes the deposit as a new listing's, the difference to the old
 * one paid from, or returned to, the wallet.
 */
export interface NftMarketRepriceBuildRequest {
  listingRef: NftMarketListingRef;
  priceLovelace: string;
  royalties: NftMarketRoyaltyPayee[];
  feeInputs: NexusTxInput[];
  changeAddress: string;
  allowSponsoredCollateral?: boolean;
}

/**
 * Gero market buy build request (`POST /api/tx/build/nft-market/buy`). Public listings only.
 */
export interface NftMarketBuyBuildRequest {
  listingRef: NftMarketListingRef;
  /** Where the NFT goes. */
  buyerAddress: string;
  feeInputs: NexusTxInput[];
  changeAddress: string;
  allowSponsoredCollateral?: boolean;
}

/**
 * Migrate build request (`POST /api/tx/build/nft-market/migrate`): cancels a legacy listing
 * and lists the NFT at the Gero contract in one transaction. Mainnet only, as the legacy
 * contracts are.
 */
export interface NftMarketMigrateBuildRequest {
  legacyRef: NftMarketListingRef;
  priceLovelace: string;
  ownerPkh: string;
  sellerAddress: string;
  stakeCredential: string;
  royalties: NftMarketRoyaltyPayee[];
  feeInputs: NexusTxInput[];
  changeAddress: string;
  allowSponsoredCollateral?: boolean;
}

// ── Axios client ──

const nexusTxClient = axios.create({
  baseURL: import.meta.env['VITE_NEXUS_URL'],
  timeout: 60_000,
  headers: { 'Content-Type': 'application/json' },
});
// gero-backend relays Nexus and signs what it relays (build-time mode; off by default).
installSignedResponses(nexusTxClient, 'gero-backend');

/**
 * The message a Nexus error body carries, with the field-level reasons a bean
 * validation rejection lists beside it (`ErrorResponse.validationErrors`, e.g.
 * "utxos: Maximum 200 UTXOs allowed per request"). Without them a 400 reads as
 * the bare "Validation failed" and nothing says which field was refused.
 */
export function nexusErrorMessage(
  body: { message?: unknown; validationErrors?: unknown } | undefined,
): string | undefined {
  if (typeof body?.message !== 'string' || !body.message) return undefined;
  const details = Array.isArray(body.validationErrors)
    ? body.validationErrors.filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
    : [];
  return details.length ? `${body.message}: ${details.join('; ')}` : body.message;
}

/**
 * The `errorCode` of a Nexus error (e.g. a CIP-113 422 `MODULE_UNSUPPORTED`), read from the
 * response the interceptor below keeps on the error. Undefined for any other error.
 */
export function nexusErrorCode(error: unknown): string | undefined {
  const code = (error as { response?: { data?: { errorCode?: unknown } } })?.response?.data?.errorCode;
  return typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : undefined;
}

/**
 * The `errorCode`s Nexus raises for the Gero NFT market (its `NftMarketException`, HTTP 422), the
 * only ones the wallet believes from a market build or read. Any other code in a response is not a
 * market code: it may be one the wallet itself uses for another stage (`SUBMIT_FAILED`,
 * `WRONG_PASSWORD`, `EXPIRED`, `INPUT_SPENT`, `VERIFY_FAILED`, ...), and passed through it would
 * make a prepare that signed nothing read as a password prompt or a transaction that may have been
 * sent. Keep it equal to Nexus's list; a code Nexus adds is unknown here until it is added.
 */
export const NFT_MARKET_NEXUS_ERROR_CODES: ReadonlySet<string> = new Set([
  'NETWORK_UNSUPPORTED',
  'LISTING_NOT_FOUND',
  'NOT_GERO_LISTING',
  'PRIVATE_LISTING',
  'DATUM_UNREADABLE',
  'NFT_NOT_FOUND',
  'PRICE_TOO_LOW',
  'SELLER_SHARE_TOO_LOW',
  'TOO_MANY_ROYALTIES',
  'OFFER_NOT_MOVABLE',
  'TOO_MANY_LISTINGS',
  'EVALUATION_FAILED',
  'INSUFFICIENT_ADA',
  'NO_COLLATERAL',
  'FEE_INPUT_SPENT',
]);

/** `nexusErrorCode`, but only for a code in NFT_MARKET_NEXUS_ERROR_CODES; undefined for any other. */
export function nexusMarketErrorCode(error: unknown): string | undefined {
  const code = nexusErrorCode(error);
  return code !== undefined && NFT_MARKET_NEXUS_ERROR_CODES.has(code) ? code : undefined;
}

// Surface the Nexus error body's message so callers can parse it
// (e.g. "Insufficient ADA to cover minimum UTXO for change output...").
// The backend proxy forwards the upstream status + JSON body verbatim.
nexusTxClient.interceptors.response.use(
  (res) => res,
  async (error: AxiosError) => {
    const message = nexusErrorMessage(error.response?.data as Parameters<typeof nexusErrorMessage>[0]);
    if (message) {
      // Pass the raw message through so callers that parse it (SendDialog's
      // inline ADA-shortage display) still work; friendly mapping happens at the
      // display layer (useTransactionSigning / DAppOverlay) via friendlyTxError.
      const enriched = new Error(message);
      (enriched as Error & { response?: unknown }).response = error.response;
      throw enriched;
    }
    throw error;
  }
);

// ── Rate limit ──

/**
 * Per-call options of the build calls a sweep makes (buildTransferTx, calculateMaxAda).
 * None of them changes a call that does not pass them.
 */
export interface NexusCallOptions {
  /** Wait out a 429 and ask again, instead of failing on it. The call is an unsigned build, so asking twice has no effect. */
  rateLimitRetry?: boolean;
  /** Aborts the request in flight, and a wait between attempts; the call rejects with the abort reason. */
  signal?: AbortSignal;
  /** Called with how long the next wait is, just before it starts. */
  onRateLimited?: (waitMs: number) => void;
}

/** First wait after a 429; doubles on each further one. */
const RATE_LIMIT_BACKOFF_MS = 2_000;
/** Longest single wait. */
const RATE_LIMIT_MAX_WAIT_MS = 15_000;
/** All the waits of one call together may not pass this: it outlasts a whole minute window. */
const RATE_LIMIT_WAIT_BUDGET_MS = 90_000;

function responseStatus(error: unknown): number | undefined {
  const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof status === 'number' ? status : undefined;
}

/** The `Retry-After` seconds of a 429, as the interceptor keeps the response on the error. Zero when absent or not a number. */
function retryAfterMs(error: unknown): number {
  const headers = (error as { response?: { headers?: unknown } } | null)?.response?.headers as
    | { get?: (name: string) => unknown; [name: string]: unknown }
    | undefined;
  if (!headers) return 0;
  // Axios hands every response, a failed one included, an AxiosHeaders whose `get` ignores case;
  // the plain-object branch only serves a hand-built response with lower-cased keys.
  const raw = typeof headers.get === 'function' ? headers.get('retry-after') : headers['retry-after'];
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The request was aborted', 'AbortError');
}

/** Resolves after `ms`, or rejects with the abort reason as soon as `signal` aborts. */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!signal) {
      setTimeout(resolve, ms);
      return;
    }
    if (signal.aborted) {
      reject(abortReason(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Run `send` and, with `rateLimitRetry`, wait out a 429 and run it again.
 *
 * gero-backend's Nexus proxy puts every /api/tx/* request in a per-IP write bucket: 3 a
 * second and 20 a minute, both fixed windows (the minute starts at its first hit). Over
 * either it answers 429 with `Retry-After: 1`, which understates a spent minute window
 * by up to 59 s, so the wait is the larger of Retry-After and a doubling back-off
 * (2, 4, 8 s, then 15 s), and the waits of one call may add up to 90 s before it gives
 * up and rethrows the last 429. A sweep needs merges + 2 such requests, more than one
 * window holds for a wallet of a few thousand UTxOs. Nothing but a 429 is retried.
 */
export async function postWithRateLimitRetry<T>(send: () => Promise<T>, options: NexusCallOptions | undefined): Promise<T> {
  const signal = options?.signal;
  let waited = 0;
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw abortReason(signal);
    try {
      return await send();
    } catch (error) {
      if (!options?.rateLimitRetry || responseStatus(error) !== 429) throw error;
      const waitMs = Math.min(RATE_LIMIT_MAX_WAIT_MS, Math.max(retryAfterMs(error), RATE_LIMIT_BACKOFF_MS * 2 ** attempt));
      if (waited + waitMs > RATE_LIMIT_WAIT_BUDGET_MS) throw error;
      options.onRateLimited?.(waitMs);
      await wait(waitMs, signal);
      waited += waitMs;
    }
  }
}

// ── Helpers ──

/**
 * Map the wallet's typed Network value (e.g. 'Mainnet', 'Preprod') to nexus's
 * `network` query-param format. Nexus expects the chain-prefixed slug
 * (`cardano-mainnet` / `cardano-preprod`) — the same format its other endpoints
 * (/api/addresses/{addr}/utxos, /api/aggregator/*) use. It rejects the bare
 * `MAINNET`/`PREPROD` with "Invalid value '…' for parameter 'network'".
 * Returns undefined if unsupported, letting the server fall back to its default.
 */
export function toNexusNetwork(
  network: string | undefined,
): 'cardano-mainnet' | 'cardano-preprod' | 'cardano-preview' | 'cardano-musashi' | undefined {
  if (network === Network.MAINNET) return 'cardano-mainnet';
  if (network === Network.PREPROD) return 'cardano-preprod';
  if (network === Network.PREVIEW) return 'cardano-preview';
  if (network === Network.MUSASHI) return 'cardano-musashi';
  return undefined;
}

function writableNetwork(network: string | undefined) {
  if (network && ['musashi', 'cardano-musashi', 'cardano_musashi'].includes(network.toLowerCase())) {
    throw new Error('Musashi watch wallets cannot build transactions');
  }
  return toNexusNetwork(network);
}

/**
 * Convert a single Cardano.Utxo (handles both Map and plain-object asset shapes,
 * since chrome.storage round-trips can flatten Map → Object) into the nexus
 * TxInputRequest shape.
 */
export function cardanoUtxoToNexusInput(utxo: Cardano.Utxo): NexusTxInput {
  const txIn = utxo[0];
  const txOut = utxo[1];

  const assets: NexusTxAsset[] = [];
  forEachAsset(txOut, (unit, quantity) => {
    const { policyId, assetName } = splitAssetUnit(unit);
    assets.push({ policyId, assetName, quantity: quantity.toString() });
  });

  // The datum's CBOR hex, as the builder's cardano-client-lib Utxo takes it. An output
  // holds an inline datum or a datum hash, never both: the hash beside an inline datum is
  // derived, and sending it would describe a datum-HASH output.
  const inlineDatum = txOut.datum != null ? inlineDatumPlutusData(txOut.datum).toCbor() : undefined;

  return {
    txHash: String(txIn.txId),
    outputIndex: txIn.index,
    address: String(txOut.address),
    lovelace: String(txOut.value.coins),
    assets: assets.length > 0 ? assets : undefined,
    dataHash: !inlineDatum && txOut.datumHash ? String(txOut.datumHash) : undefined,
    inlineDatum,
  };
}

/**
 * Convert a Cardano.TxOut into the nexus TxOutputRequest shape, splitting each
 * asset `unit` (policyId+assetName concat) into nexus's separate fields. Handles
 * Map / array / plain-object asset shapes (chrome.storage round-trips flatten
 * Map → Object). Shared by the send-like flows migrating off the client builder.
 */
export function txOutToNexusOutput(out: Cardano.TxOut): NexusTxOutput {
  const assets: NexusTxAsset[] = [];
  forEachAsset(out, (unit, quantity) => {
    const { policyId, assetName } = splitAssetUnit(unit);
    assets.push({ policyId, assetName, quantity: quantity.toString() });
  });

  return {
    address: String(out.address),
    lovelace: String(out.value.coins),
    assets: assets.length > 0 ? assets : undefined,
  };
}

/**
 * Map wallet UTxOs to nexus inputs, excluding the reserved dApp-collateral UTxO so a
 * server-built tx doesn't spend it — mirrors buildCardanoTransaction's `excludeCollateral`
 * default (src/shared/utils/builder.ts). Nexus has no notion of a reserved collateral
 * UTxO, so the filtering must happen here. Falls back to the unfiltered set when
 * filtering would leave no inputs (e.g. the collateral UTxO is the only one).
 *
 * Pass `excludeCollateral: false` for a flow that must be free to spend the collateral
 * UTxO (mirrors the builder's `excludeCollateral` param, e.g. CollateralTab's Set-Collateral).
 *
 * Never sends more than NEXUS_MAX_INPUTS: over that, selectInputCandidates picks the
 * candidates, so pass the outputs' asset needs in `selection` when there are any.
 */
export function walletUtxosToNexusInputs(
  utxos: Cardano.Utxo[],
  collateral?: Cardano.Utxo | null,
  excludeCollateral = true,
  selection?: InputSelectionOptions,
): NexusTxInput[] {
  let list = utxos;
  if (excludeCollateral && collateral) {
    const filtered = filterOutCollateralFromUTxOs(utxos, collateral);
    if (filtered.length > 0) list = filtered;
  }
  return nexusInputsFrom(list, selection);
}

/** Map UTxOs to Nexus inputs under the request limit; over it, selectInputCandidates chooses the candidates. */
function nexusInputsFrom(utxos: Cardano.Utxo[], selection?: InputSelectionOptions): NexusTxInput[] {
  return selectInputCandidates(utxos, selection).utxos.map(cardanoUtxoToNexusInput);
}

/**
 * Base units of every non-ADA asset the outputs carry, keyed by unit, so
 * selectInputCandidates keeps their holders ahead of plain lovelace.
 */
export function requiredAssetsFromOutputs(outputs: NexusTxOutput[]): Map<string, bigint> {
  const required = new Map<string, bigint>();
  for (const output of outputs) {
    for (const asset of output.assets ?? []) {
      const unit = asset.policyId + asset.assetName;
      try {
        required.set(unit, (required.get(unit) ?? BigInt(0)) + BigInt(asset.quantity));
      } catch {
        /* non-numeric quantity: Nexus rejects that output itself */
      }
    }
  }
  return required;
}

// ── Built-transaction verification ──
//
// Nexus builds the transaction, but the wallet decides what it signs: every build
// below is decoded and compared with the request before the CBOR is handed back.
// A transaction that pays anyone the request did not name, spends a UTxO the
// wallet did not offer, or carries a certificate, withdrawal, mint, vote or
// collateral the flow did not ask for is refused here, so no caller can sign it.

interface BuildContextFields {
  changeAddress: string;
  senderAddress?: string;
  utxos?: NexusTxInput[];
}

/**
 * The addresses change may go to: the change and sender addresses the wallet put
 * in the request (its own base address). Not the addresses of `utxos`: that list
 * comes from gero-sync, and an address slipped into it would turn an output to
 * someone else into "change".
 */
function ownAddressesOf(request: BuildContextFields): string[] {
  return [
    request.changeAddress,
    ...(request.senderAddress ? [request.senderAddress] : []),
  ].filter((a): a is string => !!a);
}

function allowedInputsOf(request: BuildContextFields): string[] | undefined {
  return request.utxos && request.utxos.length > 0
    ? request.utxos.map((u) => `${u.txHash}#${u.outputIndex}`)
    : undefined;
}

function intendedOutputOf(output: NexusTxOutput, selectAll: boolean): IntendedOutput {
  const assets = new Map<string, bigint>();
  for (const a of output.assets ?? []) {
    const unit = a.policyId + a.assetName;
    assets.set(unit, (assets.get(unit) ?? BigInt(0)) + BigInt(a.quantity));
  }
  // `lovelace: "0"` with selectAll asks Nexus to put everything left in this output.
  const lovelace = selectAll && output.lovelace === '0' ? 'max' : BigInt(output.lovelace);
  return { address: output.address, lovelace, assets };
}

function mismatch(violations: TxIntentMismatchError['violations']): TxIntentMismatchError {
  return new TxIntentMismatchError(String(i18n.t('txGuard.builtTxMismatch')), violations);
}

/**
 * Throws {@link TxIntentMismatchError} unless `response.tx_cbor` is exactly what
 * `intent()` describes. An empty CBOR is left to the caller, which reports it.
 */
function verifyBuilt(response: BuildTxResponse, intent: () => TxIntent, transfer?: BuildTxRequest): BuildTxResponse {
  if (!response?.tx_cbor) return response;
  let violations;
  try {
    const transaction = Serialization.Transaction.fromCbor(HexBlob(response.tx_cbor));
    if (transfer && (!transfer.metadata || 674 in transfer.metadata) && !matchesTransferMessage(transaction, transfer.metadata)) {
      throw new Error('Unexpected transfer metadata');
    }
    const tx = transaction.toCore();
    violations = verifyTxIntent(tx, intent());
  } catch (e) {
    debugLog('Nexus build: could not verify the built transaction', e);
    throw mismatch([]);
  }
  if (violations.length > 0) {
    debugLog('Nexus build: refused a transaction that differs from the request', violations);
    throw mismatch(violations);
  }
  return response;
}

// ── Public API ──

export interface MaxAdaRequest {
  /** All outputs — the one with lovelace="0" is the one Nexus will maximize */
  outputs: NexusTxOutput[];
  changeAddress: string;
  utxos?: NexusTxInput[];
  senderAddress?: string;
  network?: 'MAINNET' | 'PREPROD';
  /** Same reward-withdrawals semantics as buildTransferTx — bumps the max. */
  withdrawals?: NexusTxWithdrawal[];
}

export interface MaxAdaResponse {
  max_lovelace: string;
  estimated_fee: string;
  change_min_utxo: string;
  total_balance: string;
}

/**
 * Post one of the Gero market builds and read the answer. The slug goes in the query and the
 * body, as for the legacy cancel; a 422's `errorCode` stays on the thrown error for
 * nexusErrorCode(). A response that does not read back whole throws an NftMarketResponseError.
 */
async function postNftMarketBuild(
  action: 'list' | 'cancel' | 'reprice' | 'buy' | 'migrate',
  request: object,
  network: string,
): Promise<NftMarketBuildResponse> {
  const nexusNetwork = writableNetwork(network);
  if (!nexusNetwork) throw new Error(`NFT market transactions are not supported on ${network}`);
  const route = `/api/tx/build/nft-market/${action}`;
  // The body's network wins over the query's in Nexus; send the slug in both, as above.
  const { data } = await nexusTxClient.post<unknown>(`${route}?network=${nexusNetwork}`, {
    ...request,
    network: nexusNetwork,
  });
  return parseNftMarketBuildResponse(data, route);
}

export const nexusTxApi = {
  /**
   * Build an unsigned transfer transaction (ADA + optional native tokens) via nexus.
   * Returns the tx CBOR ready for client-side signing and submission. `options` lets
   * a sweep wait out the proxy's rate limit (see postWithRateLimitRetry).
   */
  async buildTransferTx(
    request: BuildTxRequest,
    network?: string,
    options?: NexusCallOptions,
  ): Promise<BuildTxResponse> {
    const nexusNetwork = writableNetwork(network);
    const url = nexusNetwork ? `/api/tx/build?network=${nexusNetwork}` : '/api/tx/build';
    // The body's `network` must be Nexus's enum keyName ('cardano-mainnet'), NOT the
    // wallet's 'MAINNET'/'PREPROD' — the Network @JsonCreator rejects the latter and
    // Spring returns "Malformed request body". Override with the resolved slug.
    const { data } = await postWithRateLimitRetry(
      () => nexusTxClient.post<BuildTxResponse>(url, { ...request, network: nexusNetwork }, { signal: options?.signal }),
      options,
    );
    return verifyBuilt(data, () => ({
      outputs: request.outputs.map((o) => intendedOutputOf(o, !!request.selectAll)),
      ownAddresses: ownAddressesOf(request),
      allowedInputs: allowedInputsOf(request),
      withdrawals: (request.withdrawals ?? []).map((w) => ({ rewardAccount: w.stakeAddress, lovelace: BigInt(w.amount) })),
    }), request);
  },

  /**
   * Calculate the maximum sendable ADA given a set of UTxOs.
   * Nexus selects ALL UTxOs, computes fee + change min UTxO for native tokens,
   * and returns the precise maximum.
   */
  async calculateMaxAda(
    request: MaxAdaRequest,
    network?: string,
    options?: NexusCallOptions,
  ): Promise<MaxAdaResponse> {
    const nexusNetwork = writableNetwork(network);
    const url = nexusNetwork ? `/api/tx/max-ada?network=${nexusNetwork}` : '/api/tx/max-ada';
    // Body `network` must be the slug ('cardano-mainnet'), not 'MAINNET' — see buildTransferTx.
    const { data } = await postWithRateLimitRetry(
      () => nexusTxClient.post<MaxAdaResponse>(url, { ...request, network: nexusNetwork }, { signal: options?.signal }),
      options,
    );
    return data;
  },

  /**
   * Build an unsigned plain reward-withdrawal transaction via nexus
   * (`/api/tx/build/withdrawal`). Returns CBOR ready for client-side signing.
   * For withdrawals that also carry a CIP-149 donation output, use the client
   * builder instead — this endpoint does not accept extra outputs.
   */
  async buildWithdrawalTx(
    request: BuildWithdrawalTxRequest,
    network?: string
  ): Promise<BuildTxResponse> {
    const nexusNetwork = writableNetwork(network);
    const url = nexusNetwork ? `/api/tx/build/withdrawal?network=${nexusNetwork}` : '/api/tx/build/withdrawal';
    const { data } = await nexusTxClient.post<BuildTxResponse>(url, request);
    return verifyBuilt(data, () => ({
      outputs: [],
      ownAddresses: ownAddressesOf(request),
      allowedInputs: allowedInputsOf(request),
      withdrawals: [{ rewardAccount: request.stakeAddress, lovelace: BigInt(request.amount) }],
    }));
  },

  /**
   * Build an unsigned stake-key registration/deregistration transaction via nexus
   * (`/api/tx/build/stake-registration`). Returns CBOR ready for client-side signing.
   * Does not support reward withdrawals — a deregistration that also claims rewards
   * must use the client builder for now.
   */
  async buildStakeRegistrationTx(
    request: BuildStakeRegistrationTxRequest,
    network?: string
  ): Promise<BuildTxResponse> {
    const nexusNetwork = writableNetwork(network);
    const url = nexusNetwork
      ? `/api/tx/build/stake-registration?network=${nexusNetwork}`
      : '/api/tx/build/stake-registration';
    const { data } = await nexusTxClient.post<BuildTxResponse>(url, request);
    return verifyBuilt(data, () => ({
      outputs: [],
      ownAddresses: ownAddressesOf(request),
      allowedInputs: allowedInputsOf(request),
      certificates: stakeCertificatesMatch({
        stakeCredential: stakeCredentialOf(request.stakeAddress),
        ...(request.deregister ? { deregistration: true } : { registration: 'required' as const }),
      }),
    }));
  },

  /**
   * Build an unsigned stake-pool delegation transaction via nexus
   * (`/api/tx/build/delegation`). Pool-only (StakeDelegation) — use
   * buildVoteDelegationTx when a vote (DRep) certificate must accompany it
   * (e.g. first-time delegation that also abstains). Returns CBOR for signing.
   */
  async buildDelegationTx(
    request: BuildDelegationTxRequest,
    network?: string
  ): Promise<BuildTxResponse> {
    const nexusNetwork = writableNetwork(network);
    const url = nexusNetwork
      ? `/api/tx/build/delegation?network=${nexusNetwork}`
      : '/api/tx/build/delegation';
    const { data } = await nexusTxClient.post<BuildTxResponse>(url, request);
    return verifyBuilt(data, () => ({
      outputs: [],
      ownAddresses: ownAddressesOf(request),
      allowedInputs: allowedInputsOf(request),
      certificates: stakeCertificatesMatch({
        stakeCredential: stakeCredentialOf(request.stakeAddress),
        poolId: request.poolId,
        registration: request.includeStakeRegistration ? 'allowed' : undefined,
      }),
    }));
  },

  /**
   * Build an unsigned vote-delegation transaction via nexus
   * (`/api/tx/build/vote-delegation`). Server drives the exact Conway cert
   * (VoteDelegCert / StakeVoteDelegCert / StakeVoteRegDelegCert / VoteRegDelegCert)
   * from `poolId` + `includeStakeRegistration`; the deposit is folded server-side.
   * Emits COMBINED certs by default — Trezor cannot sign those, so keep Trezor on
   * the client builder; Ledger asks for `certificateEncoding: 'separate'`. Returns
   * CBOR for client signing.
   */
  async buildVoteDelegationTx(
    request: BuildVoteDelegationTxRequest,
    network?: string
  ): Promise<BuildTxResponse> {
    const nexusNetwork = writableNetwork(network);
    const url = nexusNetwork
      ? `/api/tx/build/vote-delegation?network=${nexusNetwork}`
      : '/api/tx/build/vote-delegation';
    const { data } = await nexusTxClient.post<BuildTxResponse>(url, request);
    return verifyBuilt(data, () => ({
      outputs: [],
      ownAddresses: ownAddressesOf(request),
      allowedInputs: allowedInputsOf(request),
      certificates: stakeCertificatesMatch({
        stakeCredential: stakeCredentialOf(request.stakeAddress),
        drep: parseDRepTarget(request.drepId),
        poolId: request.poolId,
        registration: request.includeStakeRegistration ? 'allowed' : undefined,
        separate: request.certificateEncoding === 'separate',
      }),
    }));
  },

  /**
   * Build an unsigned DRep registration or retirement transaction via nexus
   * (`/api/tx/build/drep-registration`). Server emits `RegDRepCert` (deposit
   * locked) or, with `deregister: true`, `UnregDRepCert` (deposit refunded);
   * the deposit amount comes from the server's protocol params either way.
   * Returns CBOR for client signing.
   */
  async buildDRepRegistrationTx(
    request: BuildDRepRegistrationTxRequest,
    network?: string
  ): Promise<BuildTxResponse> {
    const nexusNetwork = writableNetwork(network);
    const url = nexusNetwork
      ? `/api/tx/build/drep-registration?network=${nexusNetwork}`
      : '/api/tx/build/drep-registration';
    const { data } = await nexusTxClient.post<BuildTxResponse>(url, request);
    return verifyBuilt(data, () => ({
      outputs: [],
      ownAddresses: ownAddressesOf(request),
      allowedInputs: allowedInputsOf(request),
      certificates: drepRegistrationMatches({
        credential: {
          type: request.scriptCredential ? Cardano.CredentialType.ScriptHash : Cardano.CredentialType.KeyHash,
          hash: request.drepCredentialHash.toLowerCase() as Cardano.Credential['hash'],
        },
        deregister: !!request.deregister,
        anchor: request.anchorUrl && request.anchorDataHash
          ? { url: request.anchorUrl, dataHash: request.anchorDataHash }
          : null,
      }),
    }));
  },

  /**
   * Build an unsigned DRep profile update via nexus (`/api/tx/build/drep-update`):
   * one `update_drep_cert` carrying the new anchor. Refused before the request when
   * either half of the anchor is missing, and refused after it unless the built
   * transaction holds exactly that certificate (never a registration, which would
   * take a deposit). Returns CBOR for client signing.
   */
  async buildDRepUpdateTx(
    request: BuildDRepUpdateTxRequest,
    network?: string
  ): Promise<BuildTxResponse> {
    if (!request.anchorUrl?.trim() || !request.anchorDataHash?.trim()) {
      throw new Error('A DRep update needs both the anchor URL and the anchor hash');
    }
    const nexusNetwork = toNexusNetwork(network);
    const url = nexusNetwork
      ? `/api/tx/build/drep-update?network=${nexusNetwork}`
      : '/api/tx/build/drep-update';
    const { data } = await nexusTxClient.post<BuildTxResponse>(url, request);
    return verifyBuilt(data, () => ({
      outputs: [],
      ownAddresses: ownAddressesOf(request),
      allowedInputs: allowedInputsOf(request),
      certificates: drepUpdateMatches({
        credential: {
          type: request.scriptCredential ? Cardano.CredentialType.ScriptHash : Cardano.CredentialType.KeyHash,
          hash: request.drepCredentialHash.toLowerCase() as Cardano.Credential['hash'],
        },
        anchor: { url: request.anchorUrl, dataHash: request.anchorDataHash },
      }),
    }));
  },

  /**
   * Build an unsigned CIP-113 programmable-token transfer via nexus
   * (`/api/tx/build/cip113-transfer`). Preprod and preview only; anything Nexus cannot
   * build safely is a 422 whose `errorCode` nexusErrorCode() reads. The caller must verify
   * the returned transaction before signing it.
   */
  async buildCip113Transfer(
    request: Cip113TransferBuildRequest,
    network: string,
  ): Promise<Cip113TransferBuildResponse> {
    const nexusNetwork = writableNetwork(network);
    if (!nexusNetwork) throw new Error(`CIP-113 transfers are not supported on ${network}`);
    // The body's network wins over the query's in Nexus; send the slug in both, as above.
    const { data } = await nexusTxClient.post<Cip113TransferBuildResponse>(
      `/api/tx/build/cip113-transfer?network=${nexusNetwork}`,
      { ...request, network: nexusNetwork },
    );
    return data;
  },

  /**
   * Build an unsigned cancel of listings and offers stuck at the legacy marketplace
   * contracts via nexus (`/api/tx/build/legacy-listing-cancel`). Nexus builds for mainnet
   * only (422 `NETWORK_UNSUPPORTED` elsewhere); callers gate on that before asking. Anything
   * Nexus cannot build safely is a 422 whose `errorCode` nexusErrorCode() reads (e.g.
   * `LISTING_NOT_FOUND` for a listing spent since the index last ran). The caller must
   * verify the returned transaction before signing it.
   */
  async buildLegacyCancel(
    request: LegacyCancelBuildRequest,
    network: string,
  ): Promise<LegacyCancelBuildResponse> {
    const nexusNetwork = writableNetwork(network);
    if (!nexusNetwork) throw new Error(`Legacy listing cancels are not supported on ${network}`);
    // The body's network wins over the query's in Nexus; send the slug in both, as above.
    const { data } = await nexusTxClient.post<LegacyCancelBuildResponse>(
      `/api/tx/build/legacy-listing-cancel?network=${nexusNetwork}`,
      { ...request, network: nexusNetwork },
    );
    return data;
  },

  /**
   * Build an unsigned Gero market listing via nexus (`/api/tx/build/nft-market/list`): the
   * NFT and a deposit to the listing contract at the seller's stake credential, with the
   * inline datum. Anything Nexus cannot build safely is a 422 whose `errorCode`
   * nexusErrorCode() reads. The caller must verify the returned transaction before signing it.
   */
  buildNftMarketList(request: NftMarketListBuildRequest, network: string): Promise<NftMarketBuildResponse> {
    return postNftMarketBuild('list', request, network);
  },

  /**
   * Build an unsigned cancel of a Gero listing (`/api/tx/build/nft-market/cancel`). A listing
   * already spent is a 422 `LISTING_NOT_FOUND`. The caller must verify the transaction.
   */
  buildNftMarketCancel(request: NftMarketCancelBuildRequest, network: string): Promise<NftMarketBuildResponse> {
    return postNftMarketBuild('cancel', request, network);
  },

  /**
   * Build an unsigned reprice of a Gero listing (`/api/tx/build/nft-market/reprice`): spends
   * the listing and relists it at the new price. A listing changed since (a quicker reprice)
   * is a 422 `LISTING_NOT_FOUND`. The caller must verify the transaction.
   */
  buildNftMarketReprice(request: NftMarketRepriceBuildRequest, network: string): Promise<NftMarketBuildResponse> {
    return postNftMarketBuild('reprice', request, network);
  },

  /**
   * Build an unsigned buy of a public Gero listing (`/api/tx/build/nft-market/buy`). A private
   * listing is a 422 `PRIVATE_LISTING`. The caller must verify the transaction.
   */
  buildNftMarketBuy(request: NftMarketBuyBuildRequest, network: string): Promise<NftMarketBuildResponse> {
    return postNftMarketBuild('buy', request, network);
  },

  /**
   * Build an unsigned migration of a legacy listing to the Gero contract
   * (`/api/tx/build/nft-market/migrate`). Nexus builds it for mainnet only (the legacy
   * contracts exist nowhere else). The caller must verify the transaction.
   */
  buildNftMarketMigrate(request: NftMarketMigrateBuildRequest, network: string): Promise<NftMarketBuildResponse> {
    return postNftMarketBuild('migrate', request, network);
  },
};
