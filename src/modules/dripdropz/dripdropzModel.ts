import { Cardano } from '@cardano-sdk/core';

/**
 * DripDropz claims, read from gero-backend's proxy (`/api/dripdropz`).
 *
 * Every answer is untrusted: rows that do not parse are dropped, and a claim is accepted only
 * when it pays a mainnet payment address no more than `MAX_CLAIM_PAYMENT_LOVELACE`, returns no
 * more than it takes, has not expired and names only tokens the user chose. The payment then
 * goes out as an ordinary Send the user reviews and signs; DripDropz never builds the
 * transaction.
 */

/** DripDropz lets one withdrawal carry at most this many tokens. */
export const MAX_CLAIM_TOKENS = 10;
/**
 * The most a claim may ask the wallet to send, in lovelace. DripDropz quotes about 3 ADA for one
 * token and 5 ADA for ten (most of it comes back with the tokens); anything above this is refused
 * rather than shown.
 */
export const MAX_CLAIM_PAYMENT_LOVELACE = 15_000_000n;
/** The site the wallet sends users to for what it does not do itself (sign-up, identity checks). */
export const DRIPDROPZ_SITE = 'https://dripdropz.io';

export interface Drop {
  /** DripDropz's own id, sent back when claiming. */
  id: string;
  /** `policyId + assetNameHex`, as the wallet names units. */
  unit: string;
  name: string;
  /** A decimal string, as DripDropz gives it (already scaled by the token's decimals). */
  quantity: string;
  /** Estimated USD value as a decimal string, or null. */
  usdValue: string | null;
  /** HTTPS logo URL, or null. */
  image: string | null;
  isNew: boolean;
}

export type ClaimStatus = 'pending' | 'processing' | 'completed' | 'timeout' | 'blocked';

export interface Claim {
  uuid: string;
  status: ClaimStatus;
  paymentAddress: Cardano.PaymentAddress;
  paymentLovelace: bigint;
  returnLovelace: bigint;
  /** Unix seconds. */
  expiresAt: number;
  tokens: Drop[];
  /** Ids of the transactions that delivered the tokens, once any did. */
  deliveryTxIds: string[];
}

export interface CheckResult {
  drops: Drop[];
  /** Rows DripDropz sent that did not parse (not shown). */
  dropped: number;
  dailyLimitUsd: string | null;
  dailyWithdrawnUsd: string | null;
  /** DripDropz wants the user to register or finish an identity check on its site first. */
  needsAccount: boolean;
  /** A claim already open for this address (DripDropz answers 202), to resume. */
  openClaim: Claim | null;
  termsUrl: string | null;
  privacyUrl: string | null;
}

const TOKEN_ID = /^[A-Za-z0-9]{1,32}$/;
const POLICY = /^[0-9a-f]{56}$/;
const ASSET_NAME = /^([0-9a-f]{2}){0,32}$/;
const DECIMAL = /^\d{1,30}(\.\d{1,18})?$/;
const ADA_AMOUNT = /^\d{1,9}(\.\d{1,6})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TX_ID = /^[0-9a-f]{64}$/;
const STATUSES: readonly ClaimStatus[] = ['pending', 'processing', 'completed', 'timeout', 'blocked'];
/** Longest token name shown; DripDropz's names are short tickers. */
const MAX_NAME = 64;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** A JSON number or string that reads as a plain non-negative decimal, as a string. */
function decimal(value: unknown, pattern = DECIMAL): string | null {
  const text = typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value.toFixed(6).replace(/\.?0+$/, '')
    : typeof value === 'string' ? value.trim() : null;
  return text !== null && pattern.test(text) ? text : null;
}

/** An ADA amount (at most 6 decimals) in lovelace, exactly; null for anything else. */
export function adaToLovelace(value: unknown): bigint | null {
  const text = decimal(value, ADA_AMOUNT);
  if (text === null) return null;
  const [whole = '0', fraction = ''] = text.split('.');
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
}

function httpsUrl(value: unknown, host?: string): string | null {
  if (typeof value !== 'string' || value.length > 512) return null;
  try {
    // OX Agent: [javascript-authorization-security] parsed and normalised by URL before the host is matched; anything unparsable is refused
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if (host && url.hostname !== host && !url.hostname.endsWith(`.${host}`)) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Plain text for display: no control or bidi characters, trimmed and cut short. */
function label(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').trim();
  return text ? text.slice(0, MAX_NAME) : null;
}

export function parseDrop(value: unknown): Drop | null {
  const row = record(value);
  if (!row) return null;
  const id = row['token_id'];
  const policy = typeof row['token_policy'] === 'string' ? row['token_policy'].toLowerCase() : '';
  const assetName = typeof row['token_asset_id'] === 'string' ? row['token_asset_id'].toLowerCase() : '';
  const quantity = decimal(row['available_quantity']);
  if (typeof id !== 'string' || !TOKEN_ID.test(id) || !POLICY.test(policy) || !ASSET_NAME.test(assetName) || quantity === null) {
    return null;
  }
  return {
    id,
    unit: policy + assetName,
    name: label(row['token_name']) ?? assetName,
    quantity,
    usdValue: decimal(row['usd_value']),
    image: httpsUrl(row['token_image']),
    isNew: row['token_is_new'] === true,
  };
}

function drops(value: unknown): { drops: Drop[]; dropped: number } {
  if (!Array.isArray(value)) return { drops: [], dropped: 0 };
  const seen = new Set<string>();
  const parsed: Drop[] = [];
  for (const row of value) {
    const drop = parseDrop(row);
    if (drop && !seen.has(drop.id)) {
      seen.add(drop.id);
      parsed.push(drop);
    }
  }
  return { drops: parsed, dropped: value.length - parsed.length };
}

/**
 * A claim DripDropz described, or null when any part of it is not what the wallet can pay safely.
 * `network` is the wallet's network id: the payment address must be on it.
 */
export function parseClaim(value: unknown, network: Cardano.NetworkId): Claim | null {
  const data = record(record(value)?.['data']);
  if (!data) return null;
  const uuid = typeof data['claim_uuid'] === 'string' ? data['claim_uuid'].toLowerCase() : '';
  const status = data['claim_status'];
  const address = data['payment_address'];
  const paymentLovelace = adaToLovelace(data['ada_payment_amount']);
  const returnLovelace = adaToLovelace(data['ada_return_amount']);
  const expiresAt = data['expires_at'];
  if (!UUID.test(uuid) || typeof status !== 'string' || !STATUSES.includes(status as ClaimStatus)) return null;
  if (!isPaymentAddress(address, network)) return null;
  if (paymentLovelace === null || returnLovelace === null) return null;
  if (paymentLovelace <= 0n || paymentLovelace > MAX_CLAIM_PAYMENT_LOVELACE || returnLovelace > paymentLovelace) return null;
  const expires = typeof expiresAt === 'number' ? expiresAt : typeof expiresAt === 'string' ? Number(expiresAt) : NaN;
  if (!Number.isSafeInteger(expires) || expires <= 0) return null;
  const tokens = drops(data['selected_tokens']).drops;
  if (tokens.length === 0 || tokens.length > MAX_CLAIM_TOKENS) return null;
  const details = Array.isArray(data['transaction_details']) ? data['transaction_details'] : [];
  const deliveryTxIds = details
    .map((d) => record(d)?.['txId'])
    .filter((id): id is string => typeof id === 'string' && TX_ID.test(id));
  return {
    uuid,
    status: status as ClaimStatus,
    paymentAddress: address,
    paymentLovelace,
    returnLovelace,
    expiresAt: expires,
    tokens,
    deliveryTxIds: [...new Set(deliveryTxIds)],
  };
}

export function isPaymentAddress(value: unknown, network: Cardano.NetworkId): value is Cardano.PaymentAddress {
  if (typeof value !== 'string' || !Cardano.Address.isValidBech32(value)) return false;
  const address = Cardano.Address.fromBech32(value);
  if (!(address.asBase() || address.asEnterprise())) return false;
  return address.getNetworkId() === network;
}

/** A `/drip/check` answer; `httpStatus` 202 means a claim is already open. */
export function parseCheck(body: unknown, httpStatus: number, network: Cardano.NetworkId): CheckResult {
  const data = record(record(body)?.['data']);
  const legal = record(data?.['legal']);
  const openClaim = httpStatus === 202 ? parseClaim(body, network) : null;
  const parsed = httpStatus === 202 ? { drops: [], dropped: 0 } : drops(data?.['available_tokens']);
  return {
    ...parsed,
    dailyLimitUsd: decimal(data?.['daily_usd_value_limit']),
    dailyWithdrawnUsd: decimal(data?.['daily_usd_withdrawn']),
    needsAccount: data?.['must_register'] === true || data?.['must_kyc'] === true,
    openClaim,
    termsUrl: httpsUrl(legal?.['terms_and_conditions'], 'dripdropz.io'),
    privacyUrl: httpsUrl(legal?.['privacy_policy'], 'dripdropz.io'),
  };
}

/**
 * Why a claim DripDropz created for `chosen` must not be paid, or null when it may: it must name
 * only tokens the user chose, and still have time left (`nowSeconds`, with a minute to spare for
 * signing and the payment to land).
 */
export function claimRefusal(claim: Claim, chosen: readonly string[], nowSeconds: number): 'TOKENS' | 'EXPIRED' | 'STATUS' | null {
  if (claim.tokens.some((token) => !chosen.includes(token.id))) return 'TOKENS';
  if (claim.status !== 'pending') return 'STATUS';
  if (claim.expiresAt <= nowSeconds + 60) return 'EXPIRED';
  return null;
}
