import { afterEach, describe, expect, it, vi } from 'vitest';
import { getPrivate, removePrivate, setPrivate } from '@/utils/privateStore';
import { forgetNative, getNativeStatus, nativeProof, pairNative } from './nativeClient';

vi.mock('@/utils/privateStore', () => ({ getPrivate: vi.fn(), setPrivate: vi.fn(), removePrivate: vi.fn() }));

function maliciousHost(silent = false) {
  const messages = new Set<(packet: unknown) => void>();
  const listeners = {
    addListener: (fn: (packet: unknown) => void) => messages.add(fn),
    removeListener: (fn: (packet: unknown) => void) => messages.delete(fn),
  };
  const port = {
    onMessage: listeners,
    onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() },
    disconnect: vi.fn(),
    postMessage: vi.fn((packet: { nonce: string }) => {
      // Echo a valid curve point but provide a forged authentication tag.
      if (!silent) for (const receive of messages) receive({ type: 'ready', nonce: packet.nonce, data: '00'.repeat(28) });
    }),
  };
  const connectNative = vi.fn(() => port);
  const contains = vi.fn(async () => true);
  vi.stubGlobal('chrome', { permissions: { contains }, runtime: { connectNative, id: 'a'.repeat(32) } });
  return { port, connectNative, contains, messages };
}

describe('Gero Prover pairing', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

  it('does not launch an unpaired app and forgets the binding locally', async () => {
    const { connectNative } = maliciousHost();
    expect(await getNativeStatus()).toEqual({ paired: false, available: false, cuda: false });
    await forgetNative();
    expect(removePrivate).toHaveBeenCalledWith('io.gerowallet.ownership.pairing.v1');
    expect(connectNative).not.toHaveBeenCalled();
  });

  it.each(['revoked', 'missing', 'throws'])('reports nativeUnavailable without sending data when permission is %s', async cause => {
    const { contains, connectNative, port } = maliciousHost();
    if (cause === 'revoked') contains.mockResolvedValue(false);
    if (cause === 'missing') vi.stubGlobal('chrome', { runtime: { connectNative } });
    if (cause === 'throws') connectNative.mockImplementation(() => { throw new TypeError('not allowed'); });
    vi.mocked(getPrivate).mockResolvedValue(await crypto.subtle.importKey('raw', new Uint8Array(32), 'HKDF', false, ['deriveKey']));
    const input = { root: new Uint8Array(96).fill(17), credential: '12'.repeat(28), account: 1, signal: new AbortController().signal };
    await expect(nativeProof('cpu', input)).rejects.toThrow('nativeUnavailable');
    if (cause !== 'missing') expect(contains).toHaveBeenCalledWith({ permissions: ['nativeMessaging'] });
    if (cause !== 'throws') expect(connectNative).not.toHaveBeenCalled();
    expect(port.postMessage).not.toHaveBeenCalled();
  });

  it('stops after hello if the grant is revoked during the handshake', async () => {
    const { port, contains } = maliciousHost();
    contains.mockResolvedValueOnce(true).mockResolvedValue(false);
    vi.mocked(getPrivate).mockResolvedValue(await crypto.subtle.importKey('raw', new Uint8Array(32), 'HKDF', false, ['deriveKey']));
    // Simulate an authenticated ready packet. Even a legitimate host must
    // receive no prove packet if the permission was revoked in the meantime.
    const ready = new TextEncoder().encode(JSON.stringify({ available: true, cuda: true }));
    const decrypt = vi.spyOn(crypto.subtle, 'decrypt').mockResolvedValueOnce(ready.buffer);
    try {
      const root = new Uint8Array(96).fill(17);
      await expect(nativeProof('cpu', {
        root, credential: '12'.repeat(28), account: 1, signal: new AbortController().signal,
      })).rejects.toThrow('nativeUnavailable');
      expect(contains).toHaveBeenCalledTimes(2);
      expect(port.postMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'hello' }));
      expect(root.every(byte => !byte)).toBe(true);
      expect(port.disconnect).toHaveBeenCalledOnce();
    } finally { decrypt.mockRestore(); }
  });

  it('never persists a code on failed authentication and wipes the supplied bytes', async () => {
    const { port } = maliciousHost();
    const code = new Uint8Array(32).fill(6);
    await expect(pairNative(code)).rejects.toThrow('nativeUnavailable');
    expect(code.every(b => b === 0)).toBe(true);
    expect(setPrivate).not.toHaveBeenCalled();
    expect(port.disconnect).toHaveBeenCalledOnce();
  });

  it.each(['cpu', 'cuda'] as const)('sends only a public ephemeral key to a substituted %s host', async method => {
    const { port, connectNative } = maliciousHost();
    vi.mocked(getPrivate).mockResolvedValue(await crypto.subtle.importKey('raw', new Uint8Array(32), 'HKDF', false, ['deriveKey']));
    const input = { root: new Uint8Array(96).fill(17), credential: '12'.repeat(28), account: 1, signal: new AbortController().signal };
    await expect(nativeProof(method, input)).rejects.toThrow('nativeUnavailable');
    expect(connectNative).toHaveBeenCalledWith('io.gerowallet.ownership');
    expect(port.postMessage.mock.calls).toEqual([[{ type: 'hello', v: 1, method, nonce: expect.stringMatching(/^04[a-f0-9]{128}$/) }]]);
    expect(port.disconnect).toHaveBeenCalledOnce();
  });

  it('disconnects and clears pending callbacks when pairing is cancelled', async () => {
    const { port, messages } = maliciousHost(true);
    const controller = new AbortController();
    const pending = pairNative(new Uint8Array(32).fill(9), controller.signal);
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledOnce());
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(messages.size).toBe(0);
    expect(port.disconnect).toHaveBeenCalledOnce();
    expect(setPrivate).not.toHaveBeenCalled();
  });

  it.each(['forgery', 'cancel', 'revoked'] as const)('fails closed on %s with stale worker bindings', async cause => {
    const { port, messages, contains } = maliciousHost(true);
    vi.stubGlobal('chrome', { permissions: { contains }, runtime: { id: 'a'.repeat(32) } });
    vi.mocked(getPrivate).mockResolvedValue(await crypto.subtle.importKey('raw', new Uint8Array(32), 'HKDF', false, ['deriveKey']));
    const controller = new AbortController();
    if (cause === 'revoked') contains.mockResolvedValue(false);
    const pending = nativeProof('cuda', {
      root: new Uint8Array(96).fill(17), credential: '12'.repeat(28), account: 1,
      signal: controller.signal, relayPort: port as unknown as chrome.runtime.Port,
    });
    const rejected = expect(pending).rejects.toThrow('nativeUnavailable');
    if (cause !== 'revoked') {
      await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledOnce());
      expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({
        type: 'native-exchange', packet: { type: 'hello', v: 1, method: 'cuda', nonce: expect.stringMatching(/^04[a-f0-9]{128}$/) },
      });
      if (cause === 'cancel') controller.abort();
      else {
        const { packet } = port.postMessage.mock.calls[0][0] as unknown as { packet: { nonce: string } };
        for (const receive of messages) receive({ type: 'native-response', packet: {
          type: 'ready', nonce: packet.nonce, data: '00'.repeat(28),
        } });
      }
    }
    await rejected;
    expect(port.postMessage).toHaveBeenCalledTimes(cause === 'revoked' ? 0 : 1);
    expect(messages.size).toBe(0);
    expect(port.disconnect).not.toHaveBeenCalled(); // The caller still needs to deliver the final error.
  });
});
