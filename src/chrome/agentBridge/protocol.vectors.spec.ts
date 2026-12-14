/**
 * The wire format is shared with gero-agent (src/protocol.vectors.spec.ts): both run these vectors from the same JSON file.
 * A failure here means one side changed the format; change both or neither.
 */
import { describe, expect, it } from 'vitest';
import vectors from './__fixtures__/protocol.vectors.json';
import {
  deriveMacKey, fromHex, hello, parsePairingCode, readChallenge, readFrame, readReady, readRequestBody, sealFrame, toHex, verifyFrameMac, verifyHandshakeMac,
} from './protocol';

type Dir = 'a2w' | 'w2a';

describe('shared protocol vectors', () => {
  const secret = fromHex(vectors.secretHex);
  const key = deriveMacKey(secret, vectors.pairingId);

  it('derives the key from the code', () => {
    const parsed = parsePairingCode(vectors.code);
    expect(parsed?.pairingId).toBe(vectors.pairingId);
    expect(parsed?.port).toBe(vectors.port);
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

  it('runs the handshake', () => {
    const { challenge, hello: sent, ready } = vectors.handshake;
    const read = readChallenge(challenge)!;
    expect(read).not.toBeNull();
    expect(hello(key, read, sent.s, sent.nonce)).toEqual(sent);
    expect(readReady(ready)).toEqual(ready);
    expect(verifyHandshakeMac(key, 'b', vectors.pairingId, challenge.nonce, sent.s, sent.nonce, ready.mac)).toBe(true);
  });
});
