/**
 * Encryption of a proposal (`PROTOCOL.md` 4.1). Pure: every key, nonce and ephemeral secret comes
 * in as an argument.
 *
 * Content key `K` = 32 random bytes per proposal. Per recipient device (the sealing of the
 * invitation protocol 3.2 with its own labels):
 *
 *   e = 32 random bytes;  E = X25519(e, 9);  R = the recipient binding's x25519Pub
 *   ss      = X25519(e, R), refused when all zero
 *   wrapKey = HKDF-SHA256(ikm = ss, salt = proposalId,
 *                         info = "gero-vault/v1|wrap|" || vaultId || proposalId || from || to || E || R, 32)
 *   wrapAAD = "gero-vault/v1|wrap|" || vaultId || proposalId || to
 *   wk      = XChaCha20-Poly1305(wrapKey, wN, wrapAAD, K)            (48 bytes)
 *
 * Every encrypted body:
 *
 *   aad(type, seq) = "gero-vault/v1|" || type || "|" || vaultId || proposalId || uint32be(seq)
 *   ct             = XChaCha20-Poly1305(K, n, aad, plaintext)
 *
 * `seq` is the chunk index for `chunk`, and 0 for every other type.
 */
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { ascii, concatBytes, isUsableX25519Key } from '../invite/codec';
import {
  DEVICE_ID_BYTES,
  KEY_BYTES,
  PROPOSAL_ID_BYTES,
  PROPOSAL_PROTOCOL,
  SEAL_NONCE_BYTES,
  TAG_BYTES,
  VAULT_ID_BYTES,
  WRAP_TAG,
  refuseProposal,
  type FrameType,
} from './constants';
import type { Sealed, Wrap } from './frame';

/** The types whose body (or head) is sealed under the content key. */
export type SealedType = Exclude<FrameType, 'cancel' | 'announce'>;

/** What binds a wrap or a sealed part to one proposal of one vault. */
export interface ProposalRef {
  readonly vaultId: Uint8Array;
  readonly proposalId: Uint8Array;
}

function assertBytes(value: Uint8Array, length: number, what: string): void {
  if (!(value instanceof Uint8Array) || value.length !== length) throw new TypeError(`${what} is ${length} bytes`);
}

function assertRef(ref: ProposalRef): void {
  assertBytes(ref.vaultId, VAULT_ID_BYTES, 'A vault id');
  assertBytes(ref.proposalId, PROPOSAL_ID_BYTES, 'A proposal id');
}

/** X25519 public key of a 32-byte secret (clamped as RFC 7748 says). */
export function x25519Public(secret: Uint8Array): Uint8Array {
  assertBytes(secret, KEY_BYTES, 'An X25519 secret');
  return x25519.getPublicKey(secret);
}

/** X25519 shared secret, or undefined for a peer key that is not usable or gives all zero. */
function sharedSecret(secret: Uint8Array, peer: Uint8Array): Uint8Array | undefined {
  if (!isUsableX25519Key(peer)) return undefined;
  try {
    const ss = x25519.getSharedSecret(secret, peer);
    return ss.every(b => b === 0) ? undefined : ss;
  } catch {
    return undefined;
  }
}

/** The wrap key of one recipient (exported for the vectors, which pin it). */
export function wrapKey(ref: ProposalRef, from: Uint8Array, to: Uint8Array, shared: Uint8Array, ephemeralKey: Uint8Array, recipientKey: Uint8Array): Uint8Array {
  assertRef(ref);
  assertBytes(from, DEVICE_ID_BYTES, 'A device id');
  assertBytes(to, DEVICE_ID_BYTES, 'A device id');
  const info = concatBytes(ascii(WRAP_TAG), ref.vaultId, ref.proposalId, from, to, ephemeralKey, recipientKey);
  return hkdf(sha256, shared, ref.proposalId, info, KEY_BYTES);
}

/** `"gero-vault/v1|wrap|" || vaultId || proposalId || to`. */
export function wrapAad(ref: ProposalRef, to: Uint8Array): Uint8Array {
  assertRef(ref);
  assertBytes(to, DEVICE_ID_BYTES, 'A device id');
  return concatBytes(ascii(WRAP_TAG), ref.vaultId, ref.proposalId, to);
}

export interface WrapInput {
  readonly ref: ProposalRef;
  /** The sender's device id. */
  readonly from: Uint8Array;
  /** The recipient's device id and its binding's X25519 key. */
  readonly to: Uint8Array;
  readonly recipientKey: Uint8Array;
  readonly contentKey: Uint8Array;
  readonly ephemeralSecret: Uint8Array;
  readonly nonce: Uint8Array;
}

/**
 * Wraps the content key for one recipient device. Throws `TypeError` for a caller error, a
 * recipient key that is not a usable X25519 key among them: a manifest never binds one.
 */
export function wrapContentKey(input: WrapInput): Wrap {
  assertBytes(input.contentKey, KEY_BYTES, 'A content key');
  assertBytes(input.ephemeralSecret, KEY_BYTES, 'An ephemeral secret');
  assertBytes(input.nonce, SEAL_NONCE_BYTES, 'A wrap nonce');
  const eph = x25519Public(input.ephemeralSecret);
  const ss = sharedSecret(input.ephemeralSecret, input.recipientKey);
  if (!ss) throw new TypeError('The recipient key is not a usable X25519 key');
  const key = wrapKey(input.ref, input.from, input.to, ss, eph, input.recipientKey);
  const wk = xchacha20poly1305(key, input.nonce, wrapAad(input.ref, input.to)).encrypt(input.contentKey);
  return { to: input.to, eph, n: input.nonce, wk };
}

/**
 * Opens this device's wrap: `secret` is its X25519 secret (the binding's `x25519Pub` is its public
 * half), `from` the sender device id of the freeze. Throws `ProposalRefusal('DECRYPT_FAILED')`.
 */
export function openWrap(ref: ProposalRef, from: Uint8Array, wrap: Wrap, secret: Uint8Array): Uint8Array {
  assertBytes(secret, KEY_BYTES, 'An X25519 secret');
  const own = x25519Public(secret);
  const ss = sharedSecret(secret, wrap.eph);
  if (!ss) return refuseProposal('DECRYPT_FAILED', 'wrap');
  try {
    const contentKey = xchacha20poly1305(wrapKey(ref, from, wrap.to, ss, wrap.eph, own), wrap.n, wrapAad(ref, wrap.to)).decrypt(wrap.wk);
    if (contentKey.length !== KEY_BYTES) return refuseProposal('DECRYPT_FAILED', 'wrap');
    return contentKey;
  } catch {
    return refuseProposal('DECRYPT_FAILED', 'wrap');
  }
}

/** `"gero-vault/v1|" || type || "|" || vaultId || proposalId || uint32be(seq)`. */
export function partAad(type: SealedType, ref: ProposalRef, seq = 0): Uint8Array {
  assertRef(ref);
  if (!Number.isInteger(seq) || seq < 0 || seq > 0xffffffff) throw new TypeError('A sequence number is a uint32');
  if (type !== 'chunk' && seq !== 0) throw new TypeError('Only a chunk has a sequence number');
  const be = Uint8Array.of((seq >>> 24) & 255, (seq >>> 16) & 255, (seq >>> 8) & 255, seq & 255);
  return concatBytes(ascii(`${PROPOSAL_PROTOCOL}|${type}|`), ref.vaultId, ref.proposalId, be);
}

/** Seals `plaintext` under the content key. `seq` is the chunk index for a chunk, else 0. */
export function sealPart(type: SealedType, ref: ProposalRef, contentKey: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array, seq = 0): Sealed {
  assertBytes(contentKey, KEY_BYTES, 'A content key');
  assertBytes(nonce, SEAL_NONCE_BYTES, 'A nonce');
  if (!(plaintext instanceof Uint8Array) || plaintext.length === 0) throw new TypeError('A sealed part is not empty');
  return { n: nonce, ct: xchacha20poly1305(contentKey, nonce, partAad(type, ref, seq)).encrypt(plaintext) };
}

/** Opens a sealed part. Throws `ProposalRefusal('DECRYPT_FAILED')`. */
export function openPart(type: SealedType, ref: ProposalRef, contentKey: Uint8Array, sealed: Sealed, seq = 0): Uint8Array {
  assertBytes(contentKey, KEY_BYTES, 'A content key');
  if (!(sealed?.ct instanceof Uint8Array) || sealed.ct.length <= TAG_BYTES) return refuseProposal('DECRYPT_FAILED', type);
  try {
    return xchacha20poly1305(contentKey, sealed.n, partAad(type, ref, seq)).decrypt(sealed.ct);
  } catch {
    return refuseProposal('DECRYPT_FAILED', type);
  }
}
