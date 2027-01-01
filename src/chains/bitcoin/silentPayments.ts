/**
 * BIP-352 Silent Payments: the sp / tsp address, the wallet's scan and spend keys, the outputs a
 * sender derives, and the checks a receiver makes on what gero-sync reports. Pure (no storage,
 * no messaging).
 *
 * Keys: scan `m/352'/coin'/account'/1'/0`, spend `m/352'/coin'/account'/0'/0` (coin 0 mainnet,
 * 1 testnet). Address: bech32m, hrp `sp` / `tsp`, version 0, `B_scan || B_spend` (116 characters,
 * past bech32's usual 90-character limit). Labels: only the change label m = 0 is scanned.
 */

import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { bech32m } from 'bech32';
import { HDKey } from '@scure/bip32';

const Point = secp256k1.ProjectivePoint;
const N = secp256k1.CURVE.n;

/** BIP-352 per-group recipient limit (outputs one scan key may receive in one transaction). */
export const K_MAX = 2323;

/** The change label (BIP-352 reserves m = 0 for change). */
export const CHANGE_LABEL = 0;

/** bech32m length limit for an sp address (a v0 address is 116 characters). */
const SP_ADDRESS_LIMIT = 1023;

export interface SilentPaymentRecipient {
  /** 33-byte compressed scan public key */
  scan: Uint8Array;
  /** 33-byte compressed spend public key (B_m: a labelled address carries its labelled key) */
  spend: Uint8Array;
}

/** An input the sender spends: its private key and whether it spends a Taproot output (x-only key). */
export interface SilentPaymentInputKey {
  privateKey: Uint8Array;
  taproot: boolean;
}

export interface Outpoint {
  /** Display-order txid (as in an explorer) */
  txid: string;
  vout: number;
}

function hrpOf(network: string): 'sp' | 'tsp' {
  return network.toLowerCase() === 'mainnet' ? 'sp' : 'tsp';
}

function coinOf(network: string): 0 | 1 {
  return network.toLowerCase() === 'mainnet' ? 0 : 1;
}

/** Whether `text` looks like a silent payment address of any network (prefix only). */
export function looksLikeSilentPaymentAddress(text: string): boolean {
  return /^t?sp1/i.test(text.trim());
}

/**
 * The recipient keys of `address` on `network`, or null when it is not a valid silent payment
 * address there: wrong hrp, not bech32m, version 31, a v0 payload that is not exactly 66 bytes, or
 * a key that is not a point. Versions 1 to 30 are read as v0 (their first 66 bytes), per BIP-352.
 */
export function decodeSilentPaymentAddress(address: string, network: string): SilentPaymentRecipient | null {
  let decoded: { prefix: string; words: number[] };
  try {
    decoded = bech32m.decode(address.trim(), SP_ADDRESS_LIMIT);
  } catch {
    return null;
  }
  if (decoded.prefix !== hrpOf(network) || decoded.words.length < 1) return null;
  const version = decoded.words[0];
  if (version === 31) return null;
  let payload: Uint8Array;
  try {
    payload = Uint8Array.from(bech32m.fromWords(decoded.words.slice(1)));
  } catch {
    return null;
  }
  if (version === 0 ? payload.length !== 66 : payload.length < 66) return null;
  const scan = payload.slice(0, 33);
  const spend = payload.slice(33, 66);
  if (!isPoint(scan) || !isPoint(spend)) return null;
  return { scan, spend };
}

export function isValidSilentPaymentAddress(address: string, network: string): boolean {
  return decodeSilentPaymentAddress(address, network) !== null;
}

/** The v0 address of `scan` and `spend` (compressed public keys) on `network`. */
export function encodeSilentPaymentAddress(scan: Uint8Array, spend: Uint8Array, network: string): string {
  const payload = new Uint8Array(66);
  payload.set(scan, 0);
  payload.set(spend, 33);
  return bech32m.encode(hrpOf(network), [0, ...bech32m.toWords(payload)], SP_ADDRESS_LIMIT);
}

function isPoint(bytes: Uint8Array): boolean {
  if (bytes.length !== 33 || (bytes[0] !== 2 && bytes[0] !== 3)) return false;
  try {
    Point.fromHex(bytes).assertValidity();
    return true;
  } catch {
    return false;
  }
}

function toBigInt(bytes: Uint8Array): bigint {
  let v = 0n;
  for (const b of bytes) v = (v << 8n) | BigInt(b);
  return v;
}

function toBytes32(v: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let x = v;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
}

/** A 32-byte scalar in [1, n), or null. */
function scalar(bytes: Uint8Array): bigint | null {
  const k = toBigInt(bytes);
  return k === 0n || k >= N ? null : k;
}

function ser32(i: number): Uint8Array {
  return new Uint8Array([(i >>> 24) & 0xff, (i >>> 16) & 0xff, (i >>> 8) & 0xff, i & 0xff]);
}

function taggedHash(tag: string, ...parts: Uint8Array[]): Uint8Array {
  return schnorr.utils.taggedHash(tag, ...parts);
}

function hexToBytes(hex: string): Uint8Array {
  if (!/^(?:[0-9a-fA-F]{2})*$/.test(hex)) throw new Error('Invalid hex');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** `txid` (display order, reversed to wire order) followed by the little-endian index. */
export function serializeOutpoint({ txid, vout }: Outpoint): Uint8Array {
  if (!/^[0-9a-fA-F]{64}$/.test(txid) || !Number.isInteger(vout) || vout < 0 || vout > 0xffffffff) {
    throw new Error('Invalid outpoint');
  }
  const out = new Uint8Array(36);
  out.set(hexToBytes(txid).reverse(), 0);
  out[32] = vout & 0xff;
  out[33] = (vout >>> 8) & 0xff;
  out[34] = (vout >>> 16) & 0xff;
  out[35] = (vout >>> 24) & 0xff;
  return out;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

/** The silent payments scan and spend private keys of the account `account` under `root`. */
export function deriveSilentPaymentKeys(root: HDKey, network: string, account: number): { scan: Uint8Array; spend: Uint8Array } {
  if (!Number.isInteger(account) || account < 0 || account >= 0x80000000) throw new Error('Invalid account index');
  const coin = coinOf(network);
  const scan = root.derive(`m/352'/${coin}'/${account}'/1'/0`).privateKey;
  const spend = root.derive(`m/352'/${coin}'/${account}'/0'/0`).privateKey;
  if (!scan || !spend) throw new Error('Silent payment key derivation failed');
  return { scan: Uint8Array.from(scan), spend: Uint8Array.from(spend) };
}

/** The compressed public key of a private key. */
export function publicKeyOf(privateKey: Uint8Array): Uint8Array {
  return secp256k1.getPublicKey(privateKey, true);
}

/** The label scalar `hash_BIP0352/Label(b_scan || m)`. */
export function labelTweak(scanPrivateKey: Uint8Array, m: number): Uint8Array {
  const t = scalar(taggedHash('BIP0352/Label', scanPrivateKey, ser32(m)));
  if (t === null) throw new Error('Label scalar out of range');
  return toBytes32(t);
}

/** The wallet's own receive address (unlabelled) from its private keys. */
export function silentPaymentAddressOf(keys: { scan: Uint8Array; spend: Uint8Array }, network: string): string {
  return encodeSilentPaymentAddress(publicKeyOf(keys.scan), publicKeyOf(keys.spend), network);
}

/**
 * The x-only output keys a sender pays, one per recipient in `recipients` order (recipients that
 * share a scan key are numbered k = 0, 1, ... in that order). `inputs` are the private keys of the
 * inputs that count (eligible types); `outpoints` are EVERY input of the transaction. Throws when
 * no input counts, the keys sum to zero, or one scan key receives more than K_MAX outputs.
 */
export function silentPaymentOutputs(
  inputs: readonly SilentPaymentInputKey[],
  outpoints: readonly Outpoint[],
  recipients: readonly SilentPaymentRecipient[],
): Uint8Array[] {
  if (inputs.length === 0) throw new Error('No input can pay a silent payment');
  if (outpoints.length === 0) throw new Error('No outpoints');
  let aSum = 0n;
  for (const input of inputs) {
    let a = scalar(input.privateKey);
    if (a === null) throw new Error('Invalid input key');
    if (input.taproot && !Point.BASE.multiply(a).hasEvenY()) a = N - a;
    aSum = (aSum + a) % N;
  }
  if (aSum === 0n) throw new Error('Input keys sum to zero');
  const lowest = outpoints.map(serializeOutpoint).sort(compareBytes)[0];
  const A = Point.BASE.multiply(aSum).toRawBytes(true);
  const inputHash = scalar(taggedHash('BIP0352/Inputs', lowest, A));
  if (inputHash === null) throw new Error('Input hash out of range');
  const secretScalar = (inputHash * aSum) % N;

  const counters = new Map<string, number>();
  const shared = new Map<string, Uint8Array>();
  const groupSizes = new Map<string, number>();
  for (const r of recipients) {
    const key = Array.from(r.scan).join(',');
    groupSizes.set(key, (groupSizes.get(key) ?? 0) + 1);
  }
  if ([...groupSizes.values()].some((n) => n > K_MAX)) throw new Error('Too many outputs for one recipient');

  return recipients.map((r) => {
    const key = Array.from(r.scan).join(',');
    let secret = shared.get(key);
    if (!secret) {
      secret = Point.fromHex(r.scan).multiply(secretScalar).toRawBytes(true);
      shared.set(key, secret);
    }
    const k = counters.get(key) ?? 0;
    counters.set(key, k + 1);
    const tk = scalar(taggedHash('BIP0352/SharedSecret', secret, ser32(k)));
    if (tk === null) throw new Error('Shared secret out of range');
    const output = Point.fromHex(r.spend).add(Point.BASE.multiply(tk));
    return output.toRawBytes(true).slice(1);
  });
}

/**
 * Whether `spendPublicKey + tweak·G` has `outputKey` as its x coordinate: a payment gero-sync
 * reports is kept only when it is.
 */
export function verifyFoundOutput(spendPublicKey: Uint8Array, tweak: Uint8Array, outputKey: Uint8Array): boolean {
  const t = scalar(tweak);
  if (t === null || outputKey.length !== 32 || !isPoint(spendPublicKey)) return false;
  try {
    const p = Point.fromHex(spendPublicKey).add(Point.BASE.multiply(t));
    const x = p.toRawBytes(true).slice(1);
    return compareBytes(x, outputKey) === 0;
  } catch {
    return false;
  }
}

/**
 * The private key of a found output, `b_spend + tweak` (not yet negated for an odd y: the
 * Taproot signer does that). Throws when the sum is zero.
 */
export function silentPaymentSpendKey(spendPrivateKey: Uint8Array, tweak: Uint8Array): Uint8Array {
  const b = scalar(spendPrivateKey);
  const t = scalar(tweak);
  if (b === null || t === null) throw new Error('Invalid key or tweak');
  const d = (b + t) % N;
  if (d === 0n) throw new Error('Invalid output key');
  return toBytes32(d);
}

/** Hex of bytes (lower case). */
export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export { hexToBytes };
