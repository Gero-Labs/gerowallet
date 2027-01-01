/**
 * Oblivious HTTP (RFC 9458) client with Binary HTTP (RFC 9292), as Payjoin v2 (BIP-77) uses it.
 *
 * Every encapsulated request and response is exactly `ENCAPSULATED_MESSAGE_BYTES` long: the
 * BHTTP message is padded with random bytes (BIP-77 "Random Padding"), so the relay and the
 * directory see uniform messages.
 */
import {
  AEAD_ID,
  AEAD_KEY_LENGTH,
  AEAD_NONCE_LENGTH,
  KDF_ID,
  KEM_ID,
  N_ENC,
  concatBytes,
  hkdfExpand,
  hkdfExtract,
  setupBaseSender,
  type HpkeContext,
} from './hpke';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { secp256k1 } from '@noble/curves/secp256k1';

export const ENCAPSULATED_MESSAGE_BYTES = 8192;
const HEADER_BYTES = 7;
const TAG_BYTES = 16;
export const PADDED_BHTTP_REQUEST_BYTES = ENCAPSULATED_MESSAGE_BYTES - (HEADER_BYTES + N_ENC + TAG_BYTES);
const RESPONSE_NONCE_BYTES = Math.max(AEAD_KEY_LENGTH, AEAD_NONCE_LENGTH);

/** A directory's OHTTP key: its key id and secp256k1 public key (the suite is fixed). */
export interface OhttpKey {
  readonly keyId: number;
  /** 65-byte uncompressed public key */
  readonly publicKey: Uint8Array;
}

/** BIP-77's `OH` form: one key id byte and the 33-byte compressed public key. */
export function ohttpKeyFromCompact(bytes: Uint8Array): OhttpKey {
  if (bytes.length !== 34) throw new Error('ohttp: key must be 34 bytes');
  return { keyId: bytes[0], publicKey: secp256k1.ProjectivePoint.fromHex(bytes.subarray(1)).toRawBytes(false) };
}

const hdrOf = (key: OhttpKey) =>
  new Uint8Array([key.keyId, KEM_ID >> 8, KEM_ID & 0xff, KDF_ID >> 8, KDF_ID & 0xff, AEAD_ID >> 8, AEAD_ID & 0xff]);

// ── Binary HTTP ──

/** QUIC variable-length integer (RFC 9000 §16). */
export function encodeVarint(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0) throw new Error('bhttp: bad length');
  if (n < 0x40) return new Uint8Array([n]);
  if (n < 0x4000) return new Uint8Array([0x40 | (n >> 8), n & 0xff]);
  if (n < 0x40000000) return new Uint8Array([0x80 | (n >>> 24), (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
  throw new Error('bhttp: length too large');
}

const lengthPrefixed = (bytes: Uint8Array) => concatBytes(encodeVarint(bytes.length), bytes);

/** A known-length BHTTP request with no header fields. */
export function encodeBhttpRequest(method: string, url: URL, body?: Uint8Array): Uint8Array {
  const enc = new TextEncoder();
  const path = `${url.pathname}${url.search}`;
  return concatBytes(
    encodeVarint(0),
    lengthPrefixed(enc.encode(method)),
    lengthPrefixed(enc.encode(url.protocol.replace(/:$/, ''))),
    lengthPrefixed(enc.encode(url.host)),
    lengthPrefixed(enc.encode(path)),
    encodeVarint(0), // header fields
    lengthPrefixed(body ?? new Uint8Array(0)),
    encodeVarint(0), // trailer fields
  );
}

class Reader {
  offset = 0;
  constructor(private readonly bytes: Uint8Array) {}

  varint(): number {
    const first = this.byte();
    const prefix = first >> 6;
    const length = 1 << prefix;
    let value = first & 0x3f;
    for (let i = 1; i < length; i++) value = value * 256 + this.byte();
    if (!Number.isSafeInteger(value)) throw new Error('bhttp: bad varint');
    return value;
  }

  byte(): number {
    if (this.offset >= this.bytes.length) throw new Error('bhttp: truncated');
    return this.bytes[this.offset++];
  }

  take(n: number): Uint8Array {
    if (n < 0 || this.offset + n > this.bytes.length) throw new Error('bhttp: truncated');
    const out = this.bytes.subarray(this.offset, this.offset + n);
    this.offset += n;
    return out;
  }

  skipFieldSection(): void {
    this.take(this.varint());
  }
}

/** A known-length BHTTP response: its final status and content. */
export function decodeBhttpResponse(bytes: Uint8Array): { status: number; body: Uint8Array } {
  const r = new Reader(bytes);
  if (r.varint() !== 1) throw new Error('bhttp: not a known-length response');
  for (let informational = 0; informational < 16; informational++) {
    const status = r.varint();
    r.skipFieldSection();
    if (status >= 200 && status <= 599) {
      return { status, body: r.take(r.varint()) };
    }
    if (status < 100 || status > 199) throw new Error('bhttp: bad status');
  }
  throw new Error('bhttp: too many informational responses');
}

// ── OHTTP ──

/** What a client keeps to read the response to one encapsulated request. */
export interface OhttpRequestContext {
  readonly enc: Uint8Array;
  readonly context: HpkeContext;
}

export interface OhttpEncapsulation {
  readonly request: Uint8Array;
  readonly responseContext: OhttpRequestContext;
}

/**
 * Encapsulates `method url` with `body` for the gateway holding `key`. `random` pads the BHTTP
 * message; tests pass deterministic padding and an ephemeral key.
 */
export function encapsulateRequest(
  key: OhttpKey,
  method: string,
  url: URL,
  body: Uint8Array | undefined,
  options: { random?: (n: number) => Uint8Array; ephemeralSecretKey?: Uint8Array } = {},
): OhttpEncapsulation {
  const bhttp = encodeBhttpRequest(method, url, body);
  if (bhttp.length > PADDED_BHTTP_REQUEST_BYTES) throw new Error('ohttp: request too large');
  const padded = (options.random ?? defaultRandom)(PADDED_BHTTP_REQUEST_BYTES);
  padded.set(bhttp, 0);
  const hdr = hdrOf(key);
  const info = concatBytes(new TextEncoder().encode('message/bhttp request'), new Uint8Array([0]), hdr);
  const { enc, context } = setupBaseSender(key.publicKey, info, options.ephemeralSecretKey);
  const ct = context.seal(padded);
  const request = concatBytes(hdr, enc, ct);
  if (request.length !== ENCAPSULATED_MESSAGE_BYTES) throw new Error('ohttp: unexpected request size');
  return { request, responseContext: { enc, context } };
}

/** Opens a gateway's encapsulated response and reads its BHTTP status and content. */
export function decapsulateResponse(
  responseContext: OhttpRequestContext,
  encResponse: Uint8Array,
): { status: number; body: Uint8Array } {
  if (encResponse.length !== ENCAPSULATED_MESSAGE_BYTES) throw new Error('ohttp: unexpected response size');
  const secret = responseContext.context.export(new TextEncoder().encode('message/bhttp response'), AEAD_KEY_LENGTH);
  const nonce = encResponse.subarray(0, RESPONSE_NONCE_BYTES);
  const prk = hkdfExtract(concatBytes(responseContext.enc, nonce), secret);
  const aeadKey = hkdfExpand(prk, 'key', AEAD_KEY_LENGTH);
  const aeadNonce = hkdfExpand(prk, 'nonce', AEAD_NONCE_LENGTH);
  const bhttp = chacha20poly1305(aeadKey, aeadNonce).decrypt(encResponse.subarray(RESPONSE_NONCE_BYTES));
  return decodeBhttpResponse(bhttp);
}

function defaultRandom(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}
