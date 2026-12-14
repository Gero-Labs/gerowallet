import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  deriveMacKey,
  handshakeMac,
  hello,
  readChallenge,
  readReady,
  verifyHandshakeMac,
  equalBytes,
  fromBase32,
  pairingCode,
  parsePairingCode,
  readFrame,
  readRequestBody,
  sealFrame,
  toBase32,
  verifyFrameMac,
} from './protocol';

const SESSION = 'a'.repeat(32);
const secret = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
const key = deriveMacKey(secret, '0a0b0c0d');

describe('agent protocol', () => {
  it('round-trips base32 and the pairing code, forgiving case and separators', () => {
    expect(fromBase32(toBase32(secret))).toEqual(secret);
    const code = pairingCode(51234, '0a0b0c0d', secret);
    expect(code).toMatch(/^gero1:51234:0a0b0c0d:[a-z2-7]{26}$/);
    const rest = code.split(':')[3];
    expect(parsePairingCode(` GERO1:51234:0A0B0C0D:${rest.toUpperCase().replace(/(.{5})/g, '$1-')} `)).toEqual({ port: 51234, pairingId: '0a0b0c0d', secret });
    expect(parsePairingCode('gero1:51234:0a0b0c0d:abc')).toBeNull();
    expect(parsePairingCode(`gero1:51234:nothex12:${rest}`)).toBeNull();
    expect(parsePairingCode(`gero1:8080:0a0b0c0d:${rest}`)).toBeNull();
    expect(parsePairingCode(`gero2:51234:0a0b0c0d:${rest}`)).toBeNull();
    expect(parsePairingCode(`0a0b0c0d.${rest}`)).toBeNull();
  });

  it('proves the pairing both ways over both nonces', () => {
    const nonceB = 'b'.repeat(64);
    const nonceW = 'c'.repeat(64);
    const challenge = readChallenge({ v: 1, t: 'challenge', p: '0a0b0c0d', nonce: nonceB, bv: '0.2.0' })!;
    expect(challenge).not.toBeNull();
    const sent = hello(key, challenge, SESSION, nonceW);
    expect(verifyHandshakeMac(key, 'w', '0a0b0c0d', nonceB, SESSION, nonceW, sent.mac)).toBe(true);
    // The worker's proof is not the bridge's, and neither holds for another nonce or key.
    expect(verifyHandshakeMac(key, 'b', '0a0b0c0d', nonceB, SESSION, nonceW, sent.mac)).toBe(false);
    expect(verifyHandshakeMac(key, 'w', '0a0b0c0d', 'd'.repeat(64), SESSION, nonceW, sent.mac)).toBe(false);
    expect(verifyHandshakeMac(deriveMacKey(secret, '0a0b0c0e'), 'w', '0a0b0c0d', nonceB, SESSION, nonceW, sent.mac)).toBe(false);
    const ready = readReady({ v: 1, t: 'ready', mac: handshakeMac(key, 'b', '0a0b0c0d', nonceB, SESSION, nonceW) })!;
    expect(verifyHandshakeMac(key, 'b', '0a0b0c0d', nonceB, SESSION, nonceW, ready.mac)).toBe(true);
  });

  it('reads only exact handshake messages', () => {
    const good = { v: 1, t: 'challenge', p: '0a0b0c0d', nonce: 'b'.repeat(64), bv: '0.2.0' };
    expect(readChallenge(good)).not.toBeNull();
    expect(readChallenge({ ...good, extra: 1 })).toBeNull();
    expect(readChallenge({ ...good, nonce: 'b'.repeat(63) })).toBeNull();
    expect(readChallenge({ ...good, bv: 'latest' })).toBeNull();
    expect(readReady({ v: 1, t: 'ready', mac: 'x' })).toBeNull();
    expect(compareVersions('0.1.9', '0.2.0')).toBe(-1);
    expect(compareVersions('0.10.0', '0.2.0')).toBe(1);
    expect(compareVersions('0.2.0', '0.2.0')).toBe(0);
  });

  it('derives a different key per pairing id', () => {
    expect(equalBytes(key, deriveMacKey(secret, '0a0b0c0e'))).toBe(false);
  });

  it('accepts a sealed request and refuses any change to it', () => {
    const frame = sealFrame(key, 'a2w', '0a0b0c0d', SESSION, 1, { m: 'get_balance' });
    const read = readFrame(frame);
    expect(read.ok).toBe(true);
    expect(verifyFrameMac(key, 'a2w', frame)).toBe(true);
    expect(verifyFrameMac(key, 'a2w', { ...frame, n: 2 })).toBe(false);
    expect(verifyFrameMac(key, 'a2w', { ...frame, body: '{"m":"list_tokens"}' })).toBe(false);
    expect(verifyFrameMac(key, 'a2w', { ...frame, s: 'b'.repeat(32) })).toBe(false);
  });

  it('never takes a worker answer as a request', () => {
    const answer = sealFrame(key, 'w2a', '0a0b0c0d', SESSION, 1, { ok: true, result: null });
    expect(verifyFrameMac(key, 'a2w', answer)).toBe(false);
  });

  it('refuses malformed, oversized and extra-field frames', () => {
    const frame = sealFrame(key, 'a2w', '0a0b0c0d', SESSION, 1, { m: 'x' });
    expect(readFrame(null)).toEqual({ ok: false, reason: 'MALFORMED' });
    expect(readFrame({ ...frame, v: 2 })).toEqual({ ok: false, reason: 'VERSION' });
    expect(readFrame({ ...frame, n: 0 })).toEqual({ ok: false, reason: 'MALFORMED' });
    expect(readFrame({ ...frame, extra: 1 })).toEqual({ ok: false, reason: 'MALFORMED' });
    expect(readFrame({ ...frame, body: 'x'.repeat(70_000) })).toEqual({ ok: false, reason: 'TOO_LARGE' });
  });

  it('reads a request body', () => {
    expect(readRequestBody('{"m":"list_transactions","a":{"limit":5}}')).toEqual({ m: 'list_transactions', a: { limit: 5 } });
    expect(readRequestBody('[]')).toBeNull();
    expect(readRequestBody('{"m":""}')).toBeNull();
    expect(readRequestBody('not json')).toBeNull();
  });
});
