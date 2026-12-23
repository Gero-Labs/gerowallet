/**
 * BIP-77 end-to-end messages between sender and receiver, 7168 bytes each:
 *
 * - Message A (sender → receiver mailbox): HPKE Base mode to the receiver key, info `PjV2MsgA`,
 *   plaintext = the sender's 33-byte reply key, then the body (`<PSBT base64>\n<query>`), zero padded.
 * - Message B (receiver → sender's reply mailbox): HPKE Auth mode, the receiver key authenticating,
 *   info `PjV2MsgB`, plaintext = the Proposal PSBT (binary) or a JSON error, zero padded.
 *
 * Each starts with the HPKE ephemeral key written in ElligatorSwift (64 bytes).
 */
import { ellswiftDecode, ellswiftEncode } from './ellswift';
import {
  compressed,
  concatBytes,
  setupAuthReceiver,
  setupAuthSender,
  setupBaseReceiver,
  setupBaseSender,
  publicKeyOf,
} from './hpke';
import { sha256 } from '@noble/hashes/sha2.js';

export const PADDED_MESSAGE_BYTES = 7168;
const ELLSWIFT_BYTES = 64;
const TAG_BYTES = 16;
const PUBLIC_KEY_BYTES = 33;
export const PADDED_PLAINTEXT_A_LENGTH = PADDED_MESSAGE_BYTES - (ELLSWIFT_BYTES + PUBLIC_KEY_BYTES + TAG_BYTES);
export const PADDED_PLAINTEXT_B_LENGTH = PADDED_MESSAGE_BYTES - (ELLSWIFT_BYTES + TAG_BYTES);

const INFO_A = new TextEncoder().encode('PjV2MsgA');
const INFO_B = new TextEncoder().encode('PjV2MsgB');

type Random = (n: number) => Uint8Array;

function defaultRandom(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

function pad(body: Uint8Array, length: number): Uint8Array {
  if (body.length > length) throw new Error('payjoin: message too large');
  const out = new Uint8Array(length);
  out.set(body, 0);
  return out;
}

/** Message A: `body` for the receiver, with `replyPublicKey` for its answer. */
export function sealMessageA(
  body: Uint8Array,
  replyPublicKey: Uint8Array,
  receiverPublicKey: Uint8Array,
  options: { ephemeralSecretKey?: Uint8Array; random?: Random } = {},
): Uint8Array {
  const { enc, context } = setupBaseSender(receiverPublicKey, INFO_A, options.ephemeralSecretKey);
  const plaintext = concatBytes(compressed(replyPublicKey), pad(body, PADDED_PLAINTEXT_A_LENGTH));
  const out = concatBytes(ellswiftEncode(enc, options.random ?? defaultRandom), context.seal(plaintext));
  if (out.length !== PADDED_MESSAGE_BYTES) throw new Error('payjoin: unexpected message size');
  return out;
}

/** Opens message B with the reply secret key; only the receiver key can have sealed it. Throws otherwise. */
export function openMessageB(message: Uint8Array, receiverPublicKey: Uint8Array, replySecretKey: Uint8Array): Uint8Array {
  if (message.length !== PADDED_MESSAGE_BYTES) throw new Error('payjoin: unexpected message size');
  const enc = ellswiftDecode(message.subarray(0, ELLSWIFT_BYTES));
  const context = setupAuthReceiver(enc, replySecretKey, receiverPublicKey, INFO_B);
  return context.open(message.subarray(ELLSWIFT_BYTES));
}

/** The receiver's side, for tests: opens message A. */
export function openMessageA(message: Uint8Array, receiverSecretKey: Uint8Array): { replyPublicKey: Uint8Array; body: Uint8Array } {
  const enc = ellswiftDecode(message.subarray(0, ELLSWIFT_BYTES));
  const plaintext = setupBaseReceiver(enc, receiverSecretKey, INFO_A).open(message.subarray(ELLSWIFT_BYTES));
  return { replyPublicKey: plaintext.subarray(0, PUBLIC_KEY_BYTES), body: plaintext.subarray(PUBLIC_KEY_BYTES) };
}

/** The receiver's side, for tests: seals message B. */
export function sealMessageB(plaintext: Uint8Array, receiverSecretKey: Uint8Array, replyPublicKey: Uint8Array, random: Random = defaultRandom): Uint8Array {
  const { enc, context } = setupAuthSender(replyPublicKey, INFO_B, receiverSecretKey);
  return concatBytes(ellswiftEncode(enc, random), context.seal(pad(plaintext, PADDED_PLAINTEXT_B_LENGTH)));
}

// ── Short IDs (mailbox names) ──

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

/** Bytes as bech32 characters, no HRP and no checksum, upper case. */
export function bech32NoChecksumUpper(bytes: Uint8Array): string {
  let acc = 0;
  let bits = 0;
  let out = '';
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BECH32_CHARSET[(acc >> bits) & 31];
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += BECH32_CHARSET[(acc << (5 - bits)) & 31];
  return out.toUpperCase();
}

/** bech32 characters (any case) back to bytes; padding bits must be zero. Throws on anything else. */
export function bech32NoChecksumDecode(text: string): Uint8Array {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  for (const ch of text.toLowerCase()) {
    const v = BECH32_CHARSET.indexOf(ch);
    if (v < 0) throw new Error('payjoin: bad bech32 character');
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
    acc &= (1 << bits) - 1;
  }
  if (bits >= 5 || acc !== 0) throw new Error('payjoin: bad bech32 padding');
  return new Uint8Array(out);
}

/** A mailbox's Short ID: the first 8 bytes of SHA-256 of the compressed key. */
export function shortId(publicKey: Uint8Array): string {
  return bech32NoChecksumUpper(sha256(compressed(publicKey)).subarray(0, 8));
}

export { publicKeyOf };
