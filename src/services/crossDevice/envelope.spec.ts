import { describe, it, expect } from 'vitest';
import { buildSubject, blake2b256Hex, signMessage, verifyMessage } from './envelope';
import { generateDeviceKeypair } from './deviceIdentity';
import type { SignRequest, SignResponse, PairConfirm, PairAck, SignOrigin } from './protocol';

const kp = generateDeviceKeypair((n) => new Uint8Array(n).fill(3));
const otherKp = generateDeviceKeypair((n) => new Uint8Array(n).fill(4));

const req: Omit<SignRequest, 'sig'> = {
  type: 'SIGN_REQUEST',
  reqId: 'req-1',
  nonce: 'n1',
  from: 'dev1',
  stakeAddress: 'stake1xyz',
  unsignedCbor: '84a4',
  intent: 'Swap 10 ADA for MIN',
  expiresAt: 1000,
};

const resApproved: Omit<SignResponse, 'sig'> = {
  type: 'SIGN_RESPONSE',
  reqId: 'req-1',
  nonce: 'n2',
  deviceId: 'dev2',
  decision: 'approved',
  witnessSetCbor: 'a100',
};

// CONFORMANCE VECTORS — the iOS approver must reproduce these exact strings +
// hashes byte-for-byte. blake2b-256 of raw CBOR bytes; pipe-joined subject.
const HASH_84A4 = '95206ecbc3a90dd4117931c4a7802e99ec301fb896734b0b721d40177602fc50';
const HASH_A100 = 'a04d341ee1aea805c0a3d888b0d7135f99f067c0ed74e64de80aefefedc6ff26';

describe('blake2b256Hex', () => {
  it('matches the blake2b-256 vector for the CBOR bytes', () => {
    expect(blake2b256Hex(new Uint8Array([0x84, 0xa4]))).toBe(HASH_84A4);
  });
});

describe('buildSubject (cross-client conformance vectors)', () => {
  it('SIGN_REQUEST subject is the exact pipe-joined string', () => {
    expect(buildSubject(req)).toBe(
      `gero-xdev/v1|SIGN_REQUEST|req-1|n1|dev1|stake1xyz|1000|${HASH_84A4}`,
    );
  });

  it('SIGN_REQUEST omits intent from the subject and uses empty for missing stakeAddress', () => {
    const noStake = buildSubject({ ...req, stakeAddress: undefined, intent: 'ignored' });
    expect(noStake).toBe(`gero-xdev/v1|SIGN_REQUEST|req-1|n1|dev1||1000|${HASH_84A4}`);
  });

  it('approved SIGN_RESPONSE subject hashes the witness', () => {
    expect(buildSubject(resApproved)).toBe(
      `gero-xdev/v1|SIGN_RESPONSE|req-1|n2|dev2|approved|${HASH_A100}`,
    );
  });

  it('rejected SIGN_RESPONSE subject has an empty witness-hash slot', () => {
    const rejected: Omit<SignResponse, 'sig'> = {
      type: 'SIGN_RESPONSE',
      reqId: 'req-1',
      nonce: 'n2',
      deviceId: 'dev2',
      decision: 'rejected',
    };
    expect(buildSubject(rejected)).toBe('gero-xdev/v1|SIGN_RESPONSE|req-1|n2|dev2|rejected|');
  });
});

// QR pairing (PAIR_CONFIRM). `to` is INSIDE the subject (binds the scanned desktop),
// unlike SIGN_*. The iOS scanner must reproduce this exact pipe-joined string.
const pairProof = { coseSign1: 'a0', coseKey: 'a1', stakeAddress: 'stake1uxyz' };
const pair: Omit<PairConfirm, 'sig'> = {
  type: 'PAIR_CONFIRM',
  from: 'ios-abc',
  pubKey: 'deadbeef',
  to: 'ext-123',
  nonce: 'nonce1',
  stakeAddress: 'stake1uxyz',
  proof: pairProof,
  label: "Adam's iPhone",
  platform: 'ios',
  hasSigningKey: true,
};

describe('buildSubject PAIR_CONFIRM (cross-client conformance vector)', () => {
  it('binds from|pubKey|to|nonce|stakeAddress in that exact order', () => {
    expect(buildSubject(pair)).toBe(
      'gero-xdev/v1|PAIR_CONFIRM|ios-abc|deadbeef|ext-123|nonce1|stake1uxyz',
    );
  });

  it('excludes advisory fields (proof/label/platform/hasSigningKey) from the subject', () => {
    const stripped = buildSubject({
      ...pair,
      proof: { coseSign1: 'ff', coseKey: 'ff', stakeAddress: 'stake1uxyz' },
      label: 'different label',
      platform: 'android',
      hasSigningKey: false,
    });
    expect(stripped).toBe('gero-xdev/v1|PAIR_CONFIRM|ios-abc|deadbeef|ext-123|nonce1|stake1uxyz');
  });
});

describe('signMessage / verifyMessage PAIR_CONFIRM', () => {
  it('round-trips with the matching key', async () => {
    const signed = await signMessage<PairConfirm>(pair, kp.privKeyHex);
    expect(signed.sig).toMatch(/^[0-9a-f]{128}$/);
    expect(await verifyMessage(signed, kp.pubKeyHex)).toBe(true);
  });

  it('re-targeting `to` after signing breaks verify (anti cross-desktop replay)', async () => {
    const signed = await signMessage<PairConfirm>(pair, kp.privKeyHex);
    expect(await verifyMessage({ ...signed, to: 'ext-999' }, kp.pubKeyHex)).toBe(false);
  });

  it('tampering with pubKey or nonce breaks verify', async () => {
    const signed = await signMessage<PairConfirm>(pair, kp.privKeyHex);
    expect(await verifyMessage({ ...signed, pubKey: 'cafe' }, kp.pubKeyHex)).toBe(false);
    expect(await verifyMessage({ ...signed, nonce: 'nonce2' }, kp.pubKeyHex)).toBe(false);
  });
});

// PAIR_ACK (desktop -> phone cosmetic tick). Subject binds from|to|nonce only. The iOS
// listener must reproduce this exact string (goldenPairAckSubjectVector).
const ack: Omit<PairAck, 'sig'> = { type: 'PAIR_ACK', from: 'ext-123', to: 'ios-abc', nonce: 'nonce1' };

describe('buildSubject PAIR_ACK (cross-client conformance vector)', () => {
  it('joins from|to|nonce in that exact order', () => {
    expect(buildSubject(ack)).toBe('gero-xdev/v1|PAIR_ACK|ext-123|ios-abc|nonce1');
  });
});

describe('signMessage / verifyMessage PAIR_ACK', () => {
  it('round-trips with the matching key', async () => {
    const signed = await signMessage<PairAck>(ack, kp.privKeyHex);
    expect(signed.sig).toMatch(/^[0-9a-f]{128}$/);
    expect(await verifyMessage(signed, kp.pubKeyHex)).toBe(true);
  });

  it('tampering with any subject field breaks verify', async () => {
    const signed = await signMessage<PairAck>(ack, kp.privKeyHex);
    expect(await verifyMessage({ ...signed, from: 'ext-999' }, kp.pubKeyHex)).toBe(false);
    expect(await verifyMessage({ ...signed, to: 'ios-999' }, kp.pubKeyHex)).toBe(false);
    expect(await verifyMessage({ ...signed, nonce: 'nonce2' }, kp.pubKeyHex)).toBe(false);
  });
});

describe('signMessage / verifyMessage', () => {
  it('sign then verify with the matching public key returns true', async () => {
    const signed = await signMessage<SignRequest>(req, kp.privKeyHex);
    expect(signed.sig).toMatch(/^[0-9a-f]{128}$/);
    expect(await verifyMessage(signed, kp.pubKeyHex)).toBe(true);
  });

  it('verify with the wrong public key returns false', async () => {
    const signed = await signMessage<SignRequest>(req, kp.privKeyHex);
    expect(await verifyMessage(signed, otherKp.pubKeyHex)).toBe(false);
  });

  it('tampering with a subject field after signing makes verify false', async () => {
    const signed = await signMessage<SignRequest>(req, kp.privKeyHex);
    expect(await verifyMessage({ ...signed, expiresAt: 9999 }, kp.pubKeyHex)).toBe(false);
    expect(await verifyMessage({ ...signed, unsignedCbor: '84a5' }, kp.pubKeyHex)).toBe(false);
  });

  it('returns false for a malformed signature rather than throwing', async () => {
    expect(await verifyMessage({ ...req, sig: 'notavalidsig' }, kp.pubKeyHex)).toBe(false);
  });

  it('response round-trips too', async () => {
    const signed = await signMessage<SignResponse>(resApproved, kp.privKeyHex);
    expect(await verifyMessage(signed, kp.pubKeyHex)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The marked request: a SIGN_REQUEST that says who asked (`origin`), covered by the
// signature under subject version gero-xdev/v2. A request without `origin` is the
// v1 request above, byte for byte. Both phone apps pin these same strings
// (gero-ios CrossDeviceRelayTests, gero-android CrossDeviceRelayTest).
// ---------------------------------------------------------------------------
const origin: SignOrigin = { kind: 'agent', name: 'Claude Desktop', requestId: '3f2a9c71-08bd-4e11-9a57-5d2f6a1b0c44' };
const marked: Omit<SignRequest, 'sig'> = { ...req, origin };
// blake2b-256 of the name's UTF-8 bytes.
const HASH_NAME = '227bfca2b9be020f8f1e0b7349caf41719d6849f6d7bfddd46b3927db8069d36';
// 'Büro-KI 🤖' is 42c3bc726f2d4b4920f09fa496 in UTF-8.
const HASH_NAME_UTF8 = '7646f326e2c76c55ab2ffe599c6dae1dfd2531ff284a15d43f04c40bbd8505c7';
// The key every suite signs the vector with: 32 bytes of 0x03.
const VECTOR_PUBKEY = 'ed4928c628d1c2c6eae90338905995612959273a5c63f93636c14614ac8737d1';
// What the code before the marked request signed for `req` with that key (checked against it).
const SIG_V1 = '24fb8c3765f9d4f1226ea215fa5d751cbb6088d29d543833da4b4dfdc6ca883dac396cc5b6ba54e167de389db937f665253264f905e07ab3a090ed2acc02d703';
const SIG_V2 = 'a0fb3db77a6953ac8eb66347a8ca65f0025f37cf50f8d820d6641e6d027d989d8ba786d8fd77c5be563a87c27b45a022eb643f440d705ca33609881f0a936009';

describe('buildSubject SIGN_REQUEST with an origin (cross-client conformance vectors)', () => {
  it('a request without an origin keeps the v1 subject', () => {
    expect(buildSubject({ ...req })).toBe(`gero-xdev/v1|SIGN_REQUEST|req-1|n1|dev1|stake1xyz|1000|${HASH_84A4}`);
  });

  it('a marked request appends kind, request id and the hash of the name under v2', () => {
    expect(blake2b256Hex(new TextEncoder().encode('Claude Desktop'))).toBe(HASH_NAME);
    expect(buildSubject(marked)).toBe(
      `gero-xdev/v2|SIGN_REQUEST|req-1|n1|dev1|stake1xyz|1000|${HASH_84A4}|agent|3f2a9c71-08bd-4e11-9a57-5d2f6a1b0c44|${HASH_NAME}`,
    );
  });

  it('hashes the UTF-8 bytes of a name outside ASCII', () => {
    expect(buildSubject({ ...req, origin: { ...origin, name: 'Büro-KI 🤖' } })).toBe(
      `gero-xdev/v2|SIGN_REQUEST|req-1|n1|dev1|stake1xyz|1000|${HASH_84A4}|agent|3f2a9c71-08bd-4e11-9a57-5d2f6a1b0c44|${HASH_NAME_UTF8}`,
    );
  });

  it('an empty name (the owner gave none) is hashed like any other', () => {
    expect(buildSubject({ ...req, origin: { ...origin, name: '' } })).toBe(
      `gero-xdev/v2|SIGN_REQUEST|req-1|n1|dev1|stake1xyz|1000|${HASH_84A4}|agent|3f2a9c71-08bd-4e11-9a57-5d2f6a1b0c44|${blake2b256Hex(new Uint8Array(0))}`,
    );
  });

  it('a name with a pipe cannot shift a field: only its hash enters the subject', () => {
    const subject = buildSubject({ ...req, origin: { ...origin, name: 'a|agent|b' } });
    expect(subject.split('|')).toHaveLength(11);
  });

  it('refuses to build a subject for a malformed origin', () => {
    for (const bad of [{ ...origin, kind: 'dapp' }, { ...origin, requestId: 'a|b' }, { ...origin, requestId: '' }, { kind: 'agent', requestId: 'r1' }, null]) {
      expect(() => buildSubject({ ...req, origin: bad as unknown as SignOrigin })).toThrow();
    }
  });
});

describe('signMessage / verifyMessage with an origin', () => {
  it('the vector key is 32 bytes of 0x03', () => {
    expect(kp.pubKeyHex).toBe(VECTOR_PUBKEY);
  });

  it('an unmarked request is signed exactly as before (pinned signature)', async () => {
    expect((await signMessage<SignRequest>(req, kp.privKeyHex)).sig).toBe(SIG_V1);
  });

  it('a marked request verifies, and its signature is the pinned vector', async () => {
    const signed = await signMessage<SignRequest>(marked, kp.privKeyHex);
    expect(signed.sig).toBe(SIG_V2);
    expect(signed.origin).toEqual(origin);
    expect(await verifyMessage(signed, kp.pubKeyHex)).toBe(true);
  });

  it('altering any part of the origin breaks verify', async () => {
    const signed = await signMessage<SignRequest>(marked, kp.privKeyHex);
    expect(await verifyMessage({ ...signed, origin: { ...origin, name: 'Claude Desktop ' } }, kp.pubKeyHex)).toBe(false);
    expect(await verifyMessage({ ...signed, origin: { ...origin, name: '' } }, kp.pubKeyHex)).toBe(false);
    expect(await verifyMessage({ ...signed, origin: { ...origin, requestId: '3f2a9c71-08bd-4e11-9a57-5d2f6a1b0c45' } }, kp.pubKeyHex)).toBe(false);
    expect(await verifyMessage({ ...signed, origin: { ...origin, kind: 'dapp' } as unknown as SignOrigin }, kp.pubKeyHex)).toBe(false);
  });

  it('stripping the origin breaks verify: a marked request never reads as an ordinary one', async () => {
    const { origin: _stripped, ...bare } = await signMessage<SignRequest>(marked, kp.privKeyHex);
    expect(await verifyMessage(bare, kp.pubKeyHex)).toBe(false);
  });

  it('adding an origin to an unmarked request breaks verify', async () => {
    const signed = await signMessage<SignRequest>(req, kp.privKeyHex);
    expect(await verifyMessage({ ...signed, origin }, kp.pubKeyHex)).toBe(false);
  });

  it('a malformed origin is false, never a throw', async () => {
    const signed = await signMessage<SignRequest>(marked, kp.privKeyHex);
    expect(await verifyMessage({ ...signed, origin: {} as unknown as SignOrigin }, kp.pubKeyHex)).toBe(false);
  });
});
