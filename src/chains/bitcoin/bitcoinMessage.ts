/**
 * Bitcoin message signatures: sign and verify, with no network access.
 *
 * Two formats:
 * - BIP-322 "simple" (P2WPKH and P2TR key path): the witness that spends a virtual
 *   `to_spend` output paying the address, from a virtual `to_sign` transaction. Gero signs
 *   it unprefixed (what Sparrow, Unisat and most verifiers read today); the verifier also
 *   takes the `smp` prefix of the finalized BIP.
 * - BIP-137 ("legacy", the Bitcoin Core `signmessage` format): a 65-byte recoverable ECDSA
 *   signature over the "Bitcoin Signed Message" hash. Gero signs it for P2PKH only, as
 *   BIP-322 says; the verifier also takes it for P2SH-P2WPKH and P2WPKH, which hardware
 *   wallets and Electrum still produce, because the key it recovers must pay the address.
 *
 * The verifier answers `unsupported` for what it cannot check (BIP-322 full and proof of
 * funds, P2WSH and P2SH scripts, Taproot script paths), never `invalid`: a signature it
 * cannot read is not a forgery.
 */
import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import { taprootKeyPathSigner } from './bitcoinSigner';
import { bip137MessageHash } from './bip137';

bitcoin.initEccLib(ecc);

export type BitcoinMessageFormat = 'bip322-simple' | 'bip137';

export type MessageVerdict =
  | { status: 'valid'; format: BitcoinMessageFormat }
  | { status: 'invalid'; reason: 'address' | 'malformed' | 'signature' }
  | { status: 'unsupported'; reason: 'full' | 'script' | 'format' };

/** Longest message the screen signs or checks (UTF-8 bytes). */
export const MAX_MESSAGE_BYTES = 64 * 1024;

/** Longest signature text read (base64; a BIP-322 simple witness is far shorter). */
export const MAX_SIGNATURE_CHARS = 8 * 1024;

const NETWORKS = [bitcoin.networks.bitcoin, bitcoin.networks.testnet, bitcoin.networks.regtest];
const VALID_ECDSA_HASH_TYPES = new Set([0x01, 0x02, 0x03, 0x81, 0x82, 0x83]);

// ── Encoding helpers ────────────────────────────────────────────────────────

/** Bitcoin CompactSize (varint) encoding. */
export function compactSize(n: number): Buffer {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('bad length');
  if (n < 0xfd) return Buffer.from([n]);
  if (n <= 0xffff) {
    const b = Buffer.alloc(3); b[0] = 0xfd; b.writeUInt16LE(n, 1); return b;
  }
  if (n <= 0xffffffff) {
    const b = Buffer.alloc(5); b[0] = 0xfe; b.writeUInt32LE(n, 1); return b;
  }
  throw new RangeError('length too large');
}

function readCompactSize(buf: Buffer, at: number): [number, number] {
  if (at >= buf.length) throw new RangeError('truncated');
  const first = buf[at];
  if (first < 0xfd) return [first, at + 1];
  if (first === 0xfd && at + 3 <= buf.length) {
    const n = buf.readUInt16LE(at + 1);
    if (n < 0xfd) throw new RangeError('non-canonical');
    return [n, at + 3];
  }
  if (first === 0xfe && at + 5 <= buf.length) {
    const n = buf.readUInt32LE(at + 1);
    if (n <= 0xffff) throw new RangeError('non-canonical');
    return [n, at + 5];
  }
  throw new RangeError('unsupported length');
}

/** Strict base64: canonical alphabet, padding and length (atob alone takes whitespace and loose padding). */
function decodeBase64(text: string): Buffer | null {
  if (text.length === 0 || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null;
  const bytes = Buffer.from(text, 'base64');
  return bytes.toString('base64') === text ? bytes : null;
}

/** A witness stack, consensus-encoded: count, then each item with its length. */
export function encodeWitness(items: Buffer[]): Buffer {
  const parts: Buffer[] = [compactSize(items.length)];
  for (const item of items) parts.push(compactSize(item.length), item);
  return Buffer.concat(parts);
}

function decodeWitness(bytes: Buffer): Buffer[] | null {
  try {
    let [count, at] = readCompactSize(bytes, 0);
    if (count > 1000) return null;
    const items: Buffer[] = [];
    for (let i = 0; i < count; i++) {
      let len: number;
      [len, at] = readCompactSize(bytes, at);
      if (at + len > bytes.length) return null;
      items.push(bytes.subarray(at, at + len));
      at += len;
    }
    return at === bytes.length ? items : null;
  } catch {
    return null;
  }
}

// ── Hashes and virtual transactions (BIP-322) ───────────────────────────────

/** BIP-340 tagged hash of the message under "BIP0322-signed-message". */
export function bip322MessageHash(message: string): Buffer {
  const tag = sha256(Buffer.from('BIP0322-signed-message', 'utf8'));
  return Buffer.from(sha256(Buffer.concat([tag, tag, Buffer.from(message, 'utf8')])));
}

/** The virtual `to_spend` transaction: pays 0 to `scriptPubKey`, committing to the message. */
export function bip322ToSpend(message: string, scriptPubKey: Buffer): bitcoin.Transaction {
  const tx = new bitcoin.Transaction();
  tx.version = 0;
  tx.locktime = 0;
  tx.addInput(Buffer.alloc(32, 0), 0xffffffff, 0,
    bitcoin.script.compile([bitcoin.opcodes['OP_0'], bip322MessageHash(message)]));
  tx.addOutput(scriptPubKey, 0);
  return tx;
}

/** The virtual `to_sign` transaction spending `to_spend`, with no witness. */
export function bip322ToSign(toSpend: bitcoin.Transaction): bitcoin.Transaction {
  const tx = new bitcoin.Transaction();
  tx.version = 0;
  tx.locktime = 0;
  tx.addInput(toSpend.getHash(), 0, 0);
  tx.addOutput(bitcoin.script.compile([bitcoin.opcodes['OP_RETURN']]), 0);
  return tx;
}

// ── Signing ─────────────────────────────────────────────────────────────────

export type SigningAddressType = 'legacy' | 'segwit' | 'taproot';

export interface MessageKey {
  privateKey: Uint8Array;
  /** Compressed public key (33 bytes). */
  publicKey: Uint8Array;
}

/** The output script of `key` for an address type: P2PKH, P2WPKH or BIP-86 P2TR. */
export function outputScriptFor(key: Pick<MessageKey, 'publicKey'>, addressType: SigningAddressType): Buffer {
  const pubkey = Buffer.from(key.publicKey);
  if (addressType === 'legacy') return bitcoin.payments.p2pkh({ pubkey }).output!;
  if (addressType === 'segwit') return bitcoin.payments.p2wpkh({ pubkey }).output!;
  return bitcoin.payments.p2tr({ internalPubkey: pubkey.subarray(1, 33) }).output!;
}

/** BIP-322 simple signature (unprefixed base64 witness) for a P2WPKH or P2TR key. */
export function signBip322Simple(message: string, key: MessageKey, addressType: 'segwit' | 'taproot'): string {
  const scriptPubKey = outputScriptFor(key, addressType);
  const toSpend = bip322ToSpend(message, scriptPubKey);
  const privateKey = Buffer.from(key.privateKey);
  const publicKey = Buffer.from(key.publicKey);
  const taproot = addressType === 'taproot';

  const psbt = new bitcoin.Psbt();
  psbt.setVersion(0);
  psbt.setLocktime(0);
  psbt.addInput({
    hash: toSpend.getHash(),
    index: 0,
    sequence: 0,
    witnessUtxo: { script: scriptPubKey, value: 0 },
    ...(taproot && { tapInternalKey: publicKey.subarray(1, 33) }),
  });
  psbt.addOutput({ script: bitcoin.script.compile([bitcoin.opcodes['OP_RETURN']]), value: 0 });
  psbt.signInput(0, taproot ? taprootKeyPathSigner({ privateKey, publicKey }) : {
    publicKey,
    sign: (hash: Buffer) => Buffer.from(ecc.sign(hash, privateKey)),
  });
  psbt.finalizeAllInputs();
  return encodeWitness(psbt.extractTransaction().ins[0].witness).toString('base64');
}

/** BIP-137 signature for a compressed P2PKH key (header 31 + recovery id). */
export function signBip137(message: string, key: MessageKey): string {
  const { signature, recoveryId } = ecc.signRecoverable(bip137MessageHash(message), key.privateKey);
  return Buffer.concat([Buffer.from([31 + recoveryId]), Buffer.from(signature)]).toString('base64');
}

/** The format Gero signs for an address type. */
export function signingFormatFor(addressType: SigningAddressType): BitcoinMessageFormat {
  return addressType === 'legacy' ? 'bip137' : 'bip322-simple';
}

/** Sign `message` with `key` in the format its address type takes. */
export function signBitcoinMessage(message: string, key: MessageKey, addressType: SigningAddressType): string {
  return addressType === 'legacy'
    ? signBip137(message, key)
    : signBip322Simple(message, key, addressType);
}

// ── Verifying ───────────────────────────────────────────────────────────────

/** The output script of an address on any Bitcoin network, or null when it is no address. */
export function addressOutputScript(address: string): Buffer | null {
  for (const network of NETWORKS) {
    try {
      return bitcoin.address.toOutputScript(address, network);
    } catch { /* try the next network */ }
  }
  return null;
}

type ScriptKind = 'p2pkh' | 'p2sh' | 'p2wpkh' | 'p2wsh' | 'p2tr' | 'other';

function scriptKind(s: Buffer): ScriptKind {
  if (s.length === 25 && s[0] === 0x76 && s[1] === 0xa9 && s[2] === 0x14 && s[23] === 0x88 && s[24] === 0xac) return 'p2pkh';
  if (s.length === 23 && s[0] === 0xa9 && s[1] === 0x14 && s[22] === 0x87) return 'p2sh';
  if (s.length === 22 && s[0] === 0x00 && s[1] === 0x14) return 'p2wpkh';
  if (s.length === 34 && s[0] === 0x00 && s[1] === 0x20) return 'p2wsh';
  if (s.length === 34 && s[0] === 0x51 && s[1] === 0x20) return 'p2tr';
  return 'other';
}

function verifyP2wpkh(toSign: bitcoin.Transaction, scriptPubKey: Buffer, witness: Buffer[]): boolean {
  if (witness.length !== 2) return false;
  const [sigItem, pubkey] = witness;
  if (pubkey.length !== 33 || (pubkey[0] !== 0x02 && pubkey[0] !== 0x03)) return false;
  if (!bitcoin.crypto.hash160(pubkey).equals(scriptPubKey.subarray(2))) return false;
  let decoded: { signature: Buffer; hashType: number };
  try {
    decoded = bitcoin.script.signature.decode(sigItem);
  } catch {
    return false;
  }
  if (!VALID_ECDSA_HASH_TYPES.has(decoded.hashType)) return false;
  const scriptCode = bitcoin.payments.p2pkh({ hash: scriptPubKey.subarray(2) }).output!;
  const hash = toSign.hashForWitnessV0(0, scriptCode, 0, decoded.hashType);
  try {
    return ecc.isPoint(pubkey) && ecc.verify(hash, pubkey, decoded.signature);
  } catch {
    return false;
  }
}

/** Key-path only; null when the witness is a script path or carries an annex (cannot check). */
function verifyP2trKeyPath(toSign: bitcoin.Transaction, scriptPubKey: Buffer, witness: Buffer[]): boolean | null {
  if (witness.length !== 1) return witness.length === 0 ? false : null;
  const sig = witness[0];
  if (sig.length !== 64 && sig.length !== 65) return false;
  const hashType = sig.length === 65 ? sig[64] : 0x00;
  if (sig.length === 65 && (hashType === 0x00 || !VALID_ECDSA_HASH_TYPES.has(hashType))) return false;
  const outputKey = scriptPubKey.subarray(2);
  try {
    const hash = toSign.hashForWitnessV1(0, [scriptPubKey], [0], hashType);
    return ecc.isXOnlyPoint(outputKey) && ecc.verifySchnorr(hash, outputKey, sig.subarray(0, 64));
  } catch {
    return false;
  }
}

function verifyBip137(message: string, scriptPubKey: Buffer, sig: Buffer): boolean {
  const header = sig[0];
  if (header < 27 || header > 42) return false;
  const compressed = header >= 31;
  const recoveryId = ((header - 27) % 4) as 0 | 1 | 2 | 3;
  let pubkey: Uint8Array | null;
  try {
    pubkey = ecc.recover(bip137MessageHash(message), sig.subarray(1), recoveryId, compressed);
  } catch {
    return false;
  }
  if (!pubkey) return false;
  const key = Buffer.from(pubkey);
  const hash = bitcoin.crypto.hash160(key);
  const kind = scriptKind(scriptPubKey);
  if (kind === 'p2pkh') return hash.equals(scriptPubKey.subarray(3, 23));
  if (!compressed) return false; // segwit takes compressed keys only
  if (kind === 'p2wpkh') return hash.equals(scriptPubKey.subarray(2));
  if (kind === 'p2sh') {
    const nested = bitcoin.payments.p2sh({ redeem: bitcoin.payments.p2wpkh({ pubkey: key }) }).output!;
    return nested.equals(scriptPubKey);
  }
  return false;
}

/**
 * Check `signature` over `message` for `address` (any Bitcoin network). Never throws.
 */
export function verifyBitcoinMessage(address: string, message: string, signature: string): MessageVerdict {
  const scriptPubKey = addressOutputScript(address.trim());
  if (!scriptPubKey) return { status: 'invalid', reason: 'address' };
  const kind = scriptKind(scriptPubKey);

  let text = signature.trim();
  // A simple signature is a few hundred characters: never hash or decode a huge paste
  if (text.length > MAX_SIGNATURE_CHARS || new TextEncoder().encode(message).length > MAX_MESSAGE_BYTES) {
    return { status: 'invalid', reason: 'malformed' };
  }
  if (text.startsWith('ful') || text.startsWith('pof')) return { status: 'unsupported', reason: 'full' };
  // A BIP-137 signature is 88 base64 characters; "smp" can only start a prefixed simple one.
  const prefixed = text.startsWith('smp');
  if (prefixed) text = text.slice(3);
  const bytes = decodeBase64(text);
  if (!bytes) return { status: 'invalid', reason: 'malformed' };

  if (!prefixed && bytes.length === 65 && bytes[0] >= 27 && bytes[0] <= 42) {
    if (kind === 'p2wsh' || kind === 'p2tr' || kind === 'other') return { status: 'invalid', reason: 'signature' };
    return verifyBip137(message, scriptPubKey, bytes)
      ? { status: 'valid', format: 'bip137' }
      : { status: 'invalid', reason: 'signature' };
  }

  const witness = decodeWitness(bytes);
  if (!witness) return { status: 'invalid', reason: 'malformed' };
  if (kind !== 'p2wpkh' && kind !== 'p2tr') return { status: 'unsupported', reason: 'script' };

  const toSign = bip322ToSign(bip322ToSpend(message, scriptPubKey));
  const ok = kind === 'p2wpkh'
    ? verifyP2wpkh(toSign, scriptPubKey, witness)
    : verifyP2trKeyPath(toSign, scriptPubKey, witness);
  if (ok === null) return { status: 'unsupported', reason: 'script' };
  return ok ? { status: 'valid', format: 'bip322-simple' } : { status: 'invalid', reason: 'signature' };
}
