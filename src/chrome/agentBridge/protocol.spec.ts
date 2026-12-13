import { describe, expect, it } from 'vitest';
import {
  deriveMacKey,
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
    const code = pairingCode('0a0b0c0d', secret);
    expect(code).toMatch(/^0a0b0c0d\.[a-z2-7]{26}$/);
    const [id, rest] = code.split('.');
    expect(parsePairingCode(` ${id.toUpperCase()}.${rest.toUpperCase().replace(/(.{5})/g, '$1-')} `)?.secret).toEqual(secret);
    expect(parsePairingCode('0a0b0c0d.abc')).toBeNull();
    expect(parsePairingCode('nothex12.' + toBase32(secret))).toBeNull();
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
