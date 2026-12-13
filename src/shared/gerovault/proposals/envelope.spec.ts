// Review finding P1: what gero-sync stores for a vault room is an envelope. The vault id, manifest
// hash, device ids and recipients are inside it, under a key the room token does not give.
import { describe, expect, it } from 'vitest';
import { encodeCanonicalCbor } from '../canonicalCbor';
import { bytesToHex } from '../cbor';
import { MAX_ENVELOPE_BYTES, MAX_FRAME_BYTES } from './constants';
import { ENVELOPE_VERSION, envelopeKeyOfManifestHash, openEnvelope, sealEnvelope } from './envelope';
import { roomOfManifestHash } from './room';

const MANIFEST_HASH = 'a7'.repeat(32);
const KEY = envelopeKeyOfManifestHash(MANIFEST_HASH);
const ROOM = roomOfManifestHash(MANIFEST_HASH);
const NONCE = new Uint8Array(24).fill(9);
const frame = (fill: number, length = 300) => new Uint8Array(length).fill(fill);
const contains = (hay: Uint8Array, needle: Uint8Array): boolean => bytesToHex(hay).includes(bytesToHex(needle));

describe('the frame envelope', () => {
  it('round-trips a frame for its room and hides every byte of it', () => {
    const inner = Uint8Array.from([...new TextEncoder().encode('vaultId-manifestHash-deviceId'), ...frame(7, 64)]);
    const sealed = sealEnvelope(inner, KEY, ROOM.roomId, NONCE);
    expect(contains(sealed, new TextEncoder().encode('vaultId'))).toBe(false);
    expect(contains(sealed, frame(7, 32))).toBe(false);
    const opened = openEnvelope(sealed, KEY, ROOM.roomId);
    expect(opened.ok && bytesToHex(opened.value)).toBe(bytesToHex(inner));
  });

  it('uses a key the room token does not give', () => {
    expect(KEY).not.toBe(ROOM.roomToken);
    expect(envelopeKeyOfManifestHash('a8'.repeat(32))).not.toBe(KEY);
  });

  it('refuses an envelope for another room, under another key, changed, or not canonical', () => {
    const sealed = sealEnvelope(frame(1), KEY, ROOM.roomId, NONCE);
    expect(openEnvelope(sealed, KEY, roomOfManifestHash('a8'.repeat(32)).roomId)).toEqual({ ok: false, code: 'DECRYPT_FAILED', detail: 'envelope' });
    expect(openEnvelope(sealed, envelopeKeyOfManifestHash('a8'.repeat(32)), ROOM.roomId)).toEqual({ ok: false, code: 'DECRYPT_FAILED', detail: 'envelope' });
    const flipped = Uint8Array.from(sealed);
    flipped[flipped.length - 1] ^= 1;
    expect(openEnvelope(flipped, KEY, ROOM.roomId)).toMatchObject({ ok: false, code: 'DECRYPT_FAILED' });
    // A version-1 frame posted without its envelope, another version, or extra fields: not an envelope.
    expect(openEnvelope(frame(2), KEY, ROOM.roomId)).toMatchObject({ ok: false, code: 'BAD_FRAME' });
    expect(openEnvelope(encodeCanonicalCbor({ v: ENVELOPE_VERSION + 1, n: NONCE, ct: frame(3, 40) }), KEY, ROOM.roomId)).toMatchObject({ ok: false, code: 'BAD_FRAME' });
    expect(openEnvelope(encodeCanonicalCbor({ v: ENVELOPE_VERSION, n: NONCE, ct: frame(3, 40), x: 1 }), KEY, ROOM.roomId)).toMatchObject({ ok: false, code: 'BAD_FRAME' });
  });

  it('keeps the largest frame within what gero-sync takes as one item', () => {
    const sealed = sealEnvelope(frame(4, MAX_FRAME_BYTES), KEY, ROOM.roomId, NONCE);
    expect(sealed.length).toBeLessThanOrEqual(MAX_ENVELOPE_BYTES);
    expect(() => sealEnvelope(frame(4, MAX_FRAME_BYTES + 1), KEY, ROOM.roomId, NONCE)).toThrow(TypeError);
  });
});
