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

const STORED = (key: CryptoKey, id: string) => ({ id, key });
const PAIRING = '5a'.repeat(16);
const paired = async () => STORED(await crypto.subtle.importKey('raw', new Uint8Array(32), 'HKDF', false, ['deriveKey']), PAIRING);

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
    vi.mocked(getPrivate).mockResolvedValue(await paired());
    const input = { root: new Uint8Array(96).fill(17), credential: '12'.repeat(28), account: 1, signal: new AbortController().signal, pairing: PAIRING };
    await expect(nativeProof('cpu', input)).rejects.toThrow('nativeUnavailable');
    if (cause !== 'missing') expect(contains).toHaveBeenCalledWith({ permissions: ['nativeMessaging'] });
    if (cause !== 'throws') expect(connectNative).not.toHaveBeenCalled();
    expect(port.postMessage).not.toHaveBeenCalled();
  });

  it('stops after hello if the grant is revoked during the handshake', async () => {
    const { port, contains } = maliciousHost();
    contains.mockResolvedValueOnce(true).mockResolvedValue(false);
    vi.mocked(getPrivate).mockResolvedValue(await paired());
    // Simulate an authenticated ready packet. Even a legitimate host must
    // receive no prove packet if the permission was revoked in the meantime.
    const ready = new TextEncoder().encode(JSON.stringify({ available: true, cuda: true }));
    const decrypt = vi.spyOn(crypto.subtle, 'decrypt').mockResolvedValueOnce(ready.buffer);
    try {
      const root = new Uint8Array(96).fill(17);
      await expect(nativeProof('cpu', {
        root, credential: '12'.repeat(28), account: 1, signal: new AbortController().signal, pairing: PAIRING,
      })).rejects.toThrow('nativeUnavailable');
      expect(contains).toHaveBeenCalledTimes(2);
      expect(port.postMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'hello' }));
      expect(root.every(byte => !byte)).toBe(true);
      expect(port.disconnect).toHaveBeenCalledOnce();
    } finally { decrypt.mockRestore(); }
  });

  // Consent covers one pairing. A pairing replaced or forgotten from another
  // wallet tab must never receive the decrypted key of a pending request.
  describe('consent bound to one pairing', () => {
    const consented = 'ab'.repeat(16);
    const hostKey = () => crypto.subtle.importKey('raw', new Uint8Array(32).fill(3), 'HKDF', false, ['deriveKey']);
    async function authenticatedHello() {
      const ready = new TextEncoder().encode(JSON.stringify({ available: true, cuda: true }));
      return vi.spyOn(crypto.subtle, 'decrypt').mockResolvedValueOnce(ready.buffer);
    }
    const proves = (port: ReturnType<typeof maliciousHost>['port']) =>
      port.postMessage.mock.calls.filter(([packet]) => (packet as unknown as { type: string }).type === 'prove');

    it('refuses a proof when another tab replaced the consented pairing', async () => {
      const { port, connectNative } = maliciousHost();
      vi.mocked(getPrivate).mockResolvedValue(STORED(await hostKey(), 'cd'.repeat(16)));
      const decrypt = await authenticatedHello();
      try {
        const root = new Uint8Array(96).fill(17);
        await expect(nativeProof('cpu', {
          root, credential: '12'.repeat(28), account: 1, signal: new AbortController().signal, pairing: consented,
        })).rejects.toThrow('nativeChanged');
        expect(proves(port)).toEqual([]);
        expect(connectNative).not.toHaveBeenCalled();
        expect(root.every(byte => !byte)).toBe(true);
      } finally { decrypt.mockRestore(); }
    });

    it.each(['forgotten', 'replaced'] as const)('sends no key when the pairing is %s during the handshake', async change => {
      const { port } = maliciousHost();
      const key = await hostKey();
      vi.mocked(getPrivate).mockResolvedValueOnce(STORED(key, consented))
        .mockResolvedValue(change === 'forgotten' ? undefined : STORED(key, 'cd'.repeat(16)));
      const decrypt = await authenticatedHello();
      try {
        const root = new Uint8Array(96).fill(17);
        await expect(nativeProof('cpu', {
          root, credential: '12'.repeat(28), account: 1, signal: new AbortController().signal, pairing: consented,
        })).rejects.toThrow('nativeChanged');
        expect(port.postMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'hello' }));
        expect(proves(port)).toEqual([]);
        expect(root.every(byte => !byte)).toBe(true);
        expect(port.disconnect).toHaveBeenCalledOnce();
      } finally { decrypt.mockRestore(); }
    });

    it('reports the stored pairing id with an authenticated status', async () => {
      maliciousHost();
      vi.mocked(getPrivate).mockResolvedValue(STORED(await hostKey(), consented));
      const decrypt = await authenticatedHello();
      try {
        expect(await getNativeStatus()).toEqual({ paired: true, available: true, cuda: true, pairing: consented });
      } finally { decrypt.mockRestore(); }
    });

    it.each([
      ['a bare legacy key', async () => hostKey()],
      ['a malformed id', async () => STORED(await hostKey(), 'XY')],
    ])('treats %s as unpaired and launches nothing', async (_, stored) => {
      const { connectNative } = maliciousHost();
      vi.mocked(getPrivate).mockResolvedValue(await stored());
      expect(await getNativeStatus()).toEqual({ paired: false, available: false, cuda: false });
      expect(connectNative).not.toHaveBeenCalled();
    });

    // The relay posts the sealed request through the dashboard. Only the relay
    // knows whether it reached the helper: `unsent` says it did not.
    function relayHost(answer: () => Record<string, unknown>) {
      const { port, messages, contains } = maliciousHost(true);
      vi.stubGlobal('chrome', { permissions: { contains }, runtime: { id: 'a'.repeat(32) } });
      const reply = (value: Record<string, unknown>) => { for (const receive of [...messages]) receive({ type: 'native-response', ...value }); };
      port.postMessage.mockImplementation((sent: unknown) => {
        const message = sent as { packet: { type: string; nonce?: string } };
        if (message.packet.type === 'hello') {
          queueMicrotask(() => reply({ packet: { type: 'ready', nonce: message.packet.nonce, data: '00'.repeat(28) } }));
        } else {
          const value = answer();
          queueMicrotask(() => reply(value));
        }
      });
      return port;
    }

    it('names a pairing change when the dashboard relay refuses the sealed request unsent', async () => {
      const port = relayHost(() => ({ unsent: true }));
      const key = await hostKey();
      vi.mocked(getPrivate).mockResolvedValueOnce(STORED(key, consented)).mockResolvedValueOnce(STORED(key, consented))
        .mockResolvedValue(undefined);
      const decrypt = await authenticatedHello();
      try {
        const root = new Uint8Array(96).fill(17);
        await expect(nativeProof('cpu', {
          root, credential: '12'.repeat(28), account: 1, signal: new AbortController().signal,
          relayPort: port as unknown as chrome.runtime.Port, pairing: consented,
        })).rejects.toThrow('nativeChanged');
        expect(root.every(byte => !byte)).toBe(true);
      } finally { decrypt.mockRestore(); }
    });

    it('reports an unsent relay refusal as unavailable while the pairing still matches', async () => {
      const port = relayHost(() => ({ unsent: true }));
      vi.mocked(getPrivate).mockResolvedValue(STORED(await hostKey(), consented));
      const decrypt = await authenticatedHello();
      try {
        await expect(nativeProof('cpu', {
          root: new Uint8Array(96).fill(17), credential: '12'.repeat(28), account: 1, signal: new AbortController().signal,
          relayPort: port as unknown as chrome.runtime.Port, pairing: consented,
        })).rejects.toThrow('nativeUnavailable');
      } finally { decrypt.mockRestore(); }
    });

    // Once the sealed request has left, a later disconnect cannot tell whether
    // the helper received the key. Never claim it was not sent.
    it.each(['direct', 'relay'] as const)('reports delivery as uncertain when the pairing is forgotten after a full %s send', async transport => {
      const key = await hostKey();
      vi.mocked(getPrivate).mockResolvedValue(STORED(key, consented));
      const forget = () => { vi.mocked(getPrivate).mockResolvedValue(undefined); };
      let port: ReturnType<typeof maliciousHost>['port'];
      if (transport === 'relay') port = relayHost(() => { forget(); return {}; });
      else {
        const host = maliciousHost(true);
        port = host.port;
        const disconnects = new Set<() => void>();
        port.onDisconnect = { addListener: vi.fn((fn: () => void) => disconnects.add(fn)), removeListener: vi.fn((fn: () => void) => disconnects.delete(fn)) };
        port.postMessage.mockImplementation((sent: unknown) => {
          const packet = sent as { type: string; nonce?: string };
          if (packet.type === 'hello') queueMicrotask(() => { for (const receive of [...host.messages]) receive({ type: 'ready', nonce: packet.nonce, data: '00'.repeat(28) }); });
          else {
            // The helper holds the complete sealed request, then the pairing
            // is forgotten in another window and the helper goes away.
            forget();
            queueMicrotask(() => { for (const gone of [...disconnects]) gone(); });
          }
        });
      }
      const decrypt = await authenticatedHello();
      try {
        const root = new Uint8Array(96).fill(17);
        const outcome = nativeProof('cpu', {
          root, credential: '12'.repeat(28), account: 1, signal: new AbortController().signal, pairing: consented,
          ...(transport === 'relay' && { relayPort: port as unknown as chrome.runtime.Port }),
        });
        await expect(outcome).rejects.toThrow('nativeUncertain');
        const posted = port.postMessage.mock.calls.map(([sent]) => {
          const value = sent as unknown as { type: string; packet?: { type: string } };
          return value.packet?.type ?? value.type;
        });
        expect(posted).toEqual(['hello', 'prove']);
        expect(root.every(byte => !byte)).toBe(true);
      } finally { decrypt.mockRestore(); }
    });

    it('refuses a native proof without a consented pairing', async () => {
      const { port, connectNative } = maliciousHost();
      vi.mocked(getPrivate).mockResolvedValue(STORED(await hostKey(), consented));
      const root = new Uint8Array(96).fill(17);
      await expect(nativeProof('cpu', {
        root, credential: '12'.repeat(28), account: 1, signal: new AbortController().signal,
      } as Parameters<typeof nativeProof>[1])).rejects.toThrow('nativeChanged');
      expect(connectNative).not.toHaveBeenCalled();
      expect(port.postMessage).not.toHaveBeenCalled();
      expect(root.every(byte => !byte)).toBe(true);
    });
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
    vi.mocked(getPrivate).mockResolvedValue(await paired());
    const input = { root: new Uint8Array(96).fill(17), credential: '12'.repeat(28), account: 1, signal: new AbortController().signal, pairing: PAIRING };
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
    vi.mocked(getPrivate).mockResolvedValue(await paired());
    const controller = new AbortController();
    if (cause === 'revoked') contains.mockResolvedValue(false);
    const pending = nativeProof('cuda', {
      root: new Uint8Array(96).fill(17), credential: '12'.repeat(28), account: 1,
      signal: controller.signal, relayPort: port as unknown as chrome.runtime.Port, pairing: PAIRING,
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
