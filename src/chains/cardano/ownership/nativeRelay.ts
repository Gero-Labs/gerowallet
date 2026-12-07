import { openNativeFrame } from './nativeFrame';
import { confirmPairing, isPairingId } from './nativePairing';
import type { NativeEnvelope } from './protocol';

const isPoint = (value: unknown): value is string => typeof value === 'string' && /^04[0-9a-f]{128}$/.test(value);

// This object belongs to exactly one user-authorized proof and dashboard
// port. It can carry a public hello and one sealed request to the fixed host.
// No window messages, new extension listeners or decrypted data are involved.
// `pairing` is the pairing the user consented to for this proof: the sealed
// request is posted only while it is still the stored one.
export function nativeRelay(dashboard: chrome.runtime.Port, method: 'cpu' | 'cuda', pairing: string) {
  const controller = new AbortController();
  const { signal } = controller;
  let phase: 'hello' | 'opening' | 'ready' | 'prove' | 'checking' | 'result' = 'hello';
  let host: Awaited<ReturnType<typeof openNativeFrame>> | undefined;
  // Set when the helper fails while the worker has no listener (between the
  // handshake and its sealed request). The next prove request is answered at
  // once, so the worker never waits out its timeout with the prover reserved.
  let failedBeforeProve = false;
  // Set right before the sealed request is posted to the helper. Until then a
  // failure answers the worker with `unsent`: the key never left the browser.
  let posted = false;

  function close() {
    if (signal.aborted) return;
    host?.port.onDisconnect.removeListener(disconnected);
    host?.port.onMessage.removeListener(received);
    controller.abort();
    host?.close();
    host = undefined;
  }

  function answer() {
    const unsent = phase === 'prove' || phase === 'checking' ? !posted : false;
    try { dashboard.postMessage(unsent ? { type: 'native-response', unsent } : { type: 'native-response' }); } catch { /* Dashboard closed. */ }
  }

  // `waiting` is false only for a helper event between the handshake and the
  // worker's sealed request: the worker has no listener then, so the answer
  // waits for that request. A request from the worker is always answered now.
  function fail(waiting = phase !== 'prove') {
    if (signal.aborted) return;
    if (!waiting) failedBeforeProve = true;
    close();
    if (waiting) answer();
  }

  function disconnected() {
    void chrome.runtime.lastError;
    fail();
  }

  function received(packet: { type?: string; nonce?: string; data?: string }) {
    if (signal.aborted) return;
    if (packet?.type !== phase || (phase !== 'ready' && phase !== 'result')
      || typeof packet.data !== 'string' || packet.data.length < 56 || packet.data.length % 2 !== 0
      || packet.data.length > 4096 || !/^[0-9a-f]+$/.test(packet.data)
      || (phase === 'ready' && !isPoint(packet.nonce))) return fail();
    // Forward only the protocol fields. The service worker authenticates and
    // decrypts both packets, including the claimed CPU/CUDA execution mode.
    const reply = phase === 'ready'
      ? { type: phase, nonce: packet.nonce, data: packet.data }
      : { type: phase, data: packet.data };
    if (phase === 'result') close();
    else phase = 'prove';
    try { dashboard.postMessage({ type: 'native-response', packet: reply }); } catch { close(); }
  }

  async function forward(packet: NativeEnvelope) {
    if (signal.aborted) {
      if (failedBeforeProve) {
        failedBeforeProve = false;
        answer();
      }
      return;
    }
    try {
      if (phase === 'hello' && (method === 'cpu' || method === 'cuda') && isPairingId(pairing)
        && packet?.type === 'hello' && packet.v === 1 && packet.method === method && isPoint(packet.nonce)) {
        const { nonce } = packet;
        phase = 'opening';
        const frame = await openNativeFrame(signal);
        if (signal.aborted) { frame.close(); return; }
        host = frame;
        phase = 'ready';
        host.port.onDisconnect.addListener(disconnected);
        host.port.onMessage.addListener(received);
        host.port.postMessage({ type: 'hello', v: 1, method, nonce });
      } else if (phase === 'prove' && host && packet?.type === 'prove'
        && typeof packet.data === 'string' && /^[0-9a-f]{428}$/.test(packet.data)) {
        // 12-byte IV + 186-byte encrypted body + 16-byte authentication tag.
        const { data } = packet;
        phase = 'checking';
        if (!await chrome.permissions.contains({ permissions: ['nativeMessaging'] })) return fail(true);
        if (signal.aborted) return;
        // Last await before the send: a forget or re-pair in another tab during
        // the permission check must not let the sealed key reach the old helper.
        await confirmPairing(pairing);
        if (signal.aborted || !host) return;
        phase = 'result';
        posted = true;
        host.port.postMessage({ type: 'prove', data });
      } else fail(true);
    } catch { fail(true); }
  }

  return { forward, close };
}
