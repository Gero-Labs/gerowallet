import { describe, it, expect, vi } from 'vitest';
import { createCrossDeviceSigning, type SignDecision } from './crossDeviceSigning.service';
import { generateDeviceKeypair, deviceIdFromPubKey } from './deviceIdentity';
import { signMessage, verifyMessage } from './envelope';
import { isPairAck, type CrossDeviceMessage, type SignRequest, type SignResponse, type PairConfirm, type PairAck } from './protocol';
import { createRelayRegistration, type RelayRegistration } from './relayRegistration';

// A shared in-memory bus that fans every published message out to all
// subscribed listeners (simulating gero-sync's fan-out to sibling devices).
function makeBus() {
  const listeners = new Set<(raw: unknown) => void>();
  return {
    publish(msg: CrossDeviceMessage) {
      for (const l of [...listeners]) l(msg);
    },
    makeTransport() {
      return {
        send: (msg: CrossDeviceMessage) => {
          queueMicrotask(() => {
            for (const l of [...listeners]) l(msg);
          });
        },
        onMessage: (cb: (raw: unknown) => void) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
      };
    },
  };
}

const requesterKp = generateDeviceKeypair((n) => new Uint8Array(n).fill(11));
const approverKp = generateDeviceKeypair((n) => new Uint8Array(n).fill(22));
const requesterId = deviceIdFromPubKey(requesterKp.pubKeyHex);
const approverId = deviceIdFromPubKey(approverKp.pubKeyHex);

// Stand-in for the DEVICES-backed registry (in prod, populated from the server snapshot).
const pubKeyRegistry: Record<string, string> = {
  [requesterId]: requesterKp.pubKeyHex,
  [approverId]: approverKp.pubKeyHex,
};

async function makePair(now = () => 1000) {
  const bus = makeBus();
  let counter = 0;
  const newId = () => `id-${counter++}`;

  const requester = createCrossDeviceSigning({
    transport: bus.makeTransport(),
    identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
    resolvePubKey: async (id) => pubKeyRegistry[id] ?? null,
    now,
    newId,
  });

  const approver = createCrossDeviceSigning({
    transport: bus.makeTransport(),
    identity: { deviceId: approverId, privKeyHex: approverKp.privKeyHex },
    resolvePubKey: async (id) => pubKeyRegistry[id] ?? null,
    now,
    newId: () => `res-${counter++}`,
  });

  return { bus, requester, approver };
}

// QR pairing inbound (PAIR_CONFIRM) — the auth boundary before the wallet-proof check.
const phoneKp = generateDeviceKeypair((n) => new Uint8Array(n).fill(44));
const desktopKp = generateDeviceKeypair((n) => new Uint8Array(n).fill(55));
const phoneId = 'ios-phone-uuid';
const desktopId = deviceIdFromPubKey(desktopKp.pubKeyHex);
const flush = () => new Promise((r) => setTimeout(r, 30)); // let ed25519 verifyAsync settle

function makeDesktop() {
  const bus = makeBus();
  const onPairConfirm = vi.fn();
  const desktop = createCrossDeviceSigning({
    transport: bus.makeTransport(),
    identity: { deviceId: desktopId, privKeyHex: desktopKp.privKeyHex },
    resolvePubKey: async () => null, // the phone is NOT in the registry (pairing establishes trust)
    now: () => 1000,
    newId: () => 'x',
    isRequesterTrusted: () => false, // even fully UNtrusted...
    isResponderTrusted: () => false,
    onPairConfirm,
  });
  return { bus, onPairConfirm, desktop };
}

async function signedConfirm(overrides: Partial<Omit<PairConfirm, 'sig'>> = {}): Promise<PairConfirm> {
  const frame: Omit<PairConfirm, 'sig'> = {
    type: 'PAIR_CONFIRM',
    from: phoneId,
    pubKey: phoneKp.pubKeyHex,
    to: desktopId,
    nonce: 'n1',
    stakeAddress: 'stake1uxyz',
    proof: { coseSign1: 'a0', coseKey: 'a1', stakeAddress: 'stake1uxyz' },
    label: 'iPhone',
    platform: 'ios',
    hasSigningKey: true,
    ...overrides,
  };
  return signMessage<PairConfirm>(frame, phoneKp.privKeyHex);
}

describe('PAIR_CONFIRM inbound (QR pairing auth boundary)', () => {
  it('delivers a valid confirm to onPairConfirm — verified via frame.pubKey, UNGATED by trust', async () => {
    const { bus, onPairConfirm, desktop } = makeDesktop();
    bus.publish(await signedConfirm());
    // Wait for the async ed25519 verify itself, not a fixed sleep (CI load).
    await vi.waitFor(() => expect(onPairConfirm).toHaveBeenCalled(), { timeout: 5000, interval: 1 });
    await flush(); // a duplicate delivery would land here
    expect(onPairConfirm).toHaveBeenCalledTimes(1);
    expect(onPairConfirm.mock.calls[0][0]).toMatchObject({ from: phoneId, to: desktopId, nonce: 'n1' });
    desktop.dispose();
  });

  it('drops a confirm whose claimed pubKey did not sign it (frame.pubKey swap)', async () => {
    const { bus, onPairConfirm, desktop } = makeDesktop();
    const frame = await signedConfirm();
    bus.publish({ ...frame, pubKey: approverKp.pubKeyHex }); // claim a different key than what signed
    await flush();
    expect(onPairConfirm).not.toHaveBeenCalled();
    desktop.dispose();
  });

  it('drops a confirm with a tampered subject field (nonce) — sig no longer matches', async () => {
    const { bus, onPairConfirm, desktop } = makeDesktop();
    const frame = await signedConfirm();
    bus.publish({ ...frame, nonce: 'n2' });
    await flush();
    expect(onPairConfirm).not.toHaveBeenCalled();
    desktop.dispose();
  });

  it('drops a confirm addressed to a DIFFERENT desktop (to != self)', async () => {
    const { bus, onPairConfirm, desktop } = makeDesktop();
    bus.publish(await signedConfirm({ to: 'some-other-desktop' }));
    await flush();
    expect(onPairConfirm).not.toHaveBeenCalled();
    desktop.dispose();
  });

  it('ignores our own echoed confirm (from == self)', async () => {
    const { bus, onPairConfirm, desktop } = makeDesktop();
    // A confirm whose `from` is the desktop itself, correctly signed by the desktop key.
    const selfFrame: Omit<PairConfirm, 'sig'> = {
      type: 'PAIR_CONFIRM', from: desktopId, pubKey: desktopKp.pubKeyHex, to: desktopId,
      nonce: 'n1', stakeAddress: 'stake1uxyz',
      proof: { coseSign1: 'a0', coseKey: 'a1', stakeAddress: 'stake1uxyz' },
    };
    bus.publish(await signMessage<PairConfirm>(selfFrame, desktopKp.privKeyHex));
    await flush();
    expect(onPairConfirm).not.toHaveBeenCalled();
    desktop.dispose();
  });

  it('sendPairAck emits a PAIR_ACK signed by the desktop over from|to|nonce', async () => {
    const { bus, desktop } = makeDesktop();
    const captured: PairAck[] = [];
    bus.makeTransport().onMessage((raw) => { if (isPairAck(raw)) captured.push(raw); });
    await desktop.sendPairAck(phoneId, 'nonce1');
    await flush();
    expect(captured).toHaveLength(1);
    // from = desktop's own id (the QR deviceId); phone verifies vs the pinned desktop key.
    expect(captured[0]).toMatchObject({ type: 'PAIR_ACK', from: desktopId, to: phoneId, nonce: 'nonce1' });
    expect(await verifyMessage(captured[0], desktopKp.pubKeyHex)).toBe(true);
    desktop.dispose();
  });
});

describe('crossDeviceSigning happy path', () => {
  it('approver receives a verified request; requester resolves with the witness', async () => {
    const { requester, approver } = await makePair();

    approver.onSignRequest((_req, respond) => {
      void respond({ decision: 'approved', witnessSetCbor: 'a100' });
    });

    const result = await requester.requestSignature({
      unsignedCbor: '84a4',
      intent: 'Swap 10 ADA',
      stakeAddress: 'stake1',
    });

    expect(result.decision).toBe('approved');
    expect(result.witnessSetCbor).toBe('a100');

    requester.dispose();
    approver.dispose();
  });

  it('a request with an origin reaches the approver marked and verified; one without carries no such key', async () => {
    const { requester, approver } = await makePair();
    const seen: SignRequest[] = [];
    approver.onSignRequest((req, respond) => {
      seen.push(req);
      void respond({ decision: 'approved', witnessSetCbor: 'a100' });
    });
    const origin = { kind: 'agent' as const, name: 'Claude Desktop', requestId: 'p-1' };

    expect((await requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', origin })).decision).toBe('approved');
    expect((await requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1' })).decision).toBe('approved');

    expect(seen).toHaveLength(2);
    expect(seen[0].origin).toEqual(origin);
    expect(await verifyMessage(seen[0], requesterKp.pubKeyHex)).toBe(true);
    expect('origin' in seen[1]).toBe(false);
    expect(await verifyMessage(seen[1], requesterKp.pubKeyHex)).toBe(true);

    requester.dispose();
    approver.dispose();
  });

  it('a malformed origin sends nothing and fails as sign_failed', async () => {
    const { bus, requester, approver } = await makePair();
    const sent = vi.fn();
    bus.makeTransport().onMessage(sent);
    const result = await requester.requestSignature({
      unsignedCbor: '84a4', stakeAddress: 'stake1',
      origin: { kind: 'agent', name: 'x', requestId: 'not|an|id' },
    });
    expect(result).toEqual({ decision: 'rejected', reason: 'sign_failed' });
    await flush();
    expect(sent).not.toHaveBeenCalled();
    requester.dispose();
    approver.dispose();
  });

  it('the approver sees the real unsignedCbor, not just the intent', async () => {
    const { requester, approver } = await makePair();
    let seen: SignRequest | null = null;

    approver.onSignRequest((req, respond) => {
      seen = req;
      void respond({ decision: 'approved', witnessSetCbor: 'ab' });
    });

    await requester.requestSignature({
      unsignedCbor: 'deadbeef',
      intent: 'lying intent',
      stakeAddress: 'stake1',
    });

    expect(seen).not.toBeNull();
    expect(seen!.unsignedCbor).toBe('deadbeef');
    requester.dispose();
    approver.dispose();
  });
});

describe('crossDeviceSigning rejection', () => {
  it('a rejected response resolves with the reason and no witness', async () => {
    const { requester, approver } = await makePair();

    approver.onSignRequest((_req, respond) => {
      void respond({ decision: 'rejected', reason: 'user_declined' });
    });

    const result = await requester.requestSignature({
      unsignedCbor: 'cb00',
      intent: 'Swap',
      stakeAddress: 'stake1',
    });

    expect(result.decision).toBe('rejected');
    expect(result.reason).toBe('user_declined');
    expect(result.witnessSetCbor).toBeUndefined();
    requester.dispose();
    approver.dispose();
  });
});

describe('crossDeviceSigning security', () => {
  it('drops an inbound message with an invalid signature (approver never fires)', async () => {
    const { bus, approver } = await makePair();
    const handler = vi.fn();
    approver.onSignRequest(handler);

    const forged: SignRequest = {
      type: 'SIGN_REQUEST',
      reqId: 'forged',
      nonce: 'nf',
      from: requesterId,
      stakeAddress: 'stake1',
      unsignedCbor: 'ev11',
      intent: 'evil',
      expiresAt: 9999999999,
      sig: '00'.repeat(64),
    };
    bus.publish(forged);
    await new Promise((r) => setTimeout(r, 10));
    expect(handler).not.toHaveBeenCalled();
  });

  it('drops an inbound message from an unregistered device (no pubkey)', async () => {
    const { bus, approver } = await makePair();
    const handler = vi.fn();
    approver.onSignRequest(handler);

    const strangerKp = generateDeviceKeypair((n) => new Uint8Array(n).fill(99));
    const signed = await signMessage<SignRequest>(
      {
        type: 'SIGN_REQUEST',
        reqId: 'stranger',
        nonce: 'ns',
        from: 'unknown-device',
        stakeAddress: 'stake1',
        unsignedCbor: 'cb00',
        intent: 'Swap',
        expiresAt: 9999999999,
      },
      strangerKp.privKeyHex,
    );
    bus.publish(signed);
    await new Promise((r) => setTimeout(r, 10));
    expect(handler).not.toHaveBeenCalled();
  });

  it('ignores a response for an unknown reqId (requester stays pending, ttl decides)', async () => {
    const { bus, requester } = await makePair();

    const ghost = await signMessage<SignResponse>(
      {
        type: 'SIGN_RESPONSE',
        reqId: 'never-issued',
        nonce: 'ng',
        deviceId: approverId,
        decision: 'approved',
        witnessSetCbor: 'ab',
      },
      approverKp.privKeyHex,
    );
    bus.publish(ghost);

    const result = await requester.requestSignature({
      unsignedCbor: 'cb00',
      intent: 'Swap',
      stakeAddress: 'stake1',
      ttlMs: 50,
    });
    expect(result.decision).toBe('rejected');
    requester.dispose();
  });
});

describe('crossDeviceSigning ttl', () => {
  it('rejects the requester promise when the ttl elapses with no response', async () => {
    const { requester } = await makePair();

    const result = await requester.requestSignature({
      unsignedCbor: 'cb00',
      intent: 'Swap',
      stakeAddress: 'stake1',
      ttlMs: 30,
    });
    expect(result.decision).toBe('rejected');
    expect(result.reason).toBeDefined();
    requester.dispose();
  });
});

describe('crossDeviceSigning approver replay + expiry', () => {
  it('drops a replayed SIGN_REQUEST (approver surfaces it only once)', async () => {
    const { bus, approver } = await makePair(() => 1000);
    const handler = vi.fn();
    approver.onSignRequest(handler);

    const req = await signMessage<SignRequest>(
      {
        type: 'SIGN_REQUEST',
        reqId: 'r1',
        nonce: 'n1',
        from: requesterId,
        stakeAddress: 'stake1',
        unsignedCbor: '84a4',
        intent: 'Swap',
        expiresAt: 9999999999,
      },
      requesterKp.privKeyHex,
    );
    bus.publish(req);
    // Wait for the first copy to be verified and surfaced, not a fixed sleep (CI load).
    await vi.waitFor(() => expect(handler).toHaveBeenCalled(), { timeout: 5000, interval: 1 });
    bus.publish(req); // exact-bytes replay (relay re-delivery)
    await flush(); // let the replay's verify run; the seen-set must drop it

    expect(handler).toHaveBeenCalledTimes(1);
    approver.dispose();
  });

  it('drops an already-expired SIGN_REQUEST (never surfaces it)', async () => {
    const { bus, approver } = await makePair(() => 1000); // nowSec = 1
    const handler = vi.fn();
    approver.onSignRequest(handler);

    const expired = await signMessage<SignRequest>(
      {
        type: 'SIGN_REQUEST',
        reqId: 'r-exp',
        nonce: 'n-exp',
        from: requesterId,
        stakeAddress: 'stake1',
        unsignedCbor: '84a4',
        intent: 'Swap',
        expiresAt: 0, // already past nowSec=1
      },
      requesterKp.privKeyHex,
    );
    bus.publish(expired);
    await new Promise((r) => setTimeout(r, 10));

    expect(handler).not.toHaveBeenCalled();
    approver.dispose();
  });
});

describe('crossDeviceSigning wake / re-request (WAKE_PENDING)', () => {
  // A transport that captures outgoing SIGN_REQUESTs and does NOT auto-deliver them
  // (simulating an offline target: the relay would return WAKE_PENDING, not deliver).
  // Responses/WAKE_PENDING are injected manually via publish().
  function makeManualBus() {
    const listeners = new Set<(raw: unknown) => void>();
    const sent: SignRequest[] = [];
    return {
      sent,
      publish: (m: unknown) => { for (const l of [...listeners]) l(m); },
      transport: {
        send: (msg: CrossDeviceMessage) => { if (msg.type === 'SIGN_REQUEST') sent.push(msg as SignRequest); },
        onMessage: (cb: (raw: unknown) => void) => { listeners.add(cb); return () => listeners.delete(cb); },
      },
    };
  }

  // requestSignature() signs its SIGN_REQUEST (async ed25519) before sending it,
  // and a re-issue waits for the poll and the registry lookup. A fixed sleep
  // raced both on a loaded CI runner (sent[0] still empty), so wait for the send
  // itself. The 1 ms interval keeps the gap between the send (which starts the
  // ttl) and the next step short.
  const waitForSent = (bus: { sent: SignRequest[] }, count: number) =>
    vi.waitFor(() => { if (bus.sent.length < count) throw new Error(`waiting for SIGN_REQUEST ${count}`); }, { timeout: 5000, interval: 1 });

  it('pauses the ttl on WAKE_PENDING, re-issues a fresh request when the target reconnects', async () => {
    const bus = makeManualBus();
    let approverOnline = false;
    const requester = createCrossDeviceSigning({
      transport: bus.transport,
      identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
      resolvePubKey: async (id) => (id === approverId ? (approverOnline ? approverKp.pubKeyHex : null) : null),
      now: () => 1000,
      newId: (() => { let c = 0; return () => `w-${c++}`; })(),
      wakePollMs: 5,
      wakeWindowMs: 500,
    });

    let settled: SignDecision | null = null;
    const resultP = requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', to: approverId, ttlMs: 200 });
    void resultP.then((d) => { settled = d; });

    await waitForSent(bus, 1);
    expect(bus.sent.length).toBe(1);
    expect(bus.sent[0].to).toBe(approverId);
    const firstReqId = bus.sent[0].reqId;

    // Relay: target offline -> WAKE_PENDING must PAUSE the 200ms ttl.
    bus.publish({ type: 'WAKE_PENDING', reqId: firstReqId, to: approverId });
    await new Promise((r) => setTimeout(r, 300)); // past the original ttl
    expect(settled).toBeNull();            // not rejected: ttl was paused
    expect(bus.sent.length).toBe(1);       // not re-issued: still offline

    // Target reconnects -> poll re-issues a FRESH request.
    approverOnline = true;
    await waitForSent(bus, 2);
    expect(bus.sent.length).toBe(2);
    const secondReqId = bus.sent[1].reqId;
    expect(secondReqId).not.toBe(firstReqId);

    // Approve the fresh request -> requester resolves.
    const res = await signMessage<SignResponse>(
      { type: 'SIGN_RESPONSE', reqId: secondReqId, nonce: 'rn', to: requesterId, deviceId: approverId, decision: 'approved', witnessSetCbor: 'a100' },
      approverKp.privKeyHex,
    );
    bus.publish(res);
    const result = await resultP;
    expect(result.decision).toBe('approved');
    expect(result.witnessSetCbor).toBe('a100');
    requester.dispose();
  });

  it('the request re-issued after a wake carries the same origin, signed afresh', async () => {
    const bus = makeManualBus();
    let approverOnline = false;
    const requester = createCrossDeviceSigning({
      transport: bus.transport,
      identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
      resolvePubKey: async (id) => (id === approverId ? (approverOnline ? approverKp.pubKeyHex : null) : null),
      now: () => 1000,
      newId: (() => { let c = 0; return () => `o-${c++}`; })(),
      wakePollMs: 5,
      wakeWindowMs: 500,
    });
    const origin = { kind: 'agent' as const, name: 'Claude Desktop', requestId: 'p-1' };
    const resultP = requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', to: approverId, ttlMs: 200, origin });

    await waitForSent(bus, 1);
    bus.publish({ type: 'WAKE_PENDING', reqId: bus.sent[0].reqId, to: approverId });
    approverOnline = true;
    await waitForSent(bus, 2);

    for (const frame of bus.sent) {
      expect(frame.origin).toEqual(origin);
      expect(await verifyMessage(frame, requesterKp.pubKeyHex)).toBe(true);
    }
    expect(bus.sent[1].reqId).not.toBe(bus.sent[0].reqId);
    requester.dispose();
    await resultP;
  });

  it('rejects with wake_timeout if the target never reconnects', async () => {
    const bus = makeManualBus();
    const requester = createCrossDeviceSigning({
      transport: bus.transport,
      identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
      resolvePubKey: async () => null, // never comes online
      now: () => 1000,
      newId: (() => { let c = 0; return () => `t-${c++}`; })(),
      wakePollMs: 5,
      wakeWindowMs: 40,
    });

    // The ttl is not under test here: long enough that only the wake path can settle.
    const resultP = requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', to: approverId, ttlMs: 10_000 });
    await waitForSent(bus, 1);
    bus.publish({ type: 'WAKE_PENDING', reqId: bus.sent[0].reqId, to: approverId });

    const result = await resultP;
    expect(result.decision).toBe('rejected');
    expect(result.reason).toBe('wake_timeout');
    requester.dispose();
  });

  // A payment request is open for minutes: its owner may pick the phone up long after the wake.
  it('with `until`, waits for a woken target past the wake window and re-issues when it reconnects', async () => {
    const bus = makeManualBus();
    let approverOnline = false;
    const requester = createCrossDeviceSigning({
      transport: bus.transport,
      identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
      resolvePubKey: async (id) => (id === approverId ? (approverOnline ? approverKp.pubKeyHex : null) : null),
      now: () => 1000,
      newId: (() => { let c = 0; return () => `u-${c++}`; })(),
      wakePollMs: 5,
      wakeWindowMs: 40,
    });
    let settled: SignDecision | null = null;
    const resultP = requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', to: approverId, ttlMs: 10_000, until: 1000 + 5_000 });
    void resultP.then((d) => { settled = d; });
    await waitForSent(bus, 1);
    bus.publish({ type: 'WAKE_PENDING', reqId: bus.sent[0].reqId, to: approverId });
    await new Promise((r) => setTimeout(r, 150)); // far past the 40 ms wake window
    expect(settled).toBeNull();
    approverOnline = true;
    await waitForSent(bus, 2);
    const res = await signMessage<SignResponse>(
      { type: 'SIGN_RESPONSE', reqId: bus.sent[1].reqId, nonce: 'rn', to: requesterId, deviceId: approverId, decision: 'approved', witnessSetCbor: 'a100' },
      approverKp.privKeyHex,
    );
    bus.publish(res);
    expect((await resultP).decision).toBe('approved');
    requester.dispose();
  });

  it('with `until`, gives a woken target up at that time, however long the wake window is', async () => {
    const bus = makeManualBus();
    const requester = createCrossDeviceSigning({
      transport: bus.transport,
      identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
      resolvePubKey: async () => null,
      now: () => 1000,
      newId: (() => { let c = 0; return () => `v-${c++}`; })(),
      wakePollMs: 5,
      wakeWindowMs: 60_000,
    });
    const resultP = requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', to: approverId, ttlMs: 10_000, until: 1000 + 60 });
    await waitForSent(bus, 1);
    bus.publish({ type: 'WAKE_PENDING', reqId: bus.sent[0].reqId, to: approverId });
    const result = await resultP;
    expect(result).toMatchObject({ decision: 'rejected', reason: 'wake_timeout' });
    requester.dispose();
  });

  it('with `until`, no request it sends is valid past that time, and none is sent once it has passed', async () => {
    const bus = makeManualBus();
    const make = () => createCrossDeviceSigning({
      transport: bus.transport,
      identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
      resolvePubKey: async () => null,
      now: () => 1000,
      newId: (() => { let c = 0; return () => `x-${c++}`; })(),
    });
    const requester = make();
    // 180 s to answer, but the request it belongs to ends in 3 s.
    void requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', to: approverId, ttlMs: 180_000, until: 1000 + 3_000 });
    await waitForSent(bus, 1);
    expect(bus.sent[0].expiresAt).toBe(Math.floor(1000 / 1000) + 3);
    requester.dispose();

    const late = make();
    const result = await late.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', to: approverId, ttlMs: 180_000, until: 1000 });
    expect(result).toMatchObject({ decision: 'rejected', reason: 'expired' });
    expect(bus.sent.length).toBe(1);
    late.dispose();
  });

  // The owner has the phone in hand by now: the request goes out the moment the relay's device
  // list shows it, not at the next look.
  it('re-issues as soon as the relay\'s device list shows the woken target, without waiting for the next look', async () => {
    const bus = makeManualBus();
    let approverOnline = false;
    const requester = createCrossDeviceSigning({
      transport: bus.transport,
      identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
      resolvePubKey: async (id) => (id === approverId ? (approverOnline ? approverKp.pubKeyHex : null) : null),
      now: () => 1000,
      newId: (() => { let c = 0; return () => `d-${c++}`; })(),
      wakePollMs: 600_000, // the look that is left is far away: only the device list can do it
      wakeWindowMs: 600_000,
    });
    const resultP = requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', to: approverId, ttlMs: 10_000 });
    await waitForSent(bus, 1);
    bus.publish({ type: 'WAKE_PENDING', reqId: bus.sent[0].reqId, to: approverId });
    // A device list that does not show the target changes nothing.
    bus.publish({ type: 'DEVICES', devices: [] });
    await new Promise((r) => setTimeout(r, 40));
    expect(bus.sent.length).toBe(1);
    // The target registered: the relay says so, and the fresh request leaves at once.
    approverOnline = true;
    bus.publish({ type: 'DEVICES', devices: [] });
    await waitForSent(bus, 2);
    expect(bus.sent[1].reqId).not.toBe(bus.sent[0].reqId);
    // Later device lists send nothing more for a request that is on the target's screen.
    bus.publish({ type: 'DEVICES', devices: [] });
    await new Promise((r) => setTimeout(r, 40));
    expect(bus.sent.length).toBe(2);
    requester.dispose();
    await resultP;
  });

  // What the request was for was decided elsewhere meanwhile: a phone that connects later must
  // not be handed it.
  it('a request that is called back ends as cancelled, and nothing is re-issued when the target reconnects', async () => {
    const bus = makeManualBus();
    let approverOnline = false;
    const requester = createCrossDeviceSigning({
      transport: bus.transport,
      identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
      resolvePubKey: async (id) => (id === approverId ? (approverOnline ? approverKp.pubKeyHex : null) : null),
      now: () => 1000,
      newId: (() => { let c = 0; return () => `c-${c++}`; })(),
      wakePollMs: 5,
      wakeWindowMs: 60_000,
    });
    const call = new AbortController();
    const resultP = requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', to: approverId, ttlMs: 10_000, signal: call.signal });
    await waitForSent(bus, 1);
    bus.publish({ type: 'WAKE_PENDING', reqId: bus.sent[0].reqId, to: approverId });
    call.abort();
    expect(await resultP).toMatchObject({ decision: 'rejected', reason: 'cancelled' });
    approverOnline = true;
    await new Promise((r) => setTimeout(r, 60)); // several polls' worth
    expect(bus.sent.length).toBe(1);

    // Called back before it began: nothing is sent at all.
    const before = new AbortController();
    before.abort();
    expect(await requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', to: approverId, ttlMs: 10_000, signal: before.signal }))
      .toMatchObject({ decision: 'rejected', reason: 'cancelled' });
    await new Promise((r) => setTimeout(r, 30));
    expect(bus.sent.length).toBe(1);
    requester.dispose();
  });

  it('dispose() during a wake-wait stops the poll and resolves disposed', async () => {
    const bus = makeManualBus();
    let online = false;
    const requester = createCrossDeviceSigning({
      transport: bus.transport,
      identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
      resolvePubKey: async (id) => (id === approverId && online ? approverKp.pubKeyHex : null),
      now: () => 1000,
      newId: (() => { let c = 0; return () => `d-${c++}`; })(),
      wakePollMs: 5,
      wakeWindowMs: 1000,
    });
    // The ttl is not under test here: long enough that only the wake path can settle.
    const resultP = requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', to: approverId, ttlMs: 10_000 });
    await waitForSent(bus, 1);
    bus.publish({ type: 'WAKE_PENDING', reqId: bus.sent[0].reqId, to: approverId });
    await new Promise((r) => setTimeout(r, 10)); // now in the wake-wait, polling
    const before = bus.sent.length;

    requester.dispose();
    const result = await resultP;
    expect(result.reason).toBe('disposed');

    // Target coming online AFTER dispose must not trigger a stray re-issue.
    online = true;
    await new Promise((r) => setTimeout(r, 30));
    expect(bus.sent.length).toBe(before);
  });

  it('does not double-issue when the registry lookup is slow (in-flight guard)', async () => {
    const bus = makeManualBus();
    const requester = createCrossDeviceSigning({
      transport: bus.transport,
      identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
      // Slow lookup that returns online: many poll ticks fire during one await.
      resolvePubKey: async (id) => { await new Promise((r) => setTimeout(r, 25)); return id === approverId ? approverKp.pubKeyHex : null; },
      now: () => 1000,
      newId: (() => { let c = 0; return () => `g-${c++}`; })(),
      wakePollMs: 5,
      wakeWindowMs: 1000,
    });
    const resultP = requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', to: approverId, ttlMs: 10_000 });
    await waitForSent(bus, 1);
    bus.publish({ type: 'WAKE_PENDING', reqId: bus.sent[0].reqId, to: approverId });
    await waitForSent(bus, 2);
    // Let more poll ticks and slow lookups overlap: a missing in-flight guard
    // would re-issue again during this window.
    await new Promise((r) => setTimeout(r, 90));

    expect(bus.sent.length).toBe(2); // exactly one re-issue, not several

    const res = await signMessage<SignResponse>(
      { type: 'SIGN_RESPONSE', reqId: bus.sent[1].reqId, nonce: 'n', to: requesterId, deviceId: approverId, decision: 'approved', witnessSetCbor: 'a1' },
      approverKp.privKeyHex,
    );
    bus.publish(res);
    await resultP;
    requester.dispose();
  });

  // WAKE_UNAVAILABLE: the relay reached nobody and could send no wake (no push route for the
  // target, a muted wallet, or a request that named no target).
  it('tells the caller once when the relay could not wake the target, and still delivers when it comes back', async () => {
    const bus = makeManualBus();
    let approverOnline = false;
    const requester = createCrossDeviceSigning({
      transport: bus.transport,
      identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
      resolvePubKey: async (id) => (id === approverId ? (approverOnline ? approverKp.pubKeyHex : null) : null),
      now: () => 1000,
      newId: (() => { let c = 0; return () => `u-${c++}`; })(),
      wakePollMs: 5,
      wakeWindowMs: 500,
    });
    const onUnreachable = vi.fn();
    let settled: SignDecision | null = null;
    const resultP = requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', to: approverId, ttlMs: 200, onUnreachable });
    void resultP.then((d) => { settled = d; });

    await waitForSent(bus, 1);
    bus.publish({ type: 'WAKE_UNAVAILABLE', reqId: bus.sent[0].reqId, to: approverId, reason: 'no_route' });
    bus.publish({ type: 'WAKE_UNAVAILABLE', reqId: bus.sent[0].reqId, to: approverId, reason: 'no_route' });
    expect(onUnreachable).toHaveBeenCalledTimes(1);
    // The request is not over: the owner may open the app on the phone themselves.
    await new Promise((r) => setTimeout(r, 300)); // past the original ttl
    expect(settled).toBeNull();

    approverOnline = true;
    await waitForSent(bus, 2);
    const res = await signMessage<SignResponse>(
      { type: 'SIGN_RESPONSE', reqId: bus.sent[1].reqId, nonce: 'rn', to: requesterId, deviceId: approverId, decision: 'approved', witnessSetCbor: 'a100' },
      approverKp.privKeyHex,
    );
    bus.publish(res);
    expect((await resultP).decision).toBe('approved');
    expect(onUnreachable).toHaveBeenCalledTimes(1);
    requester.dispose();
  });

  it('ends a request that named no target at once as undelivered, so it can be sent again', async () => {
    const bus = makeManualBus();
    const requester = createCrossDeviceSigning({
      transport: bus.transport,
      identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
      resolvePubKey: async () => null,
      now: () => 1000,
      newId: (() => { let c = 0; return () => `n-${c++}`; })(),
      wakePollMs: 5,
      wakeWindowMs: 5000,
    });
    const onUnreachable = vi.fn();
    // A long ttl: only the relay's answer can end it this soon.
    const resultP = requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', ttlMs: 60_000, onUnreachable });
    await waitForSent(bus, 1);
    bus.publish({ type: 'WAKE_UNAVAILABLE', reqId: bus.sent[0].reqId, to: '', reason: 'no_target' });
    const result = await resultP;
    expect(result).toMatchObject({ decision: 'rejected', reason: 'undelivered' });
    // No device to wait for: the caller is given the end itself, not a note to wait.
    expect(onUnreachable).not.toHaveBeenCalled();
    requester.dispose();
  });

  it('ignores a WAKE_UNAVAILABLE for a request it is not waiting for, and a caller that throws', async () => {
    const bus = makeManualBus();
    const requester = createCrossDeviceSigning({
      transport: bus.transport,
      identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
      resolvePubKey: async () => null,
      now: () => 1000,
      newId: (() => { let c = 0; return () => `i-${c++}`; })(),
      wakePollMs: 5,
      wakeWindowMs: 40,
    });
    const onUnreachable = vi.fn(() => { throw new Error('caller failed'); });
    const resultP = requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', to: approverId, ttlMs: 10_000, onUnreachable });
    await waitForSent(bus, 1);
    bus.publish({ type: 'WAKE_UNAVAILABLE', reqId: 'someone-elses', to: approverId, reason: 'no_route' });
    expect(onUnreachable).not.toHaveBeenCalled();
    bus.publish({ type: 'WAKE_UNAVAILABLE', reqId: bus.sent[0].reqId, to: approverId, reason: 'no_route' });
    expect(onUnreachable).toHaveBeenCalledTimes(1);
    // The target never comes back: the wait is bounded as after a wake.
    expect((await resultP).reason).toBe('wake_timeout');
    requester.dispose();
  });
});

describe('crossDeviceSigning trusted-device gates', () => {
  const mkRequester = (bus: ReturnType<typeof makeBus>, extra = {}) =>
    createCrossDeviceSigning({
      transport: bus.makeTransport(),
      identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
      resolvePubKey: async (id) => pubKeyRegistry[id] ?? null,
      now: () => 1000,
      newId: (() => { let c = 0; return () => `q-${c++}`; })(),
      ...extra,
    });
  const mkApprover = (bus: ReturnType<typeof makeBus>, extra = {}) =>
    createCrossDeviceSigning({
      transport: bus.makeTransport(),
      identity: { deviceId: approverId, privKeyHex: approverKp.privKeyHex },
      resolvePubKey: async (id) => pubKeyRegistry[id] ?? null,
      now: () => 1000,
      newId: (() => { let c = 0; return () => `r-${c++}`; })(),
      ...extra,
    });

  it('approver show-gate: an untrusted requester never surfaces the request', async () => {
    const bus = makeBus();
    const requester = mkRequester(bus);
    const handler = vi.fn();
    const approver = mkApprover(bus, { isRequesterTrusted: () => false });
    approver.onSignRequest(handler);

    void requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', ttlMs: 40 });
    await new Promise((r) => setTimeout(r, 20));

    expect(handler).not.toHaveBeenCalled();
    requester.dispose();
    approver.dispose();
  });

  it('requester accept-gate: an approval from an untrusted responder is ignored (ttl decides)', async () => {
    const bus = makeBus();
    const requester = mkRequester(bus, { isResponderTrusted: () => false });
    const approver = mkApprover(bus);
    approver.onSignRequest((_req, respond) => {
      void respond({ decision: 'approved', witnessSetCbor: 'a100' });
    });

    const result = await requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', ttlMs: 30 });

    expect(result.decision).toBe('rejected');
    expect(result.reason).toBe('expired');
    expect(result.witnessSetCbor).toBeUndefined();
    requester.dispose();
    approver.dispose();
  });

  it('a trusted responder resolves normally', async () => {
    const bus = makeBus();
    const requester = mkRequester(bus, {
      isResponderTrusted: (id: string, pk: string) => id === approverId && pk === approverKp.pubKeyHex,
    });
    const approver = mkApprover(bus, { isRequesterTrusted: () => true });
    approver.onSignRequest((_req, respond) => {
      void respond({ decision: 'approved', witnessSetCbor: 'a100' });
    });

    const result = await requester.requestSignature({ unsignedCbor: '84a4', stakeAddress: 'stake1', ttlMs: 200 });

    expect(result.decision).toBe('approved');
    expect(result.witnessSetCbor).toBe('a100');
    requester.dispose();
    approver.dispose();
  });
});

// A relay in mode `enforce` drops SIGN_REQUEST and PAIR_ACK from a session whose
// registration it did not accept, and answers nothing. Without this gate the
// request waits out its whole ttl and ends in "expired".
describe('crossDeviceSigning relay registration gate', () => {
  function mkGated(initial: RelayRegistration, extra: { registrationWaitMs?: number; onRegistrationStalled?: () => void } = {}) {
    const registration = createRelayRegistration();
    if (initial === 'pending') registration.onRegisterSent();
    else if (initial === 'registered') registration.onAck({ type: 'DEVICE_REGISTER_ACK', deviceId: requesterId, registered: true });
    else if (initial === 'needs_proof') registration.onAck({ type: 'DEVICE_REGISTER_ACK', deviceId: requesterId, proofStatus: 'absent', registered: false });
    else if (initial === 'refused') registration.onAck({ type: 'DEVICE_REGISTER_ACK', deviceId: requesterId, registered: false });
    expect(registration.status()).toBe(initial);
    const sent: CrossDeviceMessage[] = [];
    const service = createCrossDeviceSigning({
      transport: { send: (m) => { sent.push(m); }, onMessage: () => () => undefined },
      identity: { deviceId: requesterId, privKeyHex: requesterKp.privKeyHex },
      resolvePubKey: async (id) => pubKeyRegistry[id] ?? null,
      now: () => 1000,
      newId: (() => { let n = 0; return () => `gate-${n++}`; })(),
      registration,
      ...extra,
    });
    return { registration, sent, service };
  }

  it('does not release an in-flight request on socket reset without a new ack', async () => {
    const { registration, sent, service } = mkGated('pending', { registrationWaitMs: 100 });
    try {
      const decision = service.requestSignature({ unsignedCbor: '84a4', to: approverId, ttlMs: 150 });
      registration.reset();
      registration.onRegisterSent();
      registration.onAck({ type: 'DEVICE_REGISTER_ACK', registered: false, proofStatus: 'absent', deviceId: requesterId });
      const result = await decision;
      expect.soft(sent).toHaveLength(0);
      expect.soft(result.reason).not.toBe('expired');
    } finally {
      service.dispose();
    }
  });

  it('honors a restriction arriving during envelope signing', async () => {
    const { registration, sent, service } = mkGated('registered');
    try {
      const decision = service.requestSignature({ unsignedCbor: '84a4', to: approverId, ttlMs: 150 });
      // Let the first registration check resolve before asynchronous signing finishes.
      for (let i = 0; i < 5; i++) await Promise.resolve();
      registration.onDevices(true);
      const result = await decision;
      expect.soft(sent).toHaveLength(0);
      expect.soft(result.reason).toBe('not_registered');
    } finally {
      service.dispose();
    }
  });

  it.each(['unknown', 'registered'] as const)('%s: the request goes out exactly as before', async (status) => {
    const { sent, service } = mkGated(status);
    const result = await service.requestSignature({ unsignedCbor: '84a4', to: approverId, ttlMs: 60 });
    expect(sent.map((m) => m.type)).toEqual(['SIGN_REQUEST']);
    expect(result).toEqual({ decision: 'rejected', reason: 'expired' }); // nobody answers in this test
    service.dispose();
  });

  it('needs_proof: nothing is sent, and it fails at once with the reason', async () => {
    const { sent, service } = mkGated('needs_proof');
    const started = Date.now();
    const result = await service.requestSignature({ unsignedCbor: '84a4', to: approverId, ttlMs: 60_000 });
    expect(result).toEqual({ decision: 'rejected', reason: 'needs_proof' });
    expect(sent).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1000);
    service.dispose();
  });

  it('refused: nothing is sent, and it fails at once as not_registered', async () => {
    const { sent, service } = mkGated('refused');
    const result = await service.requestSignature({ unsignedCbor: '84a4', to: approverId, ttlMs: 60_000 });
    expect(result).toEqual({ decision: 'rejected', reason: 'not_registered' });
    expect(sent).toEqual([]);
    service.dispose();
  });

  it('pending (the gap after a re-SUBSCRIBE): waits for the ack, then sends', async () => {
    const { registration, sent, service } = mkGated('pending', { registrationWaitMs: 500 });
    const pending = service.requestSignature({ unsignedCbor: '84a4', to: approverId, ttlMs: 60 });
    await flush();
    expect(sent).toEqual([]); // held back while the ack is out
    registration.onAck({ type: 'DEVICE_REGISTER_ACK', deviceId: requesterId, proofStatus: 'verified', sessionStatus: 'verified', registered: true });
    const result = await pending;
    expect(sent.map((m) => m.type)).toEqual(['SIGN_REQUEST']);
    expect(result.reason).toBe('expired');
    service.dispose();
  });

  it('pending, and the ack refuses the proof: fails with needs_proof, nothing sent', async () => {
    const { registration, sent, service } = mkGated('pending', { registrationWaitMs: 500 });
    const pending = service.requestSignature({ unsignedCbor: '84a4', to: approverId, ttlMs: 60_000 });
    await flush();
    registration.onAck({ type: 'DEVICE_REGISTER_ACK', deviceId: requesterId, proofStatus: 'invalid', sessionStatus: 'verified', registered: false });
    await expect(pending).resolves.toEqual({ decision: 'rejected', reason: 'needs_proof' });
    expect(sent).toEqual([]);
    service.dispose();
  });

  it('pending, and no ack within the wait: fails as not_registered, nothing sent', async () => {
    const { sent, service } = mkGated('pending', { registrationWaitMs: 40 });
    const result = await service.requestSignature({ unsignedCbor: '84a4', to: approverId, ttlMs: 60_000 });
    expect(result).toEqual({ decision: 'rejected', reason: 'not_registered' });
    expect(sent).toEqual([]);
    service.dispose();
  });

  // The frame or its ack was lost. Nothing else re-sends the registration on this socket, so
  // without this "try again" would fail the same way until the next reconnect.
  it('an ack that never came asks for a fresh registration, so the next attempt can work', async () => {
    const stalled = vi.fn();
    const { registration, sent, service } = mkGated('pending', { registrationWaitMs: 40, onRegistrationStalled: stalled });
    const first = await service.requestSignature({ unsignedCbor: '84a4', to: approverId, ttlMs: 60_000 });
    expect(first.reason).toBe('not_registered');
    expect(stalled).toHaveBeenCalledTimes(1);

    registration.onRegisterSent(); // what the caller does on onRegistrationStalled
    registration.onAck({ type: 'DEVICE_REGISTER_ACK', deviceId: requesterId, registered: true });
    const second = await service.requestSignature({ unsignedCbor: '84a4', to: approverId, ttlMs: 60 });
    expect(sent.map((m) => m.type)).toEqual(['SIGN_REQUEST']);
    expect(second.reason).toBe('expired');
    expect(stalled).toHaveBeenCalledTimes(1);
    service.dispose();
  });

  it.each(['needs_proof', 'refused'] as const)('%s was answered, not stalled: no fresh registration is asked for', async (status) => {
    const stalled = vi.fn();
    const { service } = mkGated(status, { onRegistrationStalled: stalled });
    await service.requestSignature({ unsignedCbor: '84a4', to: approverId, ttlMs: 60_000 });
    await service.sendPairAck(phoneId, 'n1');
    expect(stalled).not.toHaveBeenCalled();
    service.dispose();
  });

  it('dispose() while waiting for the ack resolves disposed and never sends', async () => {
    const { registration, sent, service } = mkGated('pending', { registrationWaitMs: 500 });
    const pending = service.requestSignature({ unsignedCbor: '84a4', to: approverId, ttlMs: 60_000 });
    await flush();
    service.dispose();
    await expect(pending).resolves.toEqual({ decision: 'rejected', reason: 'disposed' });
    registration.onAck({ type: 'DEVICE_REGISTER_ACK', deviceId: requesterId, registered: true });
    await flush();
    expect(sent).toEqual([]);
  });

  it.each(['needs_proof', 'refused'] as const)('%s: PAIR_ACK is not sent either', async (status) => {
    const { sent, service } = mkGated(status);
    await service.sendPairAck(phoneId, 'n1');
    expect(sent).toEqual([]);
    service.dispose();
  });

  it.each(['unknown', 'registered'] as const)('%s: PAIR_ACK is sent as before', async (status) => {
    const { sent, service } = mkGated(status);
    await service.sendPairAck(phoneId, 'n1');
    expect(sent.map((m) => m.type)).toEqual(['PAIR_ACK']);
    service.dispose();
  });
});
