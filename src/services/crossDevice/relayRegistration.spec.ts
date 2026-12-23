import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  createRelayRegistration,
  relayRefusalAfterWait,
  relayRefusalOf,
  settledRegistration,
  type RelayRegistration,
} from './relayRegistration';
import type { DeviceRegisterAck } from './protocol';

const ack = (fields: Partial<DeviceRegisterAck> = {}): DeviceRegisterAck => ({ type: 'DEVICE_REGISTER_ACK', deviceId: 'd1', ...fields });
const VERIFIED = ack({ proofStatus: 'verified', sessionStatus: 'verified', registered: true });

afterEach(() => { vi.useRealTimers(); });

describe('relay registration: what this socket session knows about its own registration', () => {
  it('starts unknown, and a relay that answers {type, deviceId} only (mode off, older relay) keeps it unknown', () => {
    const r = createRelayRegistration();
    expect(r.status()).toBe('unknown');
    r.onAck(ack());
    expect(r.status()).toBe('unknown');
  });

  it('a signed frame is pending until its ack; registered:true makes it registered', () => {
    const r = createRelayRegistration();
    r.onRegisterSent();
    expect(r.status()).toBe('pending');
    r.onAck(VERIFIED);
    expect(r.status()).toBe('registered');
  });

  it('registered:false with the wallet proof absent or invalid needs a fresh proof', () => {
    for (const proofStatus of ['absent', 'invalid'] as const) {
      const r = createRelayRegistration();
      r.onRegisterSent();
      r.onAck(ack({ proofStatus, sessionStatus: 'verified', registered: false }));
      expect(r.status()).toBe('needs_proof');
    }
  });

  it('registered:false for any other reason is refused', () => {
    const r = createRelayRegistration();
    r.onRegisterSent();
    r.onAck(ack({ proofStatus: 'verified', sessionStatus: 'invalid', registered: false }));
    expect(r.status()).toBe('refused');
    const bare = createRelayRegistration();
    bare.onAck(ack({ registered: false }));
    expect(bare.status()).toBe('refused');
  });

  it('log mode reports a missing proof but registers the device: registered:true never blocks', () => {
    const r = createRelayRegistration();
    r.onRegisterSent();
    r.onAck(ack({ proofStatus: 'absent', sessionStatus: 'absent', registered: true }));
    expect(r.status()).toBe('registered');
  });

  it('a stale_challenge ack stays pending: the frame signed with the newer challenge answers', () => {
    const r = createRelayRegistration();
    r.onRegisterSent();
    r.onAck(ack({ proofStatus: 'verified', sessionStatus: 'stale_challenge', registered: false }));
    expect(r.status()).toBe('pending');
    r.onAck(VERIFIED);
    expect(r.status()).toBe('registered');
  });

  it('a restricted DEVICES while the ack is still out changes nothing (it always precedes the ack)', () => {
    const r = createRelayRegistration();
    r.onRegisterSent();
    r.onDevices(true);
    expect(r.status()).toBe('pending');
  });

  it('a restricted DEVICES with no registration out means the relay does not count this session', () => {
    const never = createRelayRegistration();
    never.onDevices(true); // enforce, and nothing was ever sent (a challenge for another wallet, no bridge)
    expect(never.status()).toBe('refused');

    const lost = createRelayRegistration();
    lost.onRegisterSent();
    lost.onAck(VERIFIED);
    lost.onDevices(true); // another socket took the registration over, or it was unregistered
    expect(lost.status()).toBe('refused');
  });

  it('the restricted DEVICES that follows a refused ack does not hide why it was refused', () => {
    const r = createRelayRegistration();
    r.onRegisterSent();
    r.onAck(ack({ proofStatus: 'absent', sessionStatus: 'verified', registered: false }));
    r.onDevices(true);
    expect(r.status()).toBe('needs_proof');
  });

  it('a full DEVICES says nothing: off and log send it to every session', () => {
    const r = createRelayRegistration();
    r.onDevices(false);
    expect(r.status()).toBe('unknown');
  });

  it('a re-register after a refusal is pending again, and the next ack decides', () => {
    const r = createRelayRegistration();
    r.onRegisterSent();
    r.onAck(ack({ proofStatus: 'invalid', sessionStatus: 'verified', registered: false }));
    r.onRegisterSent(); // the user re-confirmed: a fresh proof rides the frame
    expect(r.status()).toBe('pending');
    r.onAck(VERIFIED);
    expect(r.status()).toBe('registered');
  });

  it('a relay switched back to off answers without the fields: a stored refusal is dropped', () => {
    const r = createRelayRegistration();
    r.onAck(ack({ proofStatus: 'absent', registered: false }));
    expect(r.status()).toBe('needs_proof');
    r.onAck(ack());
    expect(r.status()).toBe('unknown');
  });

  it('reset (a new socket) forgets everything', () => {
    const r = createRelayRegistration();
    r.onRegisterSent();
    r.onAck(ack({ registered: false }));
    r.reset();
    expect(r.status()).toBe('unknown');
  });

  it('counts sockets: only a reset starts a new one', () => {
    const r = createRelayRegistration();
    const first = r.socket();
    r.onRegisterSent();
    r.onAck(VERIFIED);
    r.onDevices(true);
    expect(r.socket()).toBe(first);
    r.reset();
    expect(r.socket()).not.toBe(first);
    const second = r.socket();
    r.reset(); // already unknown: still a new socket
    expect(r.socket()).not.toBe(second);
  });

  it('tells listeners about changes only, and stops after unsubscribe', () => {
    const r = createRelayRegistration();
    const seen: RelayRegistration[] = [];
    const off = r.onChange((s) => seen.push(s));
    r.onRegisterSent();
    r.onRegisterSent(); // no change
    r.onAck(VERIFIED);
    off();
    r.reset();
    expect(seen).toEqual(['pending', 'registered']);
  });
});

describe('relayRefusalOf: why a relay frame must not be sent now', () => {
  it('lets unknown (today\'s relay) and registered through', () => {
    expect(relayRefusalOf('unknown')).toBeNull();
    expect(relayRefusalOf('registered')).toBeNull();
  });

  it('names the two reasons the UI can act on', () => {
    expect(relayRefusalOf('needs_proof')).toBe('needs_proof');
    expect(relayRefusalOf('refused')).toBe('not_registered');
    expect(relayRefusalOf('pending')).toBe('not_registered'); // still unanswered after the wait
  });
});

describe('settledRegistration: wait briefly for an ack that is in flight', () => {
  it('answers at once when nothing is in flight', async () => {
    const r = createRelayRegistration();
    await expect(settledRegistration(r, 3000)).resolves.toBe('unknown');
  });

  it('resolves as soon as the ack arrives', async () => {
    vi.useFakeTimers();
    const r = createRelayRegistration();
    r.onRegisterSent();
    const settled = settledRegistration(r, 3000);
    await vi.advanceTimersByTimeAsync(200);
    r.onAck(VERIFIED);
    await expect(settled).resolves.toBe('registered');
    expect(vi.getTimerCount()).toBe(0); // the wait timer is cleared
  });

  it('gives up after the wait and reports it still pending', async () => {
    vi.useFakeTimers();
    const r = createRelayRegistration();
    r.onRegisterSent();
    const settled = settledRegistration(r, 3000);
    await vi.advanceTimersByTimeAsync(2999);
    let done = false;
    void settled.then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(settled).resolves.toBe('pending');
  });
});

// A frame or its ack can be lost (the relay drops frames over its message rate, a send can
// fail). Nothing else sends the registration again on that socket, so the sender asks for one.
describe('relayRefusalAfterWait: the refusal, and a fresh registration when the ack never came', () => {
  it('an ack that never came: still refuses, and asks once for a fresh registration', async () => {
    vi.useFakeTimers();
    const r = createRelayRegistration();
    r.onRegisterSent();
    const stalled = vi.fn();
    const refusal = relayRefusalAfterWait(r, 3000, stalled);
    await vi.advanceTimersByTimeAsync(3000);
    await expect(refusal).resolves.toBe('not_registered');
    expect(stalled).toHaveBeenCalledTimes(1);
  });

  it('the ack arrives in time: no fresh registration is asked for', async () => {
    vi.useFakeTimers();
    const r = createRelayRegistration();
    r.onRegisterSent();
    const stalled = vi.fn();
    const refusal = relayRefusalAfterWait(r, 3000, stalled);
    r.onAck(VERIFIED);
    await expect(refusal).resolves.toBeNull();
    expect(stalled).not.toHaveBeenCalled();
  });

  // The old socket's ack will never come, and the new socket has said nothing yet. "unknown"
  // here must not read as "a relay that does not report": this relay did, a moment ago.
  it('a new socket during the wait: refuses, and asks for nothing (the new socket registers itself)', async () => {
    vi.useFakeTimers();
    const r = createRelayRegistration();
    r.onRegisterSent();
    const stalled = vi.fn();
    const refusal = relayRefusalAfterWait(r, 3000, stalled);
    r.reset();
    await expect(refusal).resolves.toBe('not_registered');
    expect(stalled).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a new socket during the wait refuses even if it is already registered again by then', async () => {
    vi.useFakeTimers();
    const r = createRelayRegistration();
    r.onRegisterSent();
    const refusal = relayRefusalAfterWait(r, 3000);
    r.reset();
    r.onRegisterSent();
    r.onAck(VERIFIED);
    await expect(refusal).resolves.toBe('not_registered'); // this wait is over; the next one asks the new socket
    await expect(relayRefusalAfterWait(r, 3000)).resolves.toBeNull();
  });

  it('with nothing in flight a new socket is not a wait: a relay that never reports sends as before', async () => {
    const r = createRelayRegistration();
    r.reset();
    r.reset();
    await expect(relayRefusalAfterWait(r, 3000)).resolves.toBeNull();
  });

  it('an answered refusal is not a stall: registering again would get the same answer', async () => {
    const stalled = vi.fn();
    const needsProof = createRelayRegistration();
    needsProof.onAck(ack({ proofStatus: 'absent', registered: false }));
    await expect(relayRefusalAfterWait(needsProof, 3000, stalled)).resolves.toBe('needs_proof');
    const refused = createRelayRegistration();
    refused.onAck(ack({ registered: false }));
    await expect(relayRefusalAfterWait(refused, 3000, stalled)).resolves.toBe('not_registered');
    await expect(relayRefusalAfterWait(createRelayRegistration(), 3000, stalled)).resolves.toBeNull();
    expect(stalled).not.toHaveBeenCalled();
  });
});
