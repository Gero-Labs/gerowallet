// Cross-device signing bridge — transport-injected orchestration service.
//
// Wires the pure primitives (protocol validators, envelope sign/verify,
// state machine) to an injected transport. It has two sides:
//   - Requester: signs and publishes a SIGN_REQUEST, then resolves when a
//     verified matching SIGN_RESPONSE arrives (or rejects on ttl).
//   - Approver: registers a handler that receives verified SIGN_REQUESTs so it
//     can locally decode + guardrail + sign, then respond.
//
// Everything network-facing is injected (transport, now, newId, resolvePubKey),
// so this is fully unit-testable with an in-memory fake and no real network.
// The pure modules stay free of chrome/WebSocket/Date.now; this service is the
// only place timing (ttl reject timer) lives.

import { parseCrossDeviceMessage, type CrossDeviceMessage, type SignOrigin, type SignRequest, type SignResponse, type PairConfirm, type PairAck } from './protocol';
import { signMessage, verifyMessage } from './envelope';
import { createRequest, applyResponse, type MachineState } from './signRequestMachine';
import {
  relayRefusalAfterWait, relayRefusalOf, REGISTRATION_WAIT_MS,
  type RelayRefusal, type RelayRegistrationSource,
} from './relayRegistration';

export interface Transport {
  send(msg: CrossDeviceMessage): void;
  onMessage(cb: (raw: unknown) => void): () => void;
}

export interface CrossDeviceIdentity {
  deviceId: string;
  privKeyHex: string;
}

export interface CrossDeviceDeps {
  transport: Transport;
  identity: CrossDeviceIdentity;
  resolvePubKey: (deviceId: string) => Promise<string | null>; // registry lookup (gero-sync-backed later)
  now: () => number;
  newId: () => string; // reqId/nonce generator (injected for tests)
  // Trusted-device gates, checked AFTER signature verification. Default allow-all
  // (Phase-0 behaviour); the bootstrap injects the real per-wallet trust check.
  //   isRequesterTrusted: approver show-gate — only surface SIGN_REQUESTs from a
  //     trusted device (drops rogue requests + their tx CBOR).
  //   isResponderTrusted: requester accept-gate — only act on SIGN_RESPONSEs from
  //     a trusted device (closes DoS-by-rejection, ignores rogue approvals).
  isRequesterTrusted?: (deviceId: string, pubKey: string) => boolean;
  isResponderTrusted?: (deviceId: string, pubKey: string) => boolean;
  // QR pairing: a verified inbound PAIR_CONFIRM (phone -> this desktop). Verified
  // here against the pubKey CARRIED IN THE FRAME (the phone is not a trusted sibling
  // yet), then handed off for the wallet-control-proof check + pin. Absent => QR
  // pairing inbound is ignored (dark default).
  onPairConfirm?: (frame: PairConfirm) => void;
  // Optional diagnostic sink (injected debugLog in prod, absent in tests). The wake
  // path is otherwise silent, which is exactly what hid the WAKE_PENDING allow-list
  // bug — a mismatched relay frame or a stuck poll leaves no breadcrumb without this.
  log?: (msg: string) => void;
  // Wake tuning (defaults below). Injected mainly so tests can run the poll fast.
  wakePollMs?: number;
  wakeWindowMs?: number;
  // What the relay said about THIS session's own registration (relayRegistration.ts).
  // A relay in mode `enforce` drops SIGN_REQUEST and PAIR_ACK from a session it did
  // not register and answers nothing, so such a frame is not sent: the request fails
  // at once with `needs_proof` or `not_registered`. Absent, or `unknown` (a relay
  // that does not report it), sends exactly as before.
  registration?: RelayRegistrationSource;
  /** How long a frame waits for a registration ack that is in flight. */
  registrationWaitMs?: number;
  /**
   * That ack never came (the registration or its ack was lost). The frame is not
   * sent; the caller registers again on this socket so the next attempt can work.
   * Never called for a registration the relay answered with a refusal.
   */
  onRegistrationStalled?: () => void;
}

export interface SignDecision {
  decision: 'approved' | 'rejected';
  witnessSetCbor?: string;
  /**
   * Why it was rejected. From this device, before anything was sent: `needs_proof`
   * and `not_registered` (the relay does not count this session, see
   * `CrossDeviceDeps.registration`), `sign_failed`, `disposed`. After sending:
   * `expired`, `wake_timeout`, `wake_exhausted`, or the other device's own reason.
   * At any time: `cancelled` (the caller called it back, `RequestSignatureInput.signal`).
   */
  reason?: string;
}

export type SignRequestHandler = (
  req: SignRequest,
  respond: (r: SignDecision) => Promise<void>,
) => void;

export interface RequestSignatureInput {
  unsignedCbor: string;
  intent?: string;
  stakeAddress?: string;
  ttlMs?: number;
  /** Optional target deviceId. When set, the relay routes only to that device
   *  (with an APNs wake if it is offline); absent => relay broadcasts. Routing
   *  hint only, not signed. */
  to?: string;
  /**
   * Who asked, when it was not the owner at this device (protocol.ts `SignOrigin`). Inside
   * the signature. Send it only to a device that said it understands it (`AGENT_REQUEST_CAP`):
   * any other drops the request. A malformed one sends nothing (`sign_failed`).
   */
  origin?: SignOrigin;
  /**
   * Called once when the relay says it could not wake the NAMED target (`WAKE_UNAVAILABLE`:
   * no push route for it, or a muted wallet). The request is not over: the target still gets
   * it if it comes back within the wake window. For the caller to ask its owner another way
   * meanwhile. What it throws is dropped. A request that named no target is different: the
   * relay keeps no broadcast for a device that connects later, so that request ends at once
   * with the reason `undelivered`, and the caller may send it again.
   */
  onUnreachable?: () => void;
  /**
   * When what the request is for is over, whatever happened (epoch milliseconds, by the same
   * clock as `now`). With it, a NAMED target the relay had to wake is waited for until then, not
   * for the short wake window: its owner may pick the phone up minutes after the notification,
   * and gets a fresh request when the app connects. No request sent is valid past it, and none
   * is sent once it has passed (`expired`). Absent: the wake window and `ttlMs` alone, as before.
   */
  until?: number;
  /**
   * Calls the request back, because what it was for was decided another way: it ends with the
   * reason `cancelled`, and nothing is sent to a target that connects later. A request that is
   * already on the other device's screen stays there until its own time is up; its answer is
   * then no longer waited for.
   */
  signal?: AbortSignal;
}

export interface CrossDeviceSigning {
  requestSignature(input: RequestSignatureInput): Promise<SignDecision>;
  onSignRequest(handler: SignRequestHandler): () => void;
  /** Send a signed PAIR_ACK to a just-paired phone (cosmetic confirm tick). `to` is
   *  the phone's deviceId (the PAIR_CONFIRM.from), `nonce` the echoed pairing nonce. */
  sendPairAck(to: string, nonce: string): Promise<void>;
  dispose(): void;
}

const DEFAULT_TTL_MS = 60_000;
// When the target device is offline, the relay wakes it (APNs) and returns
// WAKE_PENDING instead of delivering. We then wait up to WAKE_WINDOW_MS for it to
// reconnect and re-issue a FRESH request once it's back — the interactive TTL is too
// short to survive a cold wake. The relay says who is connected with a DEVICES
// snapshot, sent when a device registers: that frame is what brings the re-issue, so
// the owner who just opened the app is not kept waiting for a look at the registry
// (it used to be looked at every 2 s, a wait the owner noticed, 2026-12-29).
// WAKE_POLL_MS is what is left of that look: a safety net for a snapshot that never
// came, rare enough that a slow one is right.
const WAKE_WINDOW_MS = 120_000;
const WAKE_POLL_MS = 15_000;
// Cap re-issues so a relay that keeps reporting the target offline can't loop the
// desktop forever (each online-detection re-issues; this bounds it).
const MAX_WAKE_REISSUES = 3;
// A frame is signed again when this session registered anew while it was being signed
// (a re-SUBSCRIBE). Bounded, so a session that keeps re-registering cannot hold a
// sender in a loop; past it the frame is not sent.
const MAX_REGISTRATION_ROUNDS = 3;

export function createCrossDeviceSigning(deps: CrossDeviceDeps): CrossDeviceSigning {
  const { transport, identity, resolvePubKey, now, newId } = deps;
  const onPairConfirm = deps.onPairConfirm;
  const log = deps.log ?? (() => { /* no-op sink */ });
  const isRequesterTrusted = deps.isRequesterTrusted ?? (() => true);
  const isResponderTrusted = deps.isResponderTrusted ?? (() => true);
  const wakePollMs = deps.wakePollMs ?? WAKE_POLL_MS;
  const wakeWindowMs = deps.wakeWindowMs ?? WAKE_WINDOW_MS;
  const registration = deps.registration;
  const registrationWaitMs = deps.registrationWaitMs ?? REGISTRATION_WAIT_MS;

  /** Why a relay frame must not be sent now (after a short wait for an ack in flight), or null. */
  async function relayRefusal(): Promise<RelayRefusal | null> {
    if (!registration) return null;
    return relayRefusalAfterWait(registration, registrationWaitMs, deps.onRegistrationStalled);
  }

  /**
   * Sign one relay frame and send it, unless the relay does not count this session.
   *
   * The registration is checked twice. Before signing, waiting for an ack that is in
   * flight. And again once the envelope is signed, with nothing awaited between that
   * check and the send: signing is asynchronous, and a restricted DEVICES, a refused
   * ack or a re-SUBSCRIBE can arrive while it runs. If the session registered anew
   * meanwhile, its ack is waited for and a fresh envelope is signed.
   *
   * `sign` returns null when signing failed. `beforeSend` runs synchronously right
   * before the send, for bookkeeping that must be in place when the answer arrives.
   */
  async function sendWhenRegistered<M extends CrossDeviceMessage>(
    sign: () => Promise<M | null>,
    opts: { cancelled?: () => boolean; beforeSend?: (msg: M) => void } = {},
  ): Promise<'sent' | 'cancelled' | 'sign_failed' | RelayRefusal> {
    for (let round = 0; round < MAX_REGISTRATION_ROUNDS; round += 1) {
      const refusal = await relayRefusal();
      if (opts.cancelled?.()) return 'cancelled';
      if (refusal) return refusal;
      // What this check saw: which socket, and whether the relay reports registration at
      // all (a relay that does shows something other than `unknown` once it has answered).
      const socket = registration?.socket();
      const reports = registration !== undefined && registration.status() !== 'unknown';
      const msg = await sign();
      if (opts.cancelled?.()) return 'cancelled';
      if (!msg) return 'sign_failed';
      const status = registration ? registration.status() : 'unknown';
      if (status === 'pending') continue; // registered anew while signing: wait for that ack, sign afresh
      // `unknown` after a socket change, on a relay that reported the socket this began on:
      // the new socket has not answered yet. That is not "a relay that never reports", and
      // the frame is not sent into it. (A new socket that is registered again by now is
      // sent to; one that is registering was handled above.)
      if (status === 'unknown' && reports && registration !== undefined && registration.socket() !== socket) {
        return 'not_registered';
      }
      // Any other `unknown` is sent on purpose: the relay never reported registration on
      // the socket this began on. That is today's relay, and also a brand-new socket of a
      // reporting relay before its first challenge, which cannot be told apart from it at
      // the first check: the one gap this does not close.
      const late = relayRefusalOf(status);
      if (late) return late;
      opts.beforeSend?.(msg);
      transport.send(msg);
      return 'sent';
    }
    return 'not_registered';
  }

  let machine: MachineState = { byId: {}, seen: [] };
  // Pending requester promises awaiting their SIGN_RESPONSE, keyed by the CURRENT
  // reqId. onWake fires when the relay reports the target offline (WAKE_PENDING).
  const waiting = new Map<
    string,
    { resolve: (d: SignDecision) => void; timer: ReturnType<typeof setTimeout> | null; onWake?: () => void; onUnreachable?: () => void }
  >();
  const requestHandlers = new Set<SignRequestHandler>();
  // Cancel callbacks for in-flight requestSignature calls (incl. their wake-poll
  // timers, which live in the promise closure). dispose() invokes these so a logout
  // / wallet-switch mid-wake can't leave a poll (and a stray re-issue) running.
  const activeRequests = new Set<() => void>();

  // Approver-side replay + expiry guard. The requester machine's dedup/expiry
  // only protects the REQUESTER; the approver path had neither, so an untrusted
  // relay could re-deliver a captured (still-valid-signature) SIGN_REQUEST and
  // re-surface the approval sheet, or deliver an already-expired request. APNs
  // would make replay a reliable primitive. Keyed by reqId:nonce; pruned by
  // expiry so it stays bounded by the in-flight window.
  const approverSeen = new Map<string, number>(); // reqId:nonce -> expiresAt (unix seconds)

  function approverAccepts(req: SignRequest): boolean {
    const nowSec = Math.floor(now() / 1000);
    for (const [k, exp] of approverSeen) {
      if (exp <= nowSec) approverSeen.delete(k);
    }
    if (req.expiresAt <= nowSec) return false; // already expired: never surface it
    const key = `${req.reqId}:${req.nonce}`;
    if (approverSeen.has(key)) return false; // replay of a request we already surfaced
    approverSeen.set(key, req.expiresAt);
    return true;
  }

  function settle(reqId: string, decision: SignDecision): void {
    const entry = waiting.get(reqId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    waiting.delete(reqId);
    entry.resolve(decision);
  }

  async function handleInbound(raw: unknown): Promise<void> {
    // Relay control frame (unsigned): the target device is offline and a wake was
    // sent. Acted on ONLY for a reqId we are actively awaiting; a spurious one from
    // the relay merely extends our own wait and never affects authenticity (signing
    // still needs the phone's verified SIGN_RESPONSE). Handled before parsing since
    // WAKE_PENDING is not a signed CrossDeviceMessage.
    if (raw && typeof raw === 'object' && (raw as { type?: unknown }).type === 'WAKE_PENDING') {
      const reqId = (raw as { reqId?: unknown }).reqId;
      const matched = typeof reqId === 'string' && waiting.has(reqId);
      // Observability: a WAKE_PENDING whose reqId doesn't match a pending request
      // (relay shape mismatch, or arrived after ttl) is otherwise a silent no-op —
      // the desktop would just sit on its ttl and reject 'expired' with no breadcrumb.
      log(`WAKE_PENDING reqId=${String(reqId)} matched=${matched} awaiting=[${[...waiting.keys()].join(',')}]`);
      if (typeof reqId === 'string') waiting.get(reqId)?.onWake?.();
      return;
    }
    // Relay control frame (unsigned): the request reached nobody and no wake could be sent
    // (no push route for the target, a muted wallet, or no target named). Acted on only for a
    // reqId we are awaiting. Like WAKE_PENDING it can only change how long and where we wait:
    // signing still needs the phone's verified SIGN_RESPONSE.
    if (raw && typeof raw === 'object' && (raw as { type?: unknown }).type === 'WAKE_UNAVAILABLE') {
      const reqId = (raw as { reqId?: unknown }).reqId;
      const matched = typeof reqId === 'string' && waiting.has(reqId);
      log(`WAKE_UNAVAILABLE reqId=${String(reqId)} reason=${String((raw as { reason?: unknown }).reason)} matched=${matched}`);
      if (typeof reqId === 'string') waiting.get(reqId)?.onUnreachable?.();
      return;
    }

    const msg = parseCrossDeviceMessage(raw);
    if (!msg) return;

    // QR pairing confirm (phone -> this desktop). Authenticated against the pubKey
    // IN THE FRAME, not resolvePubKey: the phone is not in the DEVICES snapshot yet
    // (pairing is precisely how it becomes trusted), so there is no pinned key to
    // resolve. Deliberately UNGATED by isRequesterTrusted for the same reason. The
    // signed subject binds `to`, so we accept only confirms addressed to THIS device.
    // A valid frame signature alone NEVER pins — the WALLET binding is enforced
    // downstream (walletManager.handlePairConfirm) via the embedded wallet-control
    // proof against our OWN stake.
    if (msg.type === 'PAIR_CONFIRM') {
      if (msg.from === identity.deviceId) return; // never our own echo
      if (msg.to !== identity.deviceId) return; // only confirms addressed to us
      if (!(await verifyMessage(msg, msg.pubKey))) return;
      onPairConfirm?.(msg);
      return;
    }

    // Only SIGN_REQUEST/SIGN_RESPONSE are authenticated here. Registry frames
    // (DEVICES / DEVICE_REGISTER / DEVICE_REGISTER_ACK) are handled elsewhere.
    if (msg.type !== 'SIGN_REQUEST' && msg.type !== 'SIGN_RESPONSE') return;

    // Authenticated origin (invariant 2): verify against the sender's registered pubkey.
    const senderId = msg.type === 'SIGN_REQUEST' ? msg.from : msg.deviceId;
    const pubKey = await resolvePubKey(senderId);
    if (!pubKey) return;
    const ok = await verifyMessage(msg, pubKey);
    if (!ok) return;

    if (msg.type === 'SIGN_REQUEST') {
      // Ignore requests this device itself originated.
      if (msg.from === identity.deviceId) return;
      // Approver show-gate: only surface requests from a trusted device.
      if (!isRequesterTrusted(senderId, pubKey)) return;
      // Drop replays of an already-surfaced request and already-expired requests.
      if (!approverAccepts(msg)) return;
      dispatchSignRequest(msg);
      return;
    }
    // Requester accept-gate: only act on responses from a trusted device.
    if (!isResponderTrusted(senderId, pubKey)) return;
    handleSignResponse(msg);
  }

  function dispatchSignRequest(req: SignRequest): void {
    const respond = async (r: SignDecision): Promise<void> => {
      const res = await signMessage<SignResponse>(
        {
          type: 'SIGN_RESPONSE',
          reqId: req.reqId,
          nonce: newId(),
          // Route the response back to the original requester (hint, not signed).
          to: req.from,
          deviceId: identity.deviceId,
          decision: r.decision,
          witnessSetCbor: r.witnessSetCbor,
          reason: r.reason,
        },
        identity.privKeyHex,
      );
      transport.send(res);
    };
    for (const handler of [...requestHandlers]) {
      handler(req, respond);
    }
  }

  function handleSignResponse(res: SignResponse): void {
    // Only act on responses to a request this device is actively awaiting.
    if (!waiting.has(res.reqId)) return;
    machine = applyResponse(machine, res, now());
    const status = machine.byId[res.reqId]?.status;
    if (status === 'approved') {
      settle(res.reqId, { decision: 'approved', witnessSetCbor: res.witnessSetCbor });
    } else if (status === 'rejected') {
      settle(res.reqId, { decision: 'rejected', reason: res.reason });
    } else if (status === 'expired') {
      settle(res.reqId, { decision: 'rejected', reason: 'expired' });
    }
  }

  // The registry looks of the requests that wait for a woken target (`onWake`).
  const wakeLooks = new Set<() => void>();

  const unsubscribe = transport.onMessage((raw) => {
    // Who is connected just changed. Looked at after this turn: whoever keeps the registry
    // hears the same frame through its own listener, which may be called after this one.
    if (wakeLooks.size && (raw as { type?: unknown } | null)?.type === 'DEVICES') {
      setTimeout(() => {
        for (const look of [...wakeLooks]) look();
      }, 0);
    }
    void handleInbound(raw);
  });

  async function requestSignature(input: RequestSignatureInput): Promise<SignDecision> {
    const ttlMs = input.ttlMs ?? DEFAULT_TTL_MS;
    const to = input.to;

    return new Promise<SignDecision>((resolve) => {
      let done = false;
      let currentReqId = '';
      let reissues = 0;
      let wakeTimer: ReturnType<typeof setTimeout> | null = null;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let checking = false;

      let wakeLook: (() => void) | null = null;
      function stopWake(): void {
        if (wakeTimer) { clearTimeout(wakeTimer); wakeTimer = null; }
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        if (wakeLook) { wakeLooks.delete(wakeLook); wakeLook = null; }
      }
      const cancel = (): void => finish({ decision: 'rejected', reason: 'disposed' });
      const calledBack = (): void => finish({ decision: 'rejected', reason: 'cancelled' });
      function finish(d: SignDecision): void {
        if (done) return;
        done = true;
        activeRequests.delete(cancel);
        input.signal?.removeEventListener('abort', calledBack);
        stopWake();
        const e = currentReqId ? waiting.get(currentReqId) : undefined;
        if (e?.timer) clearTimeout(e.timer);
        if (currentReqId) waiting.delete(currentReqId);
        resolve(d);
      }
      activeRequests.add(cancel);

      // Send a fresh SIGN_REQUEST (new reqId/nonce/expiresAt), (re)registering the
      // pending entry under it. Used for the initial send and each re-issue on wake.
      async function issue(): Promise<void> {
        if (done) return;
        // What this issue may live: its time to answer, cut at `until`.
        const lifeMs = input.until === undefined ? ttlMs : Math.min(ttlMs, input.until - now());
        if (lifeMs <= 0) {
          finish({ decision: 'rejected', reason: 'expired' });
          return;
        }
        // The registration is checked for every issue, the re-issue after a wake too:
        // this device's own session can have been reset (a re-SUBSCRIBE, a new socket)
        // while it waited for the phone.
        const outcome = await sendWhenRegistered<SignRequest>(
          async () => {
            const expiresAt = Math.floor(now() / 1000) + Math.ceil(lifeMs / 1000);
            try {
              return await signMessage<SignRequest>(
                {
                  type: 'SIGN_REQUEST',
                  reqId: newId(),
                  nonce: newId(),
                  from: identity.deviceId,
                  // Routing hint (not in the signed subject); omit when absent so the
                  // relay falls back to broadcast for callers that do not target a device.
                  ...(to ? { to } : {}),
                  stakeAddress: input.stakeAddress,
                  unsignedCbor: input.unsignedCbor,
                  intent: input.intent,
                  // Omitted when absent: the request is then the v1 request, byte for byte.
                  ...(input.origin ? { origin: input.origin } : {}),
                  expiresAt,
                },
                identity.privKeyHex,
              );
            } catch {
              return null;
            }
          },
          {
            cancelled: () => done,
            beforeSend: (req) => {
              machine = createRequest(machine, req);
              // Move the pending entry to the new reqId (drop any prior one).
              if (currentReqId) {
                const prev = waiting.get(currentReqId);
                if (prev?.timer) clearTimeout(prev.timer);
                waiting.delete(currentReqId);
              }
              currentReqId = req.reqId;
              const timer = setTimeout(() => finish({ decision: 'rejected', reason: 'expired' }), lifeMs);
              waiting.set(req.reqId, { resolve: finish, timer, onWake, onUnreachable });
            },
          },
        );
        if (outcome === 'sent' || outcome === 'cancelled') return;
        if (outcome !== 'sign_failed') {
          log(`SIGN_REQUEST not sent: this session is not registered with the relay (${outcome})`);
        }
        finish({ decision: 'rejected', reason: outcome });
      }

      // Relay reported the target offline (a wake was sent). Pause the short
      // interactive ttl and wait (bounded) for the device to reconnect, polling the
      // registry; re-issue a FRESH request once it is back (the relay never queued
      // the stale one). No target => nothing to wake, let the ttl reject.
      function onWake(): void {
        if (done || !to || wakeTimer) return;
        const e = currentReqId ? waiting.get(currentReqId) : undefined;
        if (e) {
          if (e.timer) clearTimeout(e.timer);
          waiting.set(currentReqId, { ...e, timer: null });
        }
        // A request that says when it is over waits for its target until then.
        const windowMs = input.until === undefined ? wakeWindowMs : Math.max(0, input.until - now());
        log(`onWake: target ${to} offline; ttl paused, polling for reconnect (window ${windowMs}ms)`);
        wakeTimer = setTimeout(() => {
          log(`wake_timeout: ${to} did not reconnect within ${windowMs}ms`);
          finish({ decision: 'rejected', reason: 'wake_timeout' });
        }, windowMs);
        const check = async (): Promise<void> => {
          if (done || checking) return; // in-flight guard: no overlapping re-issue
          checking = true;
          try {
            const pk = await resolvePubKey(to);
            if (pk && !done) {
              stopWake();
              if (reissues >= MAX_WAKE_REISSUES) { log(`wake_exhausted: ${to} (${reissues} re-issues)`); finish({ decision: 'rejected', reason: 'wake_exhausted' }); return; }
              reissues += 1;
              log(`target ${to} back online; re-issuing SIGN_REQUEST (${reissues}/${MAX_WAKE_REISSUES})`);
              void issue();
            }
          } finally {
            checking = false;
          }
        };
        void check(); // in case it is already back online
        // The relay's next DEVICES snapshot brings the look; the timer is only the safety net.
        wakeLook = () => { void check(); };
        wakeLooks.add(wakeLook);
        pollTimer = setInterval(() => { void check(); }, wakePollMs);
      }

      // Relay reported that it reached nobody and sent no wake. The caller is told once, so it
      // can ask its owner another way. A named target is then waited for exactly as after a
      // wake: the owner may open the app on the phone themselves, and gets the request then.
      let toldUnreachable = false;
      function onUnreachable(): void {
        if (done) return;
        // A broadcast that reached nobody: there is no device to wait for and nothing queued for
        // one that connects later. Waiting out the ttl would only block a retry.
        if (!to) {
          log('WAKE_UNAVAILABLE for a request with no target: ended as undelivered');
          finish({ decision: 'rejected', reason: 'undelivered' });
          return;
        }
        if (!toldUnreachable) {
          toldUnreachable = true;
          try {
            input.onUnreachable?.();
          } catch {
            // The caller's own trouble: the request goes on.
          }
        }
        onWake();
      }

      if (input.signal?.aborted) {
        calledBack();
        return;
      }
      input.signal?.addEventListener('abort', calledBack, { once: true });
      void issue();
    });
  }

  function onSignRequest(handler: SignRequestHandler): () => void {
    requestHandlers.add(handler);
    return () => requestHandlers.delete(handler);
  }

  async function sendPairAck(to: string, nonce: string): Promise<void> {
    // The ack is cosmetic (the pin is already stored), so an unregistered session
    // just skips it: the relay would drop it anyway.
    // from = THIS device's deviceId (== the deviceId in the QR the phone scanned);
    // the phone verifies the sig against the pubKey it pinned from that QR.
    const outcome = await sendWhenRegistered<PairAck>(() => signMessage<PairAck>(
      { type: 'PAIR_ACK', from: identity.deviceId, to, nonce },
      identity.privKeyHex,
    ));
    if (outcome !== 'sent') {
      log(`PAIR_ACK not sent: this session is not registered with the relay (${outcome})`);
    }
  }

  function dispose(): void {
    unsubscribe();
    // Cancel in-flight requests first: this stops any wake-poll timers (closure-local,
    // not on the waiting entries) and resolves their promises as 'disposed'.
    for (const cancel of [...activeRequests]) cancel();
    activeRequests.clear();
    for (const { timer } of waiting.values()) if (timer) clearTimeout(timer);
    waiting.clear();
    requestHandlers.clear();
  }

  return { requestSignature, onSignRequest, sendPairAck, dispose };
}
