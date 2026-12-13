/**
 * Wire format between the worker and `gero-agent` (pure, no chrome APIs).
 *
 * The native port carries JSON objects. On every connection the worker first sends a HELLO with a
 * fresh random session id. After that each frame is
 *
 *   { v: 1, p: <pairing id>, s: <session id>, n: <seq>, body: <JSON text>, mac: <hex> }
 *
 * where `mac` = HMAC-SHA256(pairing key, "gero-agent/v1|<dir>|p|s|n|body") and `dir` is `a2w` for
 * the assistant's requests and `w2a` for the worker's answers, so an answer can never be replayed as
 * a request. `body` is carried as text so both sides MAC the exact bytes that were sent. The
 * assistant's `n` must strictly increase within a session; an answer repeats the `n` it answers.
 * A frame from another session (a replay from an earlier connection) never verifies.
 *
 * The pairing key is derived from a 128-bit secret the person copies from Gero into `gero-agent
 * pair`: HKDF-SHA256(secret, salt "gero-agent/v1", info "mac|<pairing id>"). The secret itself is
 * shown once and never stored.
 */
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { AGENT_MAX_FRAME_CHARS, AGENT_PROTOCOL_VERSION } from './config';

const encoder = new TextEncoder();
const DOMAIN = 'gero-agent/v1';

export type FrameDirection = 'a2w' | 'w2a';

/** A frame as it travels, after its shape is checked and before its MAC is. */
export interface AgentFrame {
  v: number;
  p: string;
  s: string;
  n: number;
  body: string;
  mac: string;
}

/** The first message of every connection, from the worker. Carries no secret. */
export interface AgentHello {
  v: number;
  t: 'hello';
  s: string;
}

/** What a request's body says. */
export interface AgentRequestBody {
  m: string;
  a?: unknown;
}

/** What an answer's body says. */
export type AgentResponseBody =
  | { ok: true; result: unknown }
  | { ok: false; code: AgentErrorCode };

export type AgentErrorCode =
  | 'LOCKED'
  | 'NOT_ENABLED'
  | 'NOT_PAIRED'
  | 'NO_WALLET'
  | 'WALLET_NOT_ALLOWED'
  | 'CHAIN_NOT_SUPPORTED'
  | 'NETWORK_NOT_ALLOWED'
  | 'SCOPE_DENIED'
  | 'RATE_LIMITED'
  | 'BAD_REQUEST'
  | 'UNKNOWN_METHOD'
  | 'UNLOCK_PENDING'
  | 'UNLOCK_COOLDOWN'
  | 'INTERNAL';

/** Why a frame was dropped before it reached a handler. Each closes the connection. */
export type FrameRejection = 'MALFORMED' | 'TOO_LARGE' | 'VERSION' | 'SESSION' | 'UNKNOWN_PAIRING' | 'BAD_MAC' | 'REPLAY';

const PAIRING_ID = /^[0-9a-f]{8}$/;
const SESSION_ID = /^[0-9a-f]{32}$/;
const MAC_HEX = /^[0-9a-f]{64}$/;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

// ── bytes ───────────────────────────────────────────────────────────────────

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function fromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/.test(hex)) throw new Error('not hex');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Constant-time comparison of two equal-length byte strings. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** RFC 4648 base32, lower case, no padding. */
export function toBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function fromBase32(text: string): Uint8Array {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of text) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error('not base32');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

// ── pairing code and key ────────────────────────────────────────────────────

export const PAIRING_SECRET_BYTES = 16;

export function isPairingId(value: unknown): value is string {
  return typeof value === 'string' && PAIRING_ID.test(value);
}

export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID.test(value);
}

/** The code the person copies into `gero-agent pair`: `<pairing id>.<base32 secret>`. */
export function pairingCode(pairingId: string, secret: Uint8Array): string {
  return `${pairingId}.${toBase32(secret)}`;
}

/** Reads a pairing code, forgiving case, spaces and dashes in the secret. */
export function parsePairingCode(code: string): { pairingId: string; secret: Uint8Array } | null {
  const [id, rest, extra] = code.trim().toLowerCase().split('.');
  if (extra !== undefined || !isPairingId(id) || !rest) return null;
  try {
    const secret = fromBase32(rest.replace(/[\s-]/g, ''));
    return secret.length === PAIRING_SECRET_BYTES ? { pairingId: id, secret } : null;
  } catch {
    return null;
  }
}

export function deriveMacKey(secret: Uint8Array, pairingId: string): Uint8Array {
  return hkdf(sha256, secret, encoder.encode(DOMAIN), encoder.encode(`mac|${pairingId}`), 32);
}

// ── frames ──────────────────────────────────────────────────────────────────

export function frameMac(key: Uint8Array, dir: FrameDirection, pairingId: string, session: string, seq: number, body: string): string {
  return toHex(hmac(sha256, key, encoder.encode(`${DOMAIN}|${dir}|${pairingId}|${session}|${seq}|${body}`)));
}

export function hello(session: string): AgentHello {
  return { v: AGENT_PROTOCOL_VERSION, t: 'hello', s: session };
}

/** Checks a received value's shape. Says nothing yet about who sent it. */
export function readFrame(raw: unknown): { ok: true; frame: AgentFrame } | { ok: false; reason: FrameRejection } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'MALFORMED' };
  const value = raw as Partial<Record<keyof AgentFrame, unknown>>;
  if (typeof value.body === 'string' && value.body.length > AGENT_MAX_FRAME_CHARS) return { ok: false, reason: 'TOO_LARGE' };
  if (value.v !== AGENT_PROTOCOL_VERSION) return { ok: false, reason: 'VERSION' };
  if (!isPairingId(value.p) || !isSessionId(value.s)) return { ok: false, reason: 'MALFORMED' };
  if (typeof value.n !== 'number' || !Number.isSafeInteger(value.n) || value.n < 1) return { ok: false, reason: 'MALFORMED' };
  if (typeof value.body !== 'string' || typeof value.mac !== 'string' || !MAC_HEX.test(value.mac)) return { ok: false, reason: 'MALFORMED' };
  const keys = Object.keys(value);
  if (keys.length !== 6) return { ok: false, reason: 'MALFORMED' };
  return { ok: true, frame: { v: value.v, p: value.p, s: value.s, n: value.n, body: value.body, mac: value.mac } };
}

export function verifyFrameMac(key: Uint8Array, dir: FrameDirection, frame: AgentFrame): boolean {
  const expected = fromHex(frameMac(key, dir, frame.p, frame.s, frame.n, frame.body));
  return equalBytes(expected, fromHex(frame.mac));
}

/** Reads a verified request's body. */
export function readRequestBody(body: string): AgentRequestBody | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const { m, a } = parsed as { m?: unknown; a?: unknown };
  if (typeof m !== 'string' || m.length === 0 || m.length > 64) return null;
  return a === undefined ? { m } : { m, a };
}

/** Builds a MAC'd frame. The worker answers with `w2a`; tests and the helper send `a2w`. */
export function sealFrame(key: Uint8Array, dir: FrameDirection, pairingId: string, session: string, seq: number, body: unknown): AgentFrame {
  const text = JSON.stringify(body);
  return { v: AGENT_PROTOCOL_VERSION, p: pairingId, s: session, n: seq, body: text, mac: frameMac(key, dir, pairingId, session, seq, text) };
}
