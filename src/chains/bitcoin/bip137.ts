/**
 * The hash that Bitcoin "signed message" signatures (BIP-137) sign:
 * `dsha256("\x18Bitcoin Signed Message:\n" || varint(len) || message)`.
 */

import { sha256 } from '@noble/hashes/sha2';

const MAGIC = new TextEncoder().encode('\x18Bitcoin Signed Message:\n');

function varint(n: number): Uint8Array {
  if (n < 0xfd) return Uint8Array.of(n);
  if (n <= 0xffff) return Uint8Array.of(0xfd, n & 0xff, n >> 8);
  return Uint8Array.of(0xfe, n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24);
}

/** The 32-byte hash a BIP-137 signature signs. */
export function bip137MessageHash(message: string): Uint8Array {
  const body = new TextEncoder().encode(message);
  const prefix = varint(body.length);
  const all = new Uint8Array(MAGIC.length + prefix.length + body.length);
  all.set(MAGIC, 0);
  all.set(prefix, MAGIC.length);
  all.set(body, MAGIC.length + prefix.length);
  return sha256(sha256(all));
}
