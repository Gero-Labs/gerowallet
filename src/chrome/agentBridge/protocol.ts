/**
 * Wire format between the worker and the Gero bridge (`gero-agent`) (pure, no chrome APIs).
 *
 * The worker dials the bridge at `ws://127.0.0.1:<pairing port>`; the WebSocket carries JSON text.
 * Before any request both sides prove they hold the pairing key, against nonces each chose:
 *
 *   bridge → worker  { v: 1, t: 'challenge', p, nonce: <32 bytes hex>, bv: <bridge version> }
 *   worker → bridge  { v: 1, t: 'hello', s: <session id>, nonce: <32 bytes hex>, mac }
 *                    mac = HMAC-SHA256(key, "gero-agent/v1|hello-w|p|nonceB|s|nonceW")
 *   bridge → worker  { v: 1, t: 'ready', mac }
 *                    mac = HMAC-SHA256(key, "gero-agent/v1|hello-b|p|nonceB|s|nonceW")
 *
 * The worker proves first, over the bridge's nonce, so a process squatting the port learns a MAC
 * it cannot use anywhere else; it cannot prove back, so the worker serves it nothing. After that
 * each frame is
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

/** The bridge's first message on a connection. */
export interface AgentChallenge {
  v: number;
  t: 'challenge';
  p: string;
  nonce: string;
  bv: string;
}

/** The worker's answer to a challenge: its session id and its proof. */
export interface AgentHello {
  v: number;
  t: 'hello';
  s: string;
  nonce: string;
  mac: string;
}

/** The bridge's proof; after it, frames flow. */
export interface AgentReady {
  v: number;
  t: 'ready';
  mac: string;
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
  // Proposals (phase 2). An assistant is told that the owner's settings refuse, never which one.
  | 'NOT_AVAILABLE'
  | 'WALLET_NOT_SUPPORTED'
  | 'BAD_RECIPIENT'
  | 'AMOUNT_TOO_SMALL'
  | 'INSUFFICIENT_FUNDS'
  | 'OWNER_LIMIT'
  | 'PROPOSAL_PENDING'
  | 'PROPOSAL_COOLDOWN'
  | 'BUILD_FAILED'
  | 'NO_PROPOSAL'
  | 'INTERNAL';

/** Why a frame was dropped before it reached a handler. Each closes the connection. */
export type FrameRejection = 'MALFORMED' | 'TOO_LARGE' | 'VERSION' | 'SESSION' | 'UNKNOWN_PAIRING' | 'BAD_MAC' | 'REPLAY';

const PAIRING_ID = /^[0-9a-f]{8}$/;
const SESSION_ID = /^[0-9a-f]{32}$/;
const NONCE_HEX = /^[0-9a-f]{64}$/;
const VERSION_TEXT = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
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

/** Ports a pairing may use: the dynamic range, where nothing registered listens by default. */
export const AGENT_PORT_MIN = 49152;
export const AGENT_PORT_MAX = 65535;

export function isAgentPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= AGENT_PORT_MIN && value <= AGENT_PORT_MAX;
}

/** The code the person copies into the bridge: `gero1:<port>:<pairing id>:<base32 secret>`. */
export function pairingCode(port: number, pairingId: string, secret: Uint8Array): string {
  return `gero1:${port}:${pairingId}:${toBase32(secret)}`;
}

/** Reads a pairing code, forgiving case, surrounding space and spaces or dashes in the secret. */
export function parsePairingCode(code: string): { port: number; pairingId: string; secret: Uint8Array } | null {
  const [tag, portText, id, rest, extra] = code.trim().toLowerCase().split(':');
  if (tag !== 'gero1' || extra !== undefined || !isPairingId(id) || !rest || !/^\d{5}$/.test(portText ?? '')) return null;
  const port = Number(portText);
  if (!isAgentPort(port)) return null;
  try {
    const secret = fromBase32(rest.replace(/[\s-]/g, ''));
    return secret.length === PAIRING_SECRET_BYTES ? { port, pairingId: id, secret } : null;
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

// ── handshake ───────────────────────────────────────────────────────────────

export type HandshakeRole = 'w' | 'b';

export function handshakeMac(key: Uint8Array, role: HandshakeRole, pairingId: string, nonceB: string, session: string, nonceW: string): string {
  return toHex(hmac(sha256, key, encoder.encode(`${DOMAIN}|hello-${role}|${pairingId}|${nonceB}|${session}|${nonceW}`)));
}

export function verifyHandshakeMac(key: Uint8Array, role: HandshakeRole, pairingId: string, nonceB: string, session: string, nonceW: string, mac: string): boolean {
  if (!MAC_HEX.test(mac)) return false;
  return equalBytes(fromHex(handshakeMac(key, role, pairingId, nonceB, session, nonceW)), fromHex(mac));
}

function exactKeys(value: object, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every(key => own.includes(key));
}

/** A bridge's challenge, shape only. */
export function readChallenge(raw: unknown): AgentChallenge | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Partial<Record<keyof AgentChallenge, unknown>>;
  if (!exactKeys(value, ['v', 't', 'p', 'nonce', 'bv'])) return null;
  if (value.v !== AGENT_PROTOCOL_VERSION || value.t !== 'challenge' || !isPairingId(value.p)) return null;
  if (typeof value.nonce !== 'string' || !NONCE_HEX.test(value.nonce)) return null;
  if (typeof value.bv !== 'string' || !VERSION_TEXT.test(value.bv)) return null;
  return { v: value.v, t: 'challenge', p: value.p, nonce: value.nonce, bv: value.bv };
}

/** A bridge's proof, shape only. */
export function readReady(raw: unknown): AgentReady | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Partial<Record<keyof AgentReady, unknown>>;
  if (!exactKeys(value, ['v', 't', 'mac'])) return null;
  if (value.v !== AGENT_PROTOCOL_VERSION || value.t !== 'ready' || typeof value.mac !== 'string' || !MAC_HEX.test(value.mac)) return null;
  return { v: value.v, t: 'ready', mac: value.mac };
}

/** The worker's proof for a challenge. */
export function hello(key: Uint8Array, challenge: AgentChallenge, session: string, nonceW: string): AgentHello {
  return { v: AGENT_PROTOCOL_VERSION, t: 'hello', s: session, nonce: nonceW, mac: handshakeMac(key, 'w', challenge.p, challenge.nonce, session, nonceW) };
}

/** Compares `a.b.c` versions; NaN parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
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
