import { openNativeFrame } from './nativeFrame';
import type { NativeEnvelope } from './protocol';

const isPoint = (value: unknown): value is string => typeof value === 'string' && /^04[0-9a-f]{128}$/.test(value);

// This object belongs to exactly one user-authorized proof and dashboard
// port. It can carry a public hello and one sealed request to the fixed host.
// No window messages, new extension listeners or decrypted data are involved.
export function nativeRelay(dashboard: chrome.runtime.Port, method: 'cpu' | 'cuda') {
  const controller = new AbortController();
  const { signal } = controller;
  let phase: 'hello' | 'opening' | 'ready' | 'prove' | 'checking' | 'result' = 'hello';
  let host: Awaited<ReturnType<typeof openNativeFrame>> | undefined;
  let disconnectedBeforeProve = false;

  function close() {
    if (signal.aborted) return;
    host?.port.onDisconnect.removeListener(disconnected);
    host?.port.onMessage.removeListener(received);
    controller.abort();
    host?.close();
    host = undefined;
  }

  function fail() {
    if (signal.aborted) return;
    close();
    try { dashboard.postMessage({ type: 'native-response' }); } catch { /* Dashboard closed. */ }
  }

  function disconnected() {
    void chrome.runtime.lastError;
    // Between exchanges the worker has no listener. Leave the next prove
    // request to report this failure instead of losing it during key setup.
    if (phase === 'prove') {
      disconnectedBeforeProve = true;
      return close();
    }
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
      if (disconnectedBeforeProve && packet?.type === 'prove') {
        disconnectedBeforeProve = false;
        try { dashboard.postMessage({ type: 'native-response' }); } catch { /* Dashboard closed. */ }
      }
      return;
    }
    try {
      if (phase === 'hello' && (method === 'cpu' || method === 'cuda')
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
        if (!await chrome.permissions.contains({ permissions: ['nativeMessaging'] })) return fail();
        if (signal.aborted) return;
        phase = 'result';
        host.port.postMessage({ type: 'prove', data });
      } else fail();
    } catch { fail(); }
  }

  return { forward, close };
}
