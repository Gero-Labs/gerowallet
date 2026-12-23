/**
 * ElligatorSwift (BIP-324): a secp256k1 public key written as 64 bytes that look random.
 *
 * Payjoin v2 (BIP-77) writes the HPKE key of each message this way, so the directory cannot tell
 * key material from ciphertext. Ported from the BIP-324 reference (`xswiftec`, `xswiftec_inv`,
 * `xelligatorswift`), with the y-coordinate rule libsecp256k1 uses: the decoded point's y has the
 * parity of `t`, and the encoder negates `t` to match the key's y (rust-payjoin's
 * `PublicKey::from_ellswift` / `ElligatorSwift::from_pubkey`).
 */
import { secp256k1 } from '@noble/curves/secp256k1';

const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;

const mod = (a: bigint): bigint => {
  const r = a % P;
  return r < 0n ? r + P : r;
};

function pow(base: bigint, exp: bigint): bigint {
  let result = 1n;
  let b = mod(base);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return result;
}

const inv = (a: bigint): bigint => {
  if (mod(a) === 0n) throw new Error('ellswift: inverse of zero');
  return pow(a, P - 2n);
};

/** The square root the reference returns (p = 3 mod 4), or null when there is none. */
function sqrt(a: bigint): bigint | null {
  const v = pow(a, (P + 1n) / 4n);
  return (v * v) % P === mod(a) ? v : null;
}

const MINUS_3_SQRT = sqrt(P - 3n) as bigint;

/** Whether x is the x-coordinate of a point on y^2 = x^3 + 7. */
const isValidX = (x: bigint): boolean => sqrt(mod(x * x * x + 7n)) !== null;

const toBigInt = (bytes: Uint8Array): bigint => {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  return n;
};

const toBytes32 = (n: bigint): Uint8Array => {
  const out = new Uint8Array(32);
  let v = n;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
};

/** BIP-324 XSwiftEC: the x-coordinate (u, t) decode to. */
export function xswiftec(uIn: bigint, tIn: bigint): bigint {
  let u = mod(uIn);
  let t = mod(tIn);
  if (u === 0n) u = 1n;
  if (t === 0n) t = 1n;
  if (mod(u * u * u + t * t + 7n) === 0n) t = mod(2n * t);
  const X = mod((u * u * u + 7n - t * t) * inv(2n * t));
  const Y = mod((X + t) * inv(MINUS_3_SQRT * u));
  for (const x of [mod(u + 4n * Y * Y), mod((mod(-X * inv(Y)) - u) * inv(2n)), mod((X * inv(Y) - u) * inv(2n))]) {
    if (isValidX(x)) return x;
  }
  throw new Error('ellswift: no valid x');
}

/** BIP-324 XSwiftECInv: a t with xswiftec(u, t) = x for this case, or null. */
export function xswiftecInv(x: bigint, u: bigint, c: number): bigint | null {
  let v: bigint;
  let s: bigint;
  if ((c & 2) === 0) {
    if (isValidX(mod(-x - u))) return null;
    v = x;
    s = mod(-(u * u * u + 7n) * inv(u * u + u * v + v * v));
  } else {
    s = mod(x - u);
    if (s === 0n) return null;
    const r = sqrt(mod(-s * (4n * (u * u * u + 7n) + 3n * s * u * u)));
    if (r === null) return null;
    if ((c & 1) && r === 0n) return null;
    v = mod((-u + r * inv(s)) * inv(2n));
  }
  const w = sqrt(s);
  if (w === null) return null;
  const half1 = mod(u * mod((1n - MINUS_3_SQRT) * inv(2n)) + v);
  const half2 = mod(u * mod((1n + MINUS_3_SQRT) * inv(2n)) + v);
  switch (c & 5) {
    case 0: return mod(-w * half1);
    case 1: return mod(w * half2);
    case 4: return mod(w * half1);
    default: return mod(-w * half2);
  }
}

/** The 65-byte uncompressed public key a 64-byte ElligatorSwift encoding names. */
export function ellswiftDecode(encoded: Uint8Array): Uint8Array {
  if (encoded.length !== 64) throw new Error('ellswift: 64 bytes expected');
  const u = toBigInt(encoded.subarray(0, 32));
  const t = mod(toBigInt(encoded.subarray(32)));
  const x = xswiftec(u, t);
  const compressed = new Uint8Array(33);
  compressed[0] = (t & 1n) === 1n ? 0x03 : 0x02;
  compressed.set(toBytes32(x), 1);
  return secp256k1.ProjectivePoint.fromHex(compressed).toRawBytes(false);
}

/**
 * The ElligatorSwift encoding of a public key (33 or 65 bytes). `random` supplies the 32-byte
 * candidates for u and the case byte; tests pass a deterministic one.
 */
export function ellswiftEncode(publicKey: Uint8Array, random: (n: number) => Uint8Array): Uint8Array {
  const point = secp256k1.ProjectivePoint.fromHex(publicKey).toAffine();
  const yOdd = (point.y & 1n) === 1n;
  for (let attempt = 0; attempt < 1024; attempt++) {
    const bytes = random(33);
    const u = mod(toBigInt(bytes.subarray(0, 32)));
    if (u === 0n) continue;
    let t = xswiftecInv(point.x, u, bytes[32] & 7);
    if (t === null || t === 0n) continue;
    if (((t & 1n) === 1n) !== yOdd) t = mod(-t);
    const out = new Uint8Array(64);
    out.set(toBytes32(u), 0);
    out.set(toBytes32(t), 32);
    return out;
  }
  throw new Error('ellswift: no encoding found');
}
