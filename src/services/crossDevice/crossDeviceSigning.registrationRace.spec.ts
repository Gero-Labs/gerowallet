import { describe, it, expect, vi, beforeEach } from 'vitest';

// Signing the envelope is asynchronous, and the relay's answer about this session can
// change while it runs. Here the test decides when a signature finishes.
const signing = vi.hoisted(() => ({ waiting: [] as Array<() => void>, started: 0 }));
vi.mock('./envelope', () => ({
  signMessage: (msg: Record<string, unknown>) => new Promise((resolve) => {
    signing.started += 1;
    signing.waiting.push(() => resolve({ ...msg, sig: 'sig' }));
  }),
  verifyMessage: async () => true,
}));

import { createCrossDeviceSigning } from './crossDeviceSigning.service';
import { createRelayRegistration, type RelayRegistration } from './relayRegistration';
import type { CrossDeviceMessage, DeviceRegisterAck } from './protocol';

const SELF = 'self-device';
const PHONE = 'phone-device';
const ack = (fields: Partial<DeviceRegisterAck>): DeviceRegisterAck => ({ type: 'DEVICE_REGISTER_ACK', deviceId: SELF, ...fields });
const REGISTERED = ack({ proofStatus: 'verified', sessionStatus: 'verified', registered: true });
const NEEDS_PROOF = ack({ proofStatus: 'absent', sessionStatus: 'verified', registered: false });

/** Let every promise that can settle do so. */
const settle = () => new Promise((r) => setTimeout(r, 0));
/** Finish the signature that is in progress. */
async function finishSigning(): Promise<void> {
  const next = signing.waiting.shift();
  if (!next) throw new Error('no signature in progress');
  next();
  await settle();
}

function setup(initial: RelayRegistration, extra: { registrationWaitMs?: number } = {}) {
  const registration = createRelayRegistration();
  if (initial === 'pending') registration.onRegisterSent();
  else if (initial === 'registered') registration.onAck(REGISTERED);
  expect(registration.status()).toBe(initial);
  const sent: CrossDeviceMessage[] = [];
  const stalled = vi.fn();
  let n = 0;
  const service = createCrossDeviceSigning({
    transport: { send: (m) => { sent.push(m); }, onMessage: () => () => undefined },
    identity: { deviceId: SELF, privKeyHex: '00' },
    resolvePubKey: async () => null,
    now: () => 1000,
    newId: () => `id-${n++}`,
    registration,
    onRegistrationStalled: stalled,
    ...extra,
  });
  return { registration, sent, stalled, service };
}

beforeEach(() => { signing.waiting.length = 0; signing.started = 0; });

describe('SIGN_REQUEST: the registration is checked again right before the frame is sent', () => {
  it('rejects a replacement socket during signing when the previous socket was registered', async () => {
    const { registration, sent, service } = setup('registered');
    const decision = service.requestSignature({ unsignedCbor: '84a4', to: PHONE, ttlMs: 60 });
    await settle();
    expect(signing.started).toBe(1);
    registration.reset();
    await finishSigning();
    expect.soft(sent.map(m => m.type)).toEqual([]);
    expect(await decision).toMatchObject({ decision: 'rejected', reason: 'not_registered' });
    service.dispose();
  });

  it('a restricted DEVICES that arrives while the envelope is signed stops the frame', async () => {
    const { registration, sent, service } = setup('registered');
    const decision = service.requestSignature({ unsignedCbor: '84a4', to: PHONE, ttlMs: 60_000 });
    await settle();
    expect(signing.started).toBe(1); // the first check passed: signing is in progress
    registration.onDevices(true);
    await finishSigning();
    await expect(decision).resolves.toEqual({ decision: 'rejected', reason: 'not_registered' });
    expect(sent).toEqual([]);
    service.dispose();
  });

  it('a refused ack that arrives while the envelope is signed stops the frame, with its reason', async () => {
    const { registration, sent, service } = setup('registered');
    const decision = service.requestSignature({ unsignedCbor: '84a4', to: PHONE, ttlMs: 60_000 });
    await settle();
    registration.onRegisterSent(); // a re-SUBSCRIBE: the session registers again
    registration.onAck(NEEDS_PROOF);
    await finishSigning();
    await expect(decision).resolves.toEqual({ decision: 'rejected', reason: 'needs_proof' });
    expect(sent).toEqual([]);
    service.dispose();
  });

  it('a re-SUBSCRIBE while the envelope is signed: waits for the new ack, then sends a freshly signed request', async () => {
    const { registration, sent, service } = setup('registered');
    const decision = service.requestSignature({ unsignedCbor: '84a4', to: PHONE, ttlMs: 50 });
    await settle();
    registration.onRegisterSent(); // the relay session is unverified again until its ack
    await finishSigning();
    expect(sent).toEqual([]); // the envelope signed for the old session is not sent
    registration.onAck(REGISTERED);
    await settle();
    expect(signing.started).toBe(2);
    await finishSigning();
    expect(sent.map((m) => m.type)).toEqual(['SIGN_REQUEST']);
    expect((await decision).reason).toBe('expired'); // nobody answers here; the one frame did go out
    service.dispose();
  });

  it('a re-SUBSCRIBE while the envelope is signed, and the new ack refuses: nothing is sent', async () => {
    const { registration, sent, service } = setup('registered');
    const decision = service.requestSignature({ unsignedCbor: '84a4', to: PHONE, ttlMs: 60_000 });
    await settle();
    registration.onRegisterSent();
    await finishSigning();
    registration.onAck(NEEDS_PROOF);
    await expect(decision).resolves.toEqual({ decision: 'rejected', reason: 'needs_proof' });
    expect(sent).toEqual([]);
    expect(signing.started).toBe(1);
    service.dispose();
  });

  // The first check saw a registered socket, so this relay reports registration. A new
  // socket that has said nothing yet is then "not answered", not "a relay that never reports".
  it('a new socket while the envelope is signed, already registered again: the frame goes out', async () => {
    const { registration, sent, service } = setup('registered');
    const decision = service.requestSignature({ unsignedCbor: '84a4', to: PHONE, ttlMs: 50 });
    await settle();
    registration.reset();
    registration.onRegisterSent();
    registration.onAck(REGISTERED);
    await finishSigning();
    expect(sent.map((m) => m.type)).toEqual(['SIGN_REQUEST']);
    expect((await decision).reason).toBe('expired'); // nobody answers here; the frame did go out
    service.dispose();
  });

  it('a new socket while the envelope is signed, registering: waits for its ack, then sends a fresh request', async () => {
    const { registration, sent, service } = setup('registered');
    const decision = service.requestSignature({ unsignedCbor: '84a4', to: PHONE, ttlMs: 50 });
    await settle();
    registration.reset();
    registration.onRegisterSent(); // the relay challenged the new socket; its ack is out
    await finishSigning();
    expect(sent).toEqual([]);
    registration.onAck(REGISTERED);
    await settle();
    await finishSigning();
    expect(signing.started).toBe(2);
    expect(sent.map((m) => m.type)).toEqual(['SIGN_REQUEST']);
    expect((await decision).reason).toBe('expired');
    service.dispose();
  });

  it('a new socket while the envelope is signed, and the new socket is refused: nothing is sent', async () => {
    const { registration, sent, service } = setup('registered');
    const decision = service.requestSignature({ unsignedCbor: '84a4', to: PHONE, ttlMs: 60_000 });
    await settle();
    registration.reset();
    registration.onRegisterSent();
    registration.onAck(NEEDS_PROOF);
    await finishSigning();
    await expect(decision).resolves.toEqual({ decision: 'rejected', reason: 'needs_proof' });
    expect(sent).toEqual([]);
    service.dispose();
  });

  it('a relay that never reports registration: a new socket while the envelope is signed changes nothing', async () => {
    const { registration, sent, service } = setup('unknown');
    const decision = service.requestSignature({ unsignedCbor: '84a4', to: PHONE, ttlMs: 50 });
    await settle();
    registration.reset(); // a reconnect on today's relay
    await finishSigning();
    expect(sent.map((m) => m.type)).toEqual(['SIGN_REQUEST']);
    expect((await decision).reason).toBe('expired');
    service.dispose();
  });

  it('dispose() while the envelope is signed sends nothing', async () => {
    const { sent, service } = setup('registered');
    const decision = service.requestSignature({ unsignedCbor: '84a4', to: PHONE, ttlMs: 60_000 });
    await settle();
    service.dispose();
    await finishSigning();
    await expect(decision).resolves.toEqual({ decision: 'rejected', reason: 'disposed' });
    expect(sent).toEqual([]);
  });
});

describe('SIGN_REQUEST: a wait that began on another socket says nothing about this one', () => {
  it('a new socket while waiting for the ack does not release the request', async () => {
    const { registration, sent, stalled, service } = setup('pending', { registrationWaitMs: 5_000 });
    const decision = service.requestSignature({ unsignedCbor: '84a4', to: PHONE, ttlMs: 60_000 });
    await settle();
    registration.reset(); // the old socket's ack will never come
    await expect(decision).resolves.toEqual({ decision: 'rejected', reason: 'not_registered' });
    expect(signing.started).toBe(0);
    expect(sent).toEqual([]);
    // The new socket registers by itself when the relay challenges it: nothing to ask for.
    expect(stalled).not.toHaveBeenCalled();
    service.dispose();
  });

  it('the next request is judged by the new socket alone', async () => {
    const { registration, sent, service } = setup('pending', { registrationWaitMs: 5_000 });
    const first = service.requestSignature({ unsignedCbor: '84a4', to: PHONE, ttlMs: 60_000 });
    await settle();
    registration.reset();
    await first;
    registration.onRegisterSent();
    registration.onAck(REGISTERED);
    const second = service.requestSignature({ unsignedCbor: '84a4', to: PHONE, ttlMs: 50 });
    await settle();
    await finishSigning();
    expect(sent.map((m) => m.type)).toEqual(['SIGN_REQUEST']);
    expect((await second).reason).toBe('expired');
    service.dispose();
  });
});

describe('PAIR_ACK follows the same rule', () => {
  it('a restricted DEVICES that arrives while the ack is signed stops it', async () => {
    const { registration, sent, service } = setup('registered');
    const done = service.sendPairAck(PHONE, 'nonce');
    await settle();
    expect(signing.started).toBe(1);
    registration.onDevices(true);
    await finishSigning();
    await done;
    expect(sent).toEqual([]);
    service.dispose();
  });

  it('a new socket while waiting for the registration ack does not release it', async () => {
    const { registration, sent, service } = setup('pending', { registrationWaitMs: 5_000 });
    const done = service.sendPairAck(PHONE, 'nonce');
    await settle();
    registration.reset();
    await done;
    expect(signing.started).toBe(0);
    expect(sent).toEqual([]);
    service.dispose();
  });

  it('a re-SUBSCRIBE while it is signed: waits for the new ack, then sends', async () => {
    const { registration, sent, service } = setup('registered');
    const done = service.sendPairAck(PHONE, 'nonce');
    await settle();
    registration.onRegisterSent();
    await finishSigning();
    expect(sent).toEqual([]);
    registration.onAck(REGISTERED);
    await settle();
    await finishSigning();
    await done;
    expect(sent.map((m) => m.type)).toEqual(['PAIR_ACK']);
    service.dispose();
  });

  it('a new socket while it is signed, on a relay that reported the old one: not sent', async () => {
    const { registration, sent, service } = setup('registered');
    const done = service.sendPairAck(PHONE, 'nonce');
    await settle();
    expect(signing.started).toBe(1);
    registration.reset();
    await finishSigning();
    await done;
    expect(sent).toEqual([]);
    service.dispose();
  });

  it('a relay that never reports registration: a new socket while it is signed changes nothing', async () => {
    const { registration, sent, service } = setup('unknown');
    const done = service.sendPairAck(PHONE, 'nonce');
    await settle();
    registration.reset();
    await finishSigning();
    await done;
    expect(sent.map((m) => m.type)).toEqual(['PAIR_ACK']);
    service.dispose();
  });

  it('a relay that never reports registration: sent as before', async () => {
    const { sent, service } = setup('unknown');
    const done = service.sendPairAck(PHONE, 'nonce');
    await settle();
    await finishSigning();
    await done;
    expect(sent.map((m) => m.type)).toEqual(['PAIR_ACK']);
    service.dispose();
  });
});
