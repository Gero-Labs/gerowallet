/**
 * Bitcoin "signed message" signatures (BIP-137), as Ledger's Bitcoin app and Trezor
 * return them: base64 of one header byte (27 + recovery id, + 4 for a compressed key,
 * + 8 / + 12 for the address-type hints some devices add) then r and s, over
 * `dsha256("\x18Bitcoin Signed Message:\n" || varint(len) || message)`.
 *
 * Hardware wallets have no BIP-322, so this is what proves a hardware wallet's native
 * SegWit address to gero-backend (GoMining link, `Bip137Verifier`). The page checks the
 * device's answer here before it sends it: a signature by another key (the device
 * signed at another path, or for another seed) never leaves the page.
 */

import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import { getBitcoinNetwork } from './bitcoinPsbtBuilder';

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

/** A compressed-key signature in BIP-137's base64 form, from a recovery id and r || s. */
export function bip137Signature(recoveryId: number, rs: Uint8Array): string {
  if (recoveryId < 0 || recoveryId > 3 || rs.length !== 64) throw new Error('Invalid message signature');
  const out = new Uint8Array(65);
  out[0] = 31 + recoveryId;
  out.set(rs, 1);
  return Buffer.from(out).toString('base64');
}

/**
 * Whether `signature` is a compressed-key BIP-137 signature of `message` by the key of
 * the native SegWit `address`. The header's address-type hint is not trusted (Ledger
 * answers 31..34 whatever the address type, Trezor 39..42 for native SegWit): the key
 * it recovers has to hash to the address's witness program.
 */
export function bip137SignsP2wpkh(message: string, signature: string, address: string, network: string): boolean {
  let raw: Buffer;
  try {
    raw = Buffer.from(signature, 'base64');
  } catch {
    return false;
  }
  if (raw.length !== 65 || raw.toString('base64') !== signature) return false;
  const header = raw[0];
  if (header < 31 || header > 42) return false;
  const recoveryId = ((header - 27) & 3) as 0 | 1 | 2 | 3;
  let pubkey: Uint8Array | null;
  try {
    pubkey = ecc.recover(bip137MessageHash(message), raw.subarray(1), recoveryId, true);
  } catch {
    return false;
  }
  if (!pubkey) return false;
  try {
    const own = bitcoin.address.toBech32(bitcoin.crypto.hash160(Buffer.from(pubkey)), 0, getBitcoinNetwork(network).bech32);
    return own === address;
  } catch {
    return false;
  }
}
