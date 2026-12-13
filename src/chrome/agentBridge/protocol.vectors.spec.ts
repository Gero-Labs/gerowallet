/**
 * The wire format is shared with gero-agent (src/protocol.vectors.spec.ts): both run these vectors from the same JSON file.
 * A failure here means one side changed the format; change both or neither.
 */
import { describe, expect, it } from 'vitest';
import vectors from './__fixtures__/protocol.vectors.json';
import { deriveMacKey, fromHex, parsePairingCode, readFrame, readRequestBody, sealFrame, toHex, verifyFrameMac } from './protocol';

type Dir = 'a2w' | 'w2a';

describe('shared protocol vectors', () => {
  const secret = fromHex(vectors.secretHex);
  const key = deriveMacKey(secret, vectors.pairingId);

  it('derives the key from the code', () => {
    const parsed = parsePairingCode(vectors.code);
    expect(parsed?.pairingId).toBe(vectors.pairingId);
    expect(toHex(parsed!.secret)).toBe(vectors.secretHex);
    expect(toHex(key)).toBe(vectors.keyHex);
  });

  it.each(vectors.frames)('seals and verifies $dir frame $n', ({ dir, n, body, frame }) => {
    expect(sealFrame(key, dir as Dir, vectors.pairingId, vectors.session, n, body)).toEqual(frame);
    const read = readFrame(frame);
    expect(read.ok).toBe(true);
    expect(verifyFrameMac(key, dir as Dir, frame)).toBe(true);
    expect(verifyFrameMac(key, (dir === 'a2w' ? 'w2a' : 'a2w') as Dir, frame)).toBe(false);
    if (dir === 'a2w') expect(readRequestBody(frame.body)).toEqual(body);
  });
});
