import { Cardano, Serialization } from '@cardano-sdk/core';
import { minAdaRequired } from '@cardano-sdk/tx-construction';
import { HexBlob } from '@cardano-sdk/util';
import { hexToBytes } from '@noble/hashes/utils.js';
import { backupPathSlotAt } from '@/shared/gerovault/recoveryPackage';

// First buyer profile: one direct ADA payment on Preprod. No scripts, native tokens,
// arbitrary merchant transactions, partial signatures or submission through Gero.
// The price has no cap of its own: the most one purchase may cost is the owner's own setting
// (`purchaseLimit`, kept by the worker), and none when they set none.
const NETWORK = 'cardano:preprod';
// Not a spending limit: no payment built here (one input, two outputs) costs more to send.
const MAX_FEE = 500_000n;
/** A price or a limit in lovelace: a whole number above zero, at most 17 digits (the supply has 17). */
const LOVELACE = /^[1-9]\d{0,16}$/;

/**
 * The owner's purchase limit as a page sends it and the worker keeps it: a lovelace figure, or
 * null for none. Anything else is refused, never read as "no limit".
 */
export function purchaseLimit(value: unknown): bigint | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !LOVELACE.test(value)) throw Error('LIMIT');
  return BigInt(value);
}

export interface Offer {
  url: string;
  payTo: string;
  amount: string;
  expiresAt: number;
}

export interface Challenge extends Offer {
  resource: Record<string, unknown>;
  accepted: Record<string, unknown>;
}

export interface PaymentDraft {
  txCbor: string;
  txId: string;
  fee: string;
  nonce: string;
}

export interface Receipt {
  txId: string;
  merchant: string;
  amount: string;
  fee: string;
  at: number;
  state: 'pending' | 'settled' | 'confirmed';
  reviewed?: boolean;
}

export interface Checkout {
  /** The most one purchase may cost (lovelace, before the fee), as the owner set it. Null: no limit. */
  limit: string | null;
  offer: Offer | null;
  draft: (PaymentDraft & { reviewId: string }) | null;
  receipt: Receipt | null;
  content?: string;
}

// Only the person operating the wallet can supply a resource. Do not follow a redirect
// (particularly on the paid retry), forward credentials or accept URL bearer tokens.
export function resourceUrl(input: unknown): string {
  if (typeof input !== 'string' || input.length > 1024) throw Error('URL');
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || input.includes('?') || input.includes('#')
    || !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(url.hostname)
    || /\.(?:internal|localhost|local|home|lan)$/.test(url.hostname)) throw Error('URL');
  return url.href;
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function header(raw: string | null): Record<string, unknown> {
  if (!raw || raw.length > 8192) throw Error('HEADER');
  const decoded: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(raw), c => c.charCodeAt(0))));
  if (!object(decoded)) throw Error('HEADER');
  return decoded;
}

function keyAddress(address: string): boolean {
  const parsed = Cardano.Address.fromBech32(address);
  return parsed.getNetworkId() === Cardano.NetworkId.Testnet && parsed.toBech32() === address
    && [Cardano.AddressType.BasePaymentKeyStakeKey, Cardano.AddressType.BasePaymentKeyStakeScript, Cardano.AddressType.EnterpriseKey].includes(parsed.getType());
}

export function parseChallenge(raw: string | null, url: string, now: number): Challenge {
  const { x402Version, resource, accepts } = header(raw);
  if (x402Version !== 2 || !object(resource) || resource['url'] !== url || !Array.isArray(accepts)) throw Error('RESOURCE');
  const choices = accepts.filter(r => object(r) && r['scheme'] === 'exact' && r['network'] === NETWORK && r['asset'] === 'lovelace');
  if (choices.length !== 1) throw Error('REQUIREMENTS');
  const accepted: Record<string, unknown> = choices[0];
  const { amount, payTo, extra, maxTimeoutSeconds } = accepted;
  if (typeof payTo !== 'string' || !keyAddress(payTo) || typeof amount !== 'string' || !LOVELACE.test(amount)
    || !Number.isSafeInteger(maxTimeoutSeconds) || Number(maxTimeoutSeconds) < 30
    || (extra != null && (!object(extra) || (extra['assetTransferMethod'] !== undefined && extra['assetTransferMethod'] !== 'default')
      // The Cardano facilitator explicitly advertises self-funded fees. The
      // wallet builds and charges its own fee, so accept only absent or false.
      || (extra['areFeesSponsored'] !== undefined && extra['areFeesSponsored'] !== false)
      || Object.keys(extra).some(k => !['assetTransferMethod', 'confirmationPolicy', 'areFeesSponsored'].includes(k))))) throw Error('UNSUPPORTED');
  const policy = object(extra) ? extra['confirmationPolicy'] : undefined;
  if (policy !== undefined) {
    const confirmations = object(policy) ? policy['l1Confirmations'] : undefined;
    if (typeof confirmations !== 'number' || !Number.isInteger(confirmations) || confirmations < -1 || confirmations > 20) {
      throw Error('UNSUPPORTED');
    }
  }
  return { accepted, resource, url, payTo, amount, expiresAt: now + Math.min(180, Number(maxTimeoutSeconds)) * 1000 };
}

const requestOptions: RequestInit = { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store' };

export async function inspectResource(input: unknown): Promise<Challenge> {
  const url = resourceUrl(input);
  const response = await fetch(url, { ...requestOptions, signal: AbortSignal.timeout(10000) });
  void response.body?.cancel().catch(() => undefined);
  if (response.status !== 402) throw Error('NO_OFFER');
  return parseChallenge(response.headers.get('PAYMENT-REQUIRED'), url, Date.now());
}

type Params = Pick<Cardano.ProtocolParameters, 'coinsPerUtxoByte' | 'minFeeCoefficient' | 'minFeeConstant'>;

// Pick a single owned key input with only ADA and send its change back to the same key.
// No server-supplied CBOR or input selection. Always show the exact fee and leave valid change.
// `limit` is the owner's own: a price above it builds nothing. Null means they set none.
export function preparePayment(
  offer: Offer, utxos: Cardano.Utxo[], owned: Set<string>, params: Params, now: number, limit: bigint | null = null,
): PaymentDraft | null {
  const until = backupPathSlotAt('preprod', offer.expiresAt - 5000);
  if (!until || offer.expiresAt <= now + 10000 || !params || !keyAddress(offer.payTo) || owned.has(offer.payTo)) return null;
  const coins = BigInt(offer.amount);
  const recipient = { address: Cardano.PaymentAddress(offer.payTo), value: { coins } };
  const perByte = BigInt(params.coinsPerUtxoByte);
  if ((limit !== null && coins > limit) || perByte <= 0n || coins < minAdaRequired(recipient, perByte)) return null;
  for (const [input, source] of utxos) {
    if (!owned.has(source.address) || source.value.assets?.size || source.datum || source.datumHash || source.scriptReference
      || !keyAddress(source.address) || source.value.coins <= coins) continue;
    const body = (fee: bigint): Cardano.TxBody => ({
      inputs: [{ txId: input.txId, index: input.index }],
      outputs: [recipient, { address: source.address, value: { coins: source.value.coins - coins - fee } }],
      fee, validityInterval: { invalidHereafter: Cardano.Slot(until) },
    });
    const tx = (fee: bigint) => Serialization.Transaction.fromCore({
      id: Cardano.TransactionId('0'.repeat(64)), body: body(fee), witness: { signatures: new Map() },
    });
    // Upper bound for a single vkey witness including the CBOR set header.
    if (source.value.coins <= coins + MAX_FEE) continue;
    const size = tx(MAX_FEE).toCbor().length / 2 + 112;
    const fee = BigInt(params.minFeeConstant) + BigInt(params.minFeeCoefficient) * BigInt(size);
    if (fee <= 0n || fee > MAX_FEE) return null;
    const change = body(fee).outputs[1];
    if (change.value.coins < minAdaRequired(change, perByte)) continue;
    const unsigned = tx(fee);
    return { txCbor: unsigned.toCbor(), txId: unsigned.body().hash(), fee: String(fee), nonce: input.txId + '#' + input.index };
  }
  return null;
}

function base64(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes));
}

export function paymentProof(challenge: Challenge, draft: PaymentDraft, witnesses: string): string {
  const tx = Serialization.Transaction.fromCbor(HexBlob(draft.txCbor));
  const witness = Serialization.TransactionWitnessSet.fromCbor(HexBlob(witnesses)).toCore();
  if (witness.signatures.size !== 1) throw Error('WITNESS');
  tx.setWitnessSet(Serialization.TransactionWitnessSet.fromCore({ signatures: witness.signatures }));
  if (tx.body().hash() !== draft.txId) throw Error('BODY');
  const transaction = base64(hexToBytes(tx.toCbor()));
  return base64(new TextEncoder().encode(JSON.stringify({
    x402Version: 2, resource: challenge.resource, accepted: challenge.accepted, payload: { transaction, nonce: draft.nonce },
  })));
}

export async function redeem(url: string, proof: string, txId: string): Promise<string> {
  const response = await fetch(url, {
    ...requestOptions, signal: AbortSignal.timeout(60000), headers: { 'PAYMENT-SIGNATURE': proof },
  });
  const receipt = header(response.headers.get('PAYMENT-RESPONSE'));
  if (!response.ok || receipt['success'] !== true || receipt['network'] !== NETWORK || receipt['transaction'] !== txId) throw Error('PENDING');
  // Display only as text in the wallet. A result may be a pass credential. Never log,
  // persist, or include it in an MCP response.
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let content = '';
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return content + decoder.decode();
    size += value.length;
    if (size > 32768) {
      await reader.cancel();
      throw Error('TOO_LARGE');
    }
    content += decoder.decode(value, { stream: true });
  }
}
