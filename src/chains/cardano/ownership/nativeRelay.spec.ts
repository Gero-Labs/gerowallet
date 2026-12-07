import { afterEach, describe, expect, it, vi } from 'vitest';
import { openNativeFrame } from './nativeFrame';
import { nativeRelay } from './nativeRelay';
import type { NativeEnvelope } from './protocol';

vi.mock('./nativeFrame', () => ({ openNativeFrame: vi.fn() }));

const hello = { type: 'hello', v: 1, method: 'cpu', nonce: '04' + 'ab'.repeat(64) } as const;
// Exercise both inclusive host envelope limits. Only the worker authenticates their contents.
const ready = { type: 'ready', nonce: '04' + 'cd'.repeat(64), data: '12'.repeat(28) };
const prove = { type: 'prove', data: '34'.repeat(12 + 186 + 16) } as const;
const result = { type: 'result', data: '56'.repeat(2048) };
const failure = { type: 'native-response' };

function event() {
  const listeners = new Set<(value: unknown) => void>();
  return {
    addListener: (fn: (value: unknown) => void) => listeners.add(fn),
    removeListener: (fn: (value: unknown) => void) => listeners.delete(fn),
    emit: (value?: unknown) => listeners.forEach(fn => fn(value)),
    listeners,
  };
}

function fixture(method: 'cpu' | 'cuda' = 'cpu') {
  const contains = vi.fn(async () => true);
  vi.stubGlobal('chrome', { runtime: {}, permissions: { contains } });
  const dashboard = { postMessage: vi.fn() };
  const host = { onMessage: event(), onDisconnect: event(), postMessage: vi.fn() };
  const frame = { port: host as unknown as chrome.runtime.Port, close: vi.fn() };
  vi.mocked(openNativeFrame).mockResolvedValue(frame);
  const relay = nativeRelay(dashboard as unknown as chrome.runtime.Port, method);
  const expectClosed = () => {
    expect(vi.mocked(openNativeFrame).mock.calls[0][0].aborted).toBe(true);
    expect(frame.close).toHaveBeenCalledOnce();
    expect(host.onMessage.listeners.size).toBe(0);
    expect(host.onDisconnect.listeners.size).toBe(0);
  };
  return { relay, dashboard, host, frame, contains, expectClosed };
}

describe('one-shot ownership native relay', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

  it.each(['cpu', 'cuda'] as const)('relays just the public keys and sealed %s packets once', async method => {
    const { relay, dashboard, host, contains, expectClosed } = fixture(method);
    const extra = { password: 'secret', root: [1, 2, 3], proof: 'plaintext', host: 'untrusted' };
    await relay.forward({ ...hello, method, ...extra });
    host.onMessage.emit({ ...ready, ...extra });
    await relay.forward({ ...prove, ...extra });
    host.onMessage.emit({ ...result, nonce: ready.nonce, ...extra });
    host.onMessage.emit(result);
    host.onDisconnect.emit();
    await relay.forward(hello);
    relay.close();

    expect(openNativeFrame).toHaveBeenCalledOnce();
    expect(contains).toHaveBeenCalledExactlyOnceWith({ permissions: ['nativeMessaging'] });
    expect(host.postMessage.mock.calls).toEqual([[{ ...hello, method }], [prove]]);
    expect(dashboard.postMessage.mock.calls).toEqual([
      [{ type: 'native-response', packet: ready }],
      [{ type: 'native-response', packet: result }],
    ]);
    expectClosed();
  });

  it.each([
    null, prove, { ...hello, v: 2 }, { ...hello, method: 'cuda' }, { ...hello, method: 'status' },
    { ...hello, nonce: '02' + 'ab'.repeat(64) }, { ...hello, nonce: hello.nonce.toUpperCase() },
    { ...hello, nonce: hello.nonce.slice(0, -1) }, { ...hello, nonce: hello.nonce + '0' },
  ])('rejects malformed or unauthorized first requests before opening a frame (#%#)', async packet => {
    const { relay, dashboard } = fixture();
    await relay.forward(packet as NativeEnvelope);
    await relay.forward(hello);
    expect(openNativeFrame).not.toHaveBeenCalled();
    expect(dashboard.postMessage).toHaveBeenCalledExactlyOnceWith(failure);
  });

  it('rejects a non-proof method even if it matches the supplied selection at runtime', async () => {
    const method = 'status' as Parameters<typeof nativeRelay>[1];
    const { relay, dashboard } = fixture(method);
    await relay.forward({ ...hello, method });
    expect(openNativeFrame).not.toHaveBeenCalled();
    expect(dashboard.postMessage).toHaveBeenCalledExactlyOnceWith(failure);
  });

  it.each([
    hello, { ...prove, data: prove.data.slice(1) }, { ...prove, data: prove.data + 'a' },
    { ...prove, data: 'xx'.repeat(214) }, { ...prove, data: 'FF'.repeat(214) },
    { type: 'prove', data: [1, 2] }, { type: 'prove', root: 'plaintext' },
  ])('rejects malformed or repeated requests after ready (#%#)', async packet => {
    const { relay, dashboard, host, contains, expectClosed } = fixture();
    await relay.forward(hello);
    host.onMessage.emit(ready);
    await relay.forward(packet as NativeEnvelope);
    await relay.forward(prove);
    expect(host.postMessage).toHaveBeenCalledExactlyOnceWith(hello);
    expect(contains).not.toHaveBeenCalled();
    expect(dashboard.postMessage).toHaveBeenLastCalledWith(failure);
    expectClosed();
  });

  it.each([
    null, result, { ...ready, nonce: 1 }, { ...ready, nonce: ready.nonce.slice(2) },
    { ...ready, nonce: '05' + 'ab'.repeat(64) }, { ...ready, data: '' }, { ...ready, data: 'plaintext' },
    { ...ready, data: 'ab'.repeat(27) }, { ...ready, data: ready.data + 'a' },
    { ...ready, data: result.data + '00' }, { ...ready, data: [1, 2] },
  ])('discards invalid or out-of-order host handshakes (#%#)', async packet => {
    const { relay, dashboard, host, expectClosed } = fixture();
    await relay.forward(hello);
    host.onMessage.emit(packet);
    host.onMessage.emit(ready);
    expect(dashboard.postMessage).toHaveBeenCalledExactlyOnceWith(failure);
    expectClosed();
  });

  it.each([
    ready, { ...result, data: result.data + '00' }, { ...result, data: 'clear text' },
    { ...result, data: 'ab'.repeat(27) }, { ...result, data: result.data.slice(1) },
  ])(
    'discards malformed results and replayed handshakes (#%#)', async packet => {
      const { relay, dashboard, host, expectClosed } = fixture();
      await relay.forward(hello);
      host.onMessage.emit(ready);
      await relay.forward(prove);
      host.onMessage.emit(packet);
      expect(dashboard.postMessage).toHaveBeenLastCalledWith(failure);
      expectClosed();
    },
  );

  it.each(['cancel', 'second hello'] as const)('closes a late frame without sending hello after %s', async action => {
    const { relay, dashboard, host, frame, expectClosed } = fixture();
    const opening = Promise.withResolvers<typeof frame>();
    vi.mocked(openNativeFrame).mockReturnValueOnce(opening.promise);
    const pending = relay.forward(hello);
    if (action === 'cancel') relay.close();
    else await relay.forward(hello);
    opening.resolve(frame);
    await pending;
    expect(openNativeFrame).toHaveBeenCalledOnce();
    expect(host.postMessage).not.toHaveBeenCalled();
    if (action === 'cancel') expect(dashboard.postMessage).not.toHaveBeenCalled();
    else expect(dashboard.postMessage).toHaveBeenCalledExactlyOnceWith(failure);
    expectClosed();
  });

  it('forwards only the validated values if a local listener mutates the packets during either await', async () => {
    const { relay, host, frame, contains, expectClosed } = fixture();
    const opening = Promise.withResolvers<typeof frame>();
    vi.mocked(openNativeFrame).mockReturnValueOnce(opening.promise);
    const initial: NativeEnvelope = { ...hello };
    const connecting = relay.forward(initial);
    initial.nonce = 'unvalidated replacement';
    opening.resolve(frame);
    await connecting;
    host.onMessage.emit(ready);

    const permission = Promise.withResolvers<boolean>();
    contains.mockReturnValueOnce(permission.promise);
    const request: NativeEnvelope = { ...prove };
    const sending = relay.forward(request);
    request.data = 'unsealed replacement';
    permission.resolve(true);
    await sending;
    host.onMessage.emit(result);
    expect(host.postMessage.mock.calls).toEqual([[hello], [prove]]);
    expectClosed();
  });

  it('reports a disconnect between exchanges when the worker asks to prove', async () => {
    const { relay, dashboard, host, contains, expectClosed } = fixture();
    await relay.forward(hello);
    host.onMessage.emit(ready);
    host.onDisconnect.emit();
    expectClosed();
    expect(dashboard.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'native-response', packet: ready });
    await relay.forward(prove);
    await relay.forward(prove);
    expect(dashboard.postMessage).toHaveBeenCalledTimes(2);
    expect(dashboard.postMessage).toHaveBeenLastCalledWith(failure);
    expect(contains).not.toHaveBeenCalled();
    expect(host.postMessage).toHaveBeenCalledExactlyOnceWith(hello);
    expect(openNativeFrame).toHaveBeenCalledOnce();
    expectClosed();
  });

  it.each(['revoked', 'throws', 'cancel', 'disconnect', 'duplicate prove', 'early result'] as const)(
    'withholds ciphertext if the permission check is interrupted or fails (%s)', async action => {
      const { relay, dashboard, host, contains, expectClosed } = fixture();
      await relay.forward(hello);
      host.onMessage.emit(ready);
      const permission = Promise.withResolvers<boolean>();
      contains.mockReturnValueOnce(permission.promise);
      const pending = relay.forward(prove);
      expect(contains).toHaveBeenCalledOnce();
      expect(host.postMessage).toHaveBeenCalledExactlyOnceWith(hello);
      if (action === 'cancel') relay.close();
      if (action === 'disconnect') host.onDisconnect.emit();
      if (action === 'duplicate prove') await relay.forward(prove);
      if (action === 'early result') host.onMessage.emit(result);
      if (action === 'throws') permission.reject(new Error('private details'));
      else permission.resolve(action !== 'revoked');
      await pending;
      expect(host.postMessage).toHaveBeenCalledExactlyOnceWith(hello);
      if (action === 'cancel') expect(dashboard.postMessage).toHaveBeenCalledOnce();
      else expect(dashboard.postMessage).toHaveBeenLastCalledWith(failure);
      expectClosed();
    },
  );

  it.each(['frame', 'host', 'dashboard'] as const)('cleans up when the %s fails without forwarding errors', async side => {
    const { relay, dashboard, host, expectClosed } = fixture();
    const fail = () => { throw new Error('private details'); };
    if (side === 'frame') vi.mocked(openNativeFrame).mockImplementationOnce(fail);
    if (side === 'host') host.postMessage.mockImplementationOnce(fail);
    if (side === 'dashboard') dashboard.postMessage.mockImplementationOnce(fail);
    await relay.forward(hello);
    host.onMessage.emit(ready);
    if (side === 'dashboard') expect(dashboard.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'native-response', packet: ready });
    else expect(dashboard.postMessage).toHaveBeenCalledExactlyOnceWith(failure);
    if (side !== 'frame') expectClosed();
  });
});
