// Cross-device signing bridge — what this socket session knows about its OWN relay
// registration (pure state, no chrome, no WebSocket).
//
// A relay in mode `enforce` (contract §5.4, §5.6) does not count a session whose
// DEVICE_REGISTER it did not accept: the device is in nobody's DEVICES, so no sibling
// can verify what it sends, nothing addressed to its deviceId reaches it, and a relay
// with the relay gate drops its SIGN_REQUEST / PAIR_ACK outright. It answers nothing
// either way, so a requester that sends anyway waits out its whole ttl and reports
// "expired". The relay does say whether it registered us: the
// DEVICE_REGISTER_ACK carries `registered`, and an unregistered session gets
// DEVICES with `restricted: true`. This records those answers, so a frame is held
// back (and the user told why) instead of being sent into silence.
//
// Explicit-value rule (F4): a relay in mode `off`, or one older than the contract,
// answers `{type, deviceId}` and never restricts. That is `unknown`, and `unknown`
// sends exactly as before. Only an explicit `registered: false`, or a restricted
// DEVICES with no registration in flight, blocks.

import type { DeviceRegisterAck } from './protocol';

export type RelayRegistration =
  | 'unknown' // no explicit answer on this socket: send as before
  | 'pending' // a signed DEVICE_REGISTER is out and its ack has not arrived
  | 'registered' // the relay answered registered: true
  | 'needs_proof' // registered: false, wallet proof absent or invalid: the user must re-confirm
  | 'refused'; // registered: false for another reason, or restricted with nothing in flight

/** Why a relay frame must not be sent. The UI has a text for each. */
export type RelayRefusal = 'needs_proof' | 'not_registered';

/** The read side: what the signing service and the settings handlers consult. */
export interface RelayRegistrationSource {
  status(): RelayRegistration;
  /**
   * Which socket the status is about: a number that changes on every `reset()`.
   * A wait that began on one socket says nothing about the next.
   */
  socket(): number;
  /** Called on every change of status. Returns the unsubscribe. */
  onChange(cb: (status: RelayRegistration) => void): () => void;
}

export interface RelayRegistrationTracker extends RelayRegistrationSource {
  /** A DEVICE_REGISTER signed with the session's challenge went out. */
  onRegisterSent(): void;
  onAck(ack: DeviceRegisterAck): void;
  /** A DEVICES snapshot arrived; `restricted` is its §5.6 flag. */
  onDevices(restricted: boolean): void;
  /** A new socket: nothing the previous one was told still holds. */
  reset(): void;
}

export function createRelayRegistration(): RelayRegistrationTracker {
  let status: RelayRegistration = 'unknown';
  let socket = 0;
  const listeners = new Set<(status: RelayRegistration) => void>();

  function set(next: RelayRegistration): void {
    if (next === status) return;
    status = next;
    for (const l of [...listeners]) l(next);
  }

  return {
    status: () => status,
    socket: () => socket,

    onChange(cb) {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },

    onRegisterSent(): void {
      set('pending');
    },

    onAck(ack: DeviceRegisterAck): void {
      if (ack.registered === true) {
        // Log mode registers every frame and may still name a missing proof: the
        // re-confirm prompt is raised elsewhere, and relay frames do flow.
        set('registered');
      } else if (ack.registered === false) {
        if (ack.sessionStatus === 'stale_challenge') {
          // A SUBSCRIBE raced the frame. The one signed with the newer challenge answers.
          set('pending');
        } else if (ack.proofStatus === 'absent' || ack.proofStatus === 'invalid') {
          set('needs_proof');
        } else {
          set('refused');
        }
      } else {
        // No `registered` field: a relay that does not report it. Never read as a refusal.
        set('unknown');
      }
    },

    onDevices(restricted: boolean): void {
      // A full snapshot says nothing: off and log send it to every session. A
      // restricted one precedes the ack of a frame in flight (the relay sends it on
      // SUBSCRIBE) and follows a refused ack, whose reason must stay. Only with
      // nothing in flight does it tell us something new: the relay enforces and
      // does not count this session (never registered, or the registration is gone).
      if (restricted && (status === 'unknown' || status === 'registered')) set('refused');
    },

    reset(): void {
      // Counted before the listeners hear of it, so a wait that is released by this
      // reset can tell that its socket is gone.
      socket += 1;
      set('unknown');
    },
  };
}

/** Why a relay frame must not be sent in this state, or null when it may go. */
export function relayRefusalOf(status: RelayRegistration): RelayRefusal | null {
  if (status === 'needs_proof') return 'needs_proof';
  // `pending` here means the ack did not arrive within the caller's wait.
  if (status === 'refused' || status === 'pending') return 'not_registered';
  return null;
}

/** How long a sender waits for an ack that is in flight before giving up. */
export const REGISTRATION_WAIT_MS = 3_000;

/**
 * The status once no ack is in flight, waiting at most `waitMs` for one. The gap
 * is real but short: every SUBSCRIBE on the open socket (credential-range
 * expansion, force resync) resets the relay session, and the frame signed with
 * the new challenge is answered a round trip later.
 */
export function settledRegistration(source: RelayRegistrationSource, waitMs: number): Promise<RelayRegistration> {
  if (source.status() !== 'pending') return Promise.resolve(source.status());
  return new Promise((resolve) => {
    let off: () => void = () => undefined;
    const timer = setTimeout(() => {
      off();
      resolve(source.status());
    }, waitMs);
    off = source.onChange((next) => {
      if (next === 'pending') return;
      clearTimeout(timer);
      off();
      resolve(next);
    });
  });
}

/**
 * Why a relay frame must not be sent now, after a short wait for an ack in flight.
 *
 * `onStalled` is called when that ack never came: the frame or its ack was lost (a
 * relay drops frames over its message rate, a send can fail). Nothing else sends the
 * registration again on the same socket, so the caller registers again there. This
 * attempt still fails; the next one finds the answer.
 *
 * Staying `pending` here, and not falling back to `unknown`, is deliberate. A relay
 * that challenged this socket answers every registration, so no answer means the
 * relay has none from us, and sending anyway is the silent wait this exists to prevent.
 *
 * A new socket during the wait ends it as `not_registered`. The reset puts the
 * status at `unknown`, which normally means "a relay that does not report", but
 * this relay reported a moment ago: the old socket's ack will never come and the
 * new socket has said nothing yet. The next attempt is judged by the new socket
 * alone, and that socket registers by itself when the relay challenges it, so
 * `onStalled` is not called. With nothing in flight there is no wait, and a relay
 * that never reports registration sends exactly as before.
 */
export async function relayRefusalAfterWait(
  source: RelayRegistrationSource,
  waitMs: number,
  onStalled?: () => void,
): Promise<RelayRefusal | null> {
  const socket = source.socket();
  const status = await settledRegistration(source, waitMs);
  if (source.socket() !== socket) return 'not_registered';
  if (status === 'pending') onStalled?.();
  return relayRefusalOf(status);
}
