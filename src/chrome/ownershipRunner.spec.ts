import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acceptMidnightProverPort, resetDeviceProverForTests } from '@/chains/midnight/midnightDeviceProver';
import { MIDNIGHT_PROVER_DOCUMENT, MIDNIGHT_PROVER_PORT } from '@/chains/midnight/midnightDeviceProverProtocol';
import { runOwnershipProof } from './ownershipRunner';
import { OWNERSHIP_TIMEOUT_MS } from '@/chains/cardano/ownership/protocol';
import { nativeProof } from '@/chains/cardano/ownership/nativeClient';

vi.mock('@/chains/cardano/ownership/buildFlags', () => ({ NATIVE_OWNERSHIP_ENABLED: true }));
vi.mock('@/chains/cardano/ownership/nativeClient', () => ({ nativeProof: vi.fn() }));

function event() {
  const listeners = new Set<(...args: unknown[]) => void>();
  return {
    addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
    fire: (...args: unknown[]) => listeners.forEach(fn => fn(...args)),
    count: () => listeners.size,
  };
}

const credential = 'ab'.repeat(28);
function fixture() {
  const controller = new AbortController();
  const input = {
    root: new Uint8Array(96).fill(19), account: 2, credential, signal: controller.signal, onProgress: vi.fn(), pairing: '5a'.repeat(16),
  };
  const onMessage = event();
  const onDisconnect = event();
  const postMessage = vi.fn();
  const url = 'chrome-extension://gero/' + MIDNIGHT_PROVER_DOCUMENT;
  vi.stubGlobal('chrome', { runtime: { id: 'gero', getURL: path => 'chrome-extension://gero/' + path },
    offscreen: { createDocument: vi.fn() } });
  expect(acceptMidnightProverPort({
    name: MIDNIGHT_PROVER_PORT, sender: { id: 'gero', url }, onMessage, onDisconnect, postMessage,
  } as unknown as chrome.runtime.Port)).toBe(true);
  return { controller, input, onMessage, onDisconnect, postMessage };
}

describe('local ownership worker transport', () => {
  it.each(['cpu', 'cuda'] as const)('requires independent verification of the %s proof and never forwards the key', async method => {
    const { input, onMessage, postMessage } = fixture();
    const result = { challenge: 'ff'.repeat(58), proof: '01'.repeat(292) };
    vi.mocked(nativeProof).mockImplementationOnce(async (_, job) => {
      job.root.fill(0);
      return result;
    });
    const run = runOwnershipProof({ ...input, method });
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledOnce());
    const job = postMessage.mock.calls[0][0];
    expect(job).toEqual({ type: 'ownership-verify', id: expect.any(Number), credential, ...result });
    expect(input.root.every(byte => !byte)).toBe(true);
    onMessage.fire({ type: 'ownership-result', id: job.id, ok: false, error: 'failed' });
    await expect(run).rejects.toThrow('failed');
  });
  it('stops before browser proving when pairing fails', async () => {
    const { input, postMessage } = fixture();
    vi.mocked(nativeProof).mockRejectedValueOnce(new Error('nativeUnavailable'));
    await expect(runOwnershipProof({ ...input, method: 'cpu' })).rejects.toThrow('nativeUnavailable');
    expect(input.root.every(byte => !byte)).toBe(true);
    expect(postMessage).not.toHaveBeenCalled();
  });
  it('refuses a native method with no consented pairing before contacting the helper', async () => {
    const { input, postMessage } = fixture();
    await expect(runOwnershipProof({ ...input, method: 'cuda', pairing: undefined })).rejects.toThrow('nativeChanged');
    expect(nativeProof).not.toHaveBeenCalled();
    expect(input.root.every(byte => !byte)).toBe(true);
    expect(postMessage).not.toHaveBeenCalled();
  });
  beforeEach(() => { resetDeviceProverForTests(); vi.mocked(nativeProof).mockReset(); });
  afterEach(() => { resetDeviceProverForTests(); vi.unstubAllGlobals(); });
  it('uses the authenticated document, releases the root immediately and accepts only its own request', async () => {
    const { input, onMessage, postMessage } = fixture();
    const run = runOwnershipProof(input);
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledOnce());
    const job = postMessage.mock.calls[0][0];
    expect(job).toMatchObject({ type: 'ownership-prove', credential, account: 2 });
    expect(job.root.every(byte => byte === 0)).toBe(true);
    expect(input.root.every(byte => byte === 0)).toBe(true);
    onMessage.fire({ type: 'progress', id: 99, stage: 'prove', fraction: 0 });
    onMessage.fire({ type: 'progress', id: job.id, stage: 'secret', fraction: 0 });
    onMessage.fire({ type: 'progress', id: job.id, stage: 'prove', fraction: 0.5 });
    expect(input.onProgress.mock.calls).toEqual([['prove', 0.5]]);
    onMessage.fire({ type: 'ownership-result', id: job.id, credential, ok: true });
    await expect(run).resolves.toBeUndefined();
    expect(onMessage.count()).toBe(1); // The shared port's own listener remains.
  });
  it('refuses overlapping jobs without keeping another root in memory and cancels the right worker', async () => {
    const { input, controller, postMessage } = fixture();
    const run = runOwnershipProof(input);
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledOnce());
    const other = new Uint8Array(96).fill(43);
    await expect(runOwnershipProof({ ...input, root: other })).rejects.toThrow('busy');
    const nativeRoot = new Uint8Array(96).fill(42);
    await expect(runOwnershipProof({ ...input, method: 'cuda', root: nativeRoot })).rejects.toThrow('busy');
    expect(nativeRoot.every(byte => !byte)).toBe(true);
    expect(nativeProof).not.toHaveBeenCalled();
    expect(other.every(byte => byte === 0)).toBe(true);
    controller.abort();
    await expect(run).rejects.toThrow('cancelled');
    expect(postMessage).toHaveBeenLastCalledWith({ type: 'ownership-cancel', id: postMessage.mock.calls[0][0].id });
  });
  it('reserves the document before native key transfer and through independent verification', async () => {
    const { input, onMessage, postMessage } = fixture();
    const native = Promise.withResolvers<{ proof: string; challenge: string }>();
    vi.mocked(nativeProof).mockReturnValueOnce(native.promise);
    const run = runOwnershipProof({ ...input, method: 'cpu' });
    await vi.waitFor(() => expect(nativeProof).toHaveBeenCalledOnce());
    const overlapping = () => runOwnershipProof({ ...input, method: 'cuda', root: new Uint8Array(96).fill(5) });
    await expect(overlapping()).rejects.toThrow('busy');
    native.resolve({ proof: 'ab'.repeat(292), challenge: 'ff'.repeat(58) });
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledOnce());
    await expect(overlapping()).rejects.toThrow('busy');
    expect(nativeProof).toHaveBeenCalledOnce();
    onMessage.fire({ type: 'ownership-result', id: postMessage.mock.calls[0][0].id, credential, ok: true });
    await run;
  });
  it('never contacts the helper when the verifier is unavailable', async () => {
    const { input } = fixture();
    vi.stubGlobal('chrome', { runtime: {} });
    await expect(runOwnershipProof({ ...input, method: 'cpu' })).rejects.toThrow('unavailable');
    expect(nativeProof).not.toHaveBeenCalled();
    expect(input.root.every(byte => !byte)).toBe(true);
  });
  it('cancels the helper when the reserved document disappears', async () => {
    const { input, onDisconnect, postMessage } = fixture();
    vi.mocked(nativeProof).mockImplementationOnce((_, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('cancelled')));
    }));
    const run = runOwnershipProof({ ...input, method: 'cuda' });
    await vi.waitFor(() => expect(nativeProof).toHaveBeenCalledOnce());
    onDisconnect.fire();
    await expect(run).rejects.toThrow('unavailable');
    expect(postMessage).not.toHaveBeenCalled();
    expect(input.root.every(byte => !byte)).toBe(true);
  });
  it('spends a single 30-minute budget across proving and verification', async () => {
    vi.useFakeTimers();
    try {
      const { input, postMessage } = fixture();
      const native = Promise.withResolvers<{ proof: string; challenge: string }>();
      vi.mocked(nativeProof).mockReturnValueOnce(native.promise);
      const run = expect(runOwnershipProof({ ...input, method: 'cpu' })).rejects.toThrow('timeout');
      await vi.advanceTimersByTimeAsync(OWNERSHIP_TIMEOUT_MS - 1);
      expect(postMessage).not.toHaveBeenCalled();
      native.resolve({ proof: 'ab'.repeat(292), challenge: 'ff'.repeat(58) });
      await vi.advanceTimersByTimeAsync(0);
      expect(postMessage).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      await run;
      expect(postMessage).toHaveBeenLastCalledWith({ type: 'ownership-cancel', id: postMessage.mock.calls[0][0].id });
      expect(input.root.every(byte => !byte)).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  it('rejects a mismatched verified credential', async () => {
    const { input, postMessage, onMessage } = fixture();
    const run = runOwnershipProof(input);
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledOnce());
    onMessage.fire({ type: 'ownership-result', id: postMessage.mock.calls[0][0].id, credential: 'cc'.repeat(28), ok: true });
    await expect(run).rejects.toThrow('failed');
  });
  it.each(['abort', 'timeout'])('wipes a root while document startup hangs (%s) and ignores late ports', async reason => {
    vi.useFakeTimers();
    try {
      const { input, controller } = fixture();
      resetDeviceProverForTests();
      const contexts = Promise.withResolvers<unknown[]>();
      vi.stubGlobal('chrome', { runtime: { getContexts: () => contexts.promise, getURL: s => s },
        offscreen: { createDocument: vi.fn() } });
      const run = expect(runOwnershipProof(input)).rejects.toThrow('unavailable');
      await vi.advanceTimersByTimeAsync(1);
      if (reason === 'abort') controller.abort();
      else await vi.advanceTimersByTimeAsync(30_000);
      await run;
      expect(input.root.every(byte => byte === 0)).toBe(true);
      const late = fixture();
      contexts.resolve([{}]);
      await vi.advanceTimersByTimeAsync(1);
      expect(late.postMessage).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('fails closed on disconnect and wipes even a pre-cancelled request', async () => {
    const { input, controller, onDisconnect, postMessage } = fixture();
    const run = runOwnershipProof(input);
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledOnce());
    onDisconnect.fire();
    await expect(run).rejects.toThrow('unavailable');
    controller.abort();
    input.root.fill(53);
    await expect(runOwnershipProof(input)).rejects.toThrow();
    expect(input.root.every(byte => byte === 0)).toBe(true);
    expect(postMessage).toHaveBeenCalledOnce();
  });
});
