/**
 * HPKE (RFC 9180) with DHKEM(secp256k1, HKDF-SHA256), HKDF-SHA256 and ChaCha20Poly1305: the one
 * suite Payjoin v2 (BIP-77) uses, both for OHTTP and between sender and receiver.
 *
 * secp256k1 DHKEM follows draft-wahby-cfrg-hpke-kem-secp256k1 (KEM id 0x0016): public keys are
 * serialized uncompressed (65 bytes), the DH output is the shared point's x-coordinate (32 bytes).
 * Only what the sender needs: Base and Auth modes, seal, open and export.
 */
import { secp256k1 } from '@noble/curves/secp256k1';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { extract, expand } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

export const KEM_ID = 0x0016;
export const KDF_ID = 0x0001;
export const AEAD_ID = 0x0003;
export const N_ENC = 65;
const N_SECRET = 32;
const N_K = 32;
const N_N = 12;
const N_H = 32;

const MODE_BASE = 0x00;
const MODE_AUTH = 0x02;

const utf8 = (s: string) => new TextEncoder().encode(s);

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

const i2osp = (n: number, len: number): Uint8Array => {
  const out = new Uint8Array(len);
  let v = n;
  for (let i = len - 1; i >= 0; i--) {
    out[i] = v & 0xff;
    v = Math.floor(v / 256);
  }
  return out;
};

const KEM_SUITE = concatBytes(utf8('KEM'), i2osp(KEM_ID, 2));
const HPKE_SUITE = concatBytes(utf8('HPKE'), i2osp(KEM_ID, 2), i2osp(KDF_ID, 2), i2osp(AEAD_ID, 2));
const VERSION = utf8('HPKE-v1');

const labeledExtract = (suite: Uint8Array, salt: Uint8Array, label: string, ikm: Uint8Array) =>
  extract(sha256, concatBytes(VERSION, suite, utf8(label), ikm), salt);

const labeledExpand = (suite: Uint8Array, prk: Uint8Array, label: string, info: Uint8Array, length: number) =>
  expand(sha256, prk, concatBytes(i2osp(length, 2), VERSION, suite, utf8(label), info), length);

/** A public key (33 or 65 bytes) as the 65-byte encoding HPKE uses; throws when it is not on the curve. */
export function uncompressed(publicKey: Uint8Array): Uint8Array {
  return secp256k1.ProjectivePoint.fromHex(publicKey).toRawBytes(false);
}

export function compressed(publicKey: Uint8Array): Uint8Array {
  return secp256k1.ProjectivePoint.fromHex(publicKey).toRawBytes(true);
}

export function publicKeyOf(secretKey: Uint8Array): Uint8Array {
  return secp256k1.getPublicKey(secretKey, false);
}

export function randomSecretKey(): Uint8Array {
  return secp256k1.utils.randomPrivateKey();
}

/** DH(sk, pk): the x-coordinate of the shared point. */
const dh = (secretKey: Uint8Array, publicKey: Uint8Array): Uint8Array =>
  secp256k1.getSharedSecret(secretKey, publicKey, true).subarray(1);

function extractAndExpand(dhValue: Uint8Array, kemContext: Uint8Array): Uint8Array {
  const prk = labeledExtract(KEM_SUITE, new Uint8Array(0), 'eae_prk', dhValue);
  return labeledExpand(KEM_SUITE, prk, 'shared_secret', kemContext, N_SECRET);
}

/** An HPKE context, one direction: seal (sender) or open (recipient), with a running sequence. */
export class HpkeContext {
  private seq = 0;

  constructor(
    private readonly key: Uint8Array,
    private readonly baseNonce: Uint8Array,
    private readonly exporterSecret: Uint8Array,
  ) {}

  private nonce(): Uint8Array {
    const n = new Uint8Array(this.baseNonce);
    const seq = i2osp(this.seq, N_N);
    for (let i = 0; i < N_N; i++) n[i] ^= seq[i];
    this.seq += 1;
    return n;
  }

  seal(plaintext: Uint8Array, aad: Uint8Array = new Uint8Array(0)): Uint8Array {
    return chacha20poly1305(this.key, this.nonce(), aad).encrypt(plaintext);
  }

  /** Throws when the tag does not verify. */
  open(ciphertext: Uint8Array, aad: Uint8Array = new Uint8Array(0)): Uint8Array {
    return chacha20poly1305(this.key, this.nonce(), aad).decrypt(ciphertext);
  }

  export(exporterContext: Uint8Array, length: number): Uint8Array {
    return labeledExpand(HPKE_SUITE, this.exporterSecret, 'sec', exporterContext, length);
  }
}

function keySchedule(mode: number, sharedSecret: Uint8Array, info: Uint8Array): HpkeContext {
  const empty = new Uint8Array(0);
  const pskIdHash = labeledExtract(HPKE_SUITE, empty, 'psk_id_hash', empty);
  const infoHash = labeledExtract(HPKE_SUITE, empty, 'info_hash', info);
  const context = concatBytes(new Uint8Array([mode]), pskIdHash, infoHash);
  const secret = labeledExtract(HPKE_SUITE, sharedSecret, 'secret', empty);
  return new HpkeContext(
    labeledExpand(HPKE_SUITE, secret, 'key', context, N_K),
    labeledExpand(HPKE_SUITE, secret, 'base_nonce', context, N_N),
    labeledExpand(HPKE_SUITE, secret, 'exp', context, N_H),
  );
}

/** SetupBaseS: `enc` is the 65-byte ephemeral key. `ephemeralSecretKey` only for tests. */
export function setupBaseSender(
  recipientPublicKey: Uint8Array,
  info: Uint8Array,
  ephemeralSecretKey: Uint8Array = randomSecretKey(),
): { enc: Uint8Array; context: HpkeContext } {
  const pkR = uncompressed(recipientPublicKey);
  const enc = publicKeyOf(ephemeralSecretKey);
  const shared = extractAndExpand(dh(ephemeralSecretKey, pkR), concatBytes(enc, pkR));
  return { enc, context: keySchedule(MODE_BASE, shared, info) };
}

/** SetupBaseR. */
export function setupBaseReceiver(enc: Uint8Array, recipientSecretKey: Uint8Array, info: Uint8Array): HpkeContext {
  const pkE = uncompressed(enc);
  const pkR = publicKeyOf(recipientSecretKey);
  const shared = extractAndExpand(dh(recipientSecretKey, pkE), concatBytes(pkE, pkR));
  return keySchedule(MODE_BASE, shared, info);
}

/** SetupAuthS (the receiver's side of Payjoin message B; used by tests). */
export function setupAuthSender(
  recipientPublicKey: Uint8Array,
  info: Uint8Array,
  senderSecretKey: Uint8Array,
  ephemeralSecretKey: Uint8Array = randomSecretKey(),
): { enc: Uint8Array; context: HpkeContext } {
  const pkR = uncompressed(recipientPublicKey);
  const enc = publicKeyOf(ephemeralSecretKey);
  const pkS = publicKeyOf(senderSecretKey);
  const shared = extractAndExpand(
    concatBytes(dh(ephemeralSecretKey, pkR), dh(senderSecretKey, pkR)),
    concatBytes(enc, pkR, pkS),
  );
  return { enc, context: keySchedule(MODE_AUTH, shared, info) };
}

/** SetupAuthR: opens what `senderPublicKey` sealed to `recipientSecretKey`. */
export function setupAuthReceiver(
  enc: Uint8Array,
  recipientSecretKey: Uint8Array,
  senderPublicKey: Uint8Array,
  info: Uint8Array,
): HpkeContext {
  const pkE = uncompressed(enc);
  const pkS = uncompressed(senderPublicKey);
  const pkR = publicKeyOf(recipientSecretKey);
  const shared = extractAndExpand(
    concatBytes(dh(recipientSecretKey, pkE), dh(recipientSecretKey, pkS)),
    concatBytes(pkE, pkR, pkS),
  );
  return keySchedule(MODE_AUTH, shared, info);
}

/** Plain HKDF, as OHTTP's response encryption uses it. */
export const hkdfExtract = (salt: Uint8Array, ikm: Uint8Array) => extract(sha256, ikm, salt);
export const hkdfExpand = (prk: Uint8Array, info: string, length: number) => expand(sha256, prk, utf8(info), length);
export { N_K as AEAD_KEY_LENGTH, N_N as AEAD_NONCE_LENGTH };
