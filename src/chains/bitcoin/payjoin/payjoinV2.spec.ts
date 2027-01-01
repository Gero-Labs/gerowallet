// BIP-77 (Payjoin v2) envelopes against vectors made with the crates rust-payjoin uses
// (bitcoin-hpke, bitcoin-ohttp, bhttp; see the fixture's `source`), plus round trips.
import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import vectors from './__fixtures__/payjoin-v2-vectors.json';
import { ellswiftDecode, ellswiftEncode } from './ellswift';
import { compressed } from './hpke';
import { decapsulateResponse, encapsulateRequest, ohttpKeyFromCompact, type OhttpKey } from './ohttp';
import {
  bech32NoChecksumDecode,
  bech32NoChecksumUpper,
  openMessageA,
  openMessageB,
  PADDED_MESSAGE_BYTES,
  publicKeyOf,
  sealMessageA,
  sealMessageB,
  shortId,
} from './payjoinV2Messages';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const unhex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'));
const utf8 = (s: string) => new TextEncoder().encode(s);

/** The deterministic randomness the vectors were made with (never used outside tests). */
function deterministicRandom(start: number) {
  let counter = start;
  return (n: number) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i += 32) {
      out.set(sha256(new Uint8Array([counter++ & 255, i & 255, i >> 8])).subarray(0, Math.min(32, n - i)), i);
    }
    return out;
  };
}

const receiverSecretKey = unhex(vectors.receiverSecretKey);
const replySecretKey = unhex(vectors.replySecretKey);
const receiverPublicKey = publicKeyOf(receiverSecretKey);
const replyPublicKey = publicKeyOf(replySecretKey);
const config = unhex(vectors.ohttp.encodedConfig);
const ohttpKey: OhttpKey = { keyId: config[0], publicKey: config.subarray(3, 68) };

describe('ElligatorSwift', () => {
  it('decodes every BIP-324 vector', () => {
    for (const v of vectors.ellswiftDecode) {
      expect(hex(ellswiftDecode(unhex(v.ellswift)).subarray(1, 33))).toBe(v.x);
    }
  });

  it('encodes a key that decodes back to it', () => {
    const pk = publicKeyOf(unhex('55'.repeat(32)));
    const decoded = ellswiftDecode(ellswiftEncode(pk, deterministicRandom(7)));
    expect(hex(decoded)).toBe(hex(ellswiftDecode(ellswiftEncode(pk, deterministicRandom(99)))));
    expect(hex(decoded.subarray(1, 33))).toBe(hex(pk.subarray(1, 33)));
  });
});

describe('message A and B (HPKE, secp256k1)', () => {
  it('opens a message A sealed by the Rust crates', () => {
    const { replyPublicKey: reply, body } = openMessageA(unhex(vectors.messageAFromRust), receiverSecretKey);
    expect(hex(compressed(reply))).toBe(hex(compressed(replyPublicKey)));
    expect(new TextDecoder().decode(body.subarray(0, vectors.messageABody.length))).toBe(vectors.messageABody);
  });

  it('seals message A exactly as the vector the Rust crates opened', () => {
    const message = sealMessageA(utf8(vectors.messageABody), replyPublicKey, receiverPublicKey, {
      ephemeralSecretKey: unhex('33'.repeat(32)),
      random: deterministicRandom(0),
    });
    expect(message.length).toBe(PADDED_MESSAGE_BYTES);
    expect(hex(message)).toBe(vectors.messageAFromGero);
  });

  it('opens a message B sealed (Auth mode) by the Rust crates', () => {
    const plaintext = openMessageB(unhex(vectors.messageBFromRust), receiverPublicKey, replySecretKey);
    expect(hex(plaintext.subarray(0, 8))).toBe(vectors.messageBPlaintextHex);
  });

  it('round-trips both messages, and refuses a B sealed by any other key', () => {
    const a = sealMessageA(utf8('cHNidP8=\nv=2'), replyPublicKey, receiverPublicKey);
    expect(hex(compressed(openMessageA(a, receiverSecretKey).replyPublicKey))).toBe(hex(compressed(replyPublicKey)));
    const b = sealMessageB(utf8('proposal'), receiverSecretKey, replyPublicKey);
    expect(new TextDecoder().decode(openMessageB(b, receiverPublicKey, replySecretKey).subarray(0, 8))).toBe('proposal');
    const forged = sealMessageB(utf8('proposal'), unhex('66'.repeat(32)), replyPublicKey);
    expect(() => openMessageB(forged, receiverPublicKey, replySecretKey)).toThrow();
  });
});

describe('OHTTP (RFC 9458) with BHTTP (RFC 9292)', () => {
  it('reads the compact key from a v2 link', () => {
    const key = ohttpKeyFromCompact(new Uint8Array([1, ...compressed(publicKeyOf(unhex('01'.repeat(32))))]));
    expect(key.keyId).toBe(1);
    expect(key.publicKey.length).toBe(65);
  });

  it('encapsulates a request exactly as the vector the Rust gateway opened, and opens its response', () => {
    const { request, responseContext } = encapsulateRequest(ohttpKey, vectors.ohttp.method, new URL(vectors.ohttp.url), utf8(vectors.ohttp.body), {
      random: deterministicRandom(1000),
      ephemeralSecretKey: unhex(vectors.ohttp.ephemeralSecretKey),
    });
    expect(hex(request)).toBe(vectors.ohttp.requestFromGero);
    const response = decapsulateResponse(responseContext, unhex(vectors.ohttp.responseFromRust));
    expect(response.status).toBe(vectors.ohttp.responseStatus);
    expect(new TextDecoder().decode(response.body)).toBe(vectors.ohttp.responseBody);
  });

  it('refuses a response of the wrong size or a tampered one', () => {
    const { responseContext } = encapsulateRequest(ohttpKey, 'GET', new URL('https://payjo.in/X'), undefined);
    expect(() => decapsulateResponse(responseContext, new Uint8Array(100))).toThrow();
    const tampered = unhex(vectors.ohttp.responseFromRust);
    tampered[100] ^= 1;
    expect(() => decapsulateResponse(responseContext, tampered)).toThrow();
  });
});

describe('short ids and bech32 without checksum', () => {
  it('names a mailbox by 13 uppercase characters and reads them back', () => {
    const id = shortId(replyPublicKey);
    expect(id).toMatch(/^[02-9AC-HJ-NP-Z]{13}$/);
    expect(hex(bech32NoChecksumDecode(bech32NoChecksumUpper(unhex('0011223344556677'))))).toBe('0011223344556677');
    expect(() => bech32NoChecksumDecode('B1O')).toThrow();
  });
});
