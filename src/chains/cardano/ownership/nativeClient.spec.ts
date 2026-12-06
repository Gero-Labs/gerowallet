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
  vi.stubGlobal('chrome', { runtime: { connectNative, id: 'a'.repeat(32) } });
  return { port, connectNative, messages };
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
});
