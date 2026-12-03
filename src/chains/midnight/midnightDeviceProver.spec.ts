import { LEDGER8_PROTOCOL_VERSION as L8, LEDGER9_PROTOCOL_VERSION_SAMPLE as L9, useMidnightChains } from '@test/helpers/midnightChains';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  acceptMidnightProverPort,
  DAPP_BROWSER_LOAD_TIMEOUT_MS,
  DappBrowserProvingError,
  DeviceProvingError,
  isRetryableDappBrowserError,
  makeDappBrowserProvingProvider,
  makeDeviceProvingProvider,
  resetDeviceProverForTests,
} from './midnightDeviceProver';
import { deleteDappJob, stageDappJob } from './midnightDappProvingStaging';
import {
  base64ToBytes,
  bytesToBase64,
  decodeCheckResult,
  encodeCheckResult,
  MIDNIGHT_PROVER_DOCUMENT,
  MIDNIGHT_PROVER_PORT,
  type MidnightProverReply,
  type MidnightProverRequest,
} from './midnightDeviceProverProtocol';
import { walletProverFor } from './midnightProvingTarget';

vi.mock('./midnightDappProvingStaging', () => ({
  stageDappJob: vi.fn(),
  deleteDappJob: vi.fn(),
}));

const EXTENSION_ID = 'gero-test-extension';
const DOCUMENT_URL = `chrome-extension://${EXTENSION_ID}/${MIDNIGHT_PROVER_DOCUMENT}`;

/** A fake runtime port: records what the background posts, lets the test reply. */
function fakePort(sender: Partial<chrome.runtime.MessageSender>, name = MIDNIGHT_PROVER_PORT) {
  const messageListeners: Array<(message: MidnightProverReply) => void> = [];
  const disconnectListeners: Array<() => void> = [];
  const posted: MidnightProverRequest[] = [];
  const port = {
    name,
    sender,
    postMessage: vi.fn((message: MidnightProverRequest) => { posted.push(message); }),
    disconnect: vi.fn(() => disconnectListeners.forEach((l) => l())),
    onMessage: { addListener: (l: (message: MidnightProverReply) => void) => messageListeners.push(l) },
    onDisconnect: { addListener: (l: () => void) => disconnectListeners.push(l) },
  } as unknown as chrome.runtime.Port & { postMessage: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> };
  return {
    port,
    posted,
    reply: (message: MidnightProverReply) => messageListeners.forEach((l) => l(message)),
    drop: () => disconnectListeners.forEach((l) => l()),
  };
}

const ownSender = { id: EXTENSION_ID, url: DOCUMENT_URL };

describe('midnightDeviceProverProtocol', () => {
  it('round-trips bytes through base64, including large buffers', () => {
    const bytes = new Uint8Array(100_000).map((_, i) => (i * 31) & 0xff);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });

  it('carries check results (bigints and gaps) through JSON', () => {
    const result = [1n, undefined, 2n ** 200n];
    expect(decodeCheckResult(JSON.parse(JSON.stringify(encodeCheckResult(result))))).toEqual(result);
  });
});

describe('midnightDeviceProver', () => {
  let createDocument: ReturnType<typeof vi.fn>;
  let closeDocument: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetDeviceProverForTests();
    createDocument = vi.fn().mockResolvedValue(undefined);
    closeDocument = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', {
      runtime: {
        id: EXTENSION_ID,
        getURL: (path: string) => `chrome-extension://${EXTENSION_ID}/${path}`,
        getContexts: vi.fn().mockResolvedValue([]),
      },
      offscreen: { createDocument, closeDocument, Reason: { WORKERS: 'WORKERS' } },
    });
  });

  afterEach(() => {
    resetDeviceProverForTests();
    vi.unstubAllGlobals();
  });

  it('accepts only its own offscreen document, never a content script or another page', () => {
    const fromContentScript = fakePort({ id: EXTENSION_ID, url: DOCUMENT_URL, tab: { id: 1 } as chrome.tabs.Tab });
    expect(acceptMidnightProverPort(fromContentScript.port)).toBe(true);
    expect(fromContentScript.port.disconnect).toHaveBeenCalled();

    const fromOtherPage = fakePort({ id: EXTENSION_ID, url: `chrome-extension://${EXTENSION_ID}/sidepanel/index.html` });
    acceptMidnightProverPort(fromOtherPage.port);
    expect(fromOtherPage.port.disconnect).toHaveBeenCalled();

    const fromOtherExtension = fakePort({ id: 'someone-else', url: DOCUMENT_URL });
    acceptMidnightProverPort(fromOtherExtension.port);
    expect(fromOtherExtension.port.disconnect).toHaveBeenCalled();

    const unrelated = fakePort(ownSender, 'mini-gero-dapp-channel:3');
    expect(acceptMidnightProverPort(unrelated.port)).toBe(false);
    expect(unrelated.port.disconnect).not.toHaveBeenCalled();
  });

  it('refuses a Zswap or contract circuit for a fee-only provider before sending any preimage', async () => {
    const provider = makeDeviceProvingProvider({ shielded: false });
    await expect(provider.prove(new Uint8Array([1]), 'midnight/zswap/spend')).rejects.toBeInstanceOf(DeviceProvingError);
    await expect(provider.check(new Uint8Array([1]), 'my-contract/transfer')).rejects.toBeInstanceOf(DeviceProvingError);
    expect(createDocument).not.toHaveBeenCalled();
  });

  it('opens the offscreen document, proves over the port and returns the proof', async () => {
    const remote = fakePort(ownSender);
    createDocument.mockImplementation(async () => { acceptMidnightProverPort(remote.port); });
    const provider = makeDeviceProvingProvider({ shielded: false });
    const proving = provider.prove(new Uint8Array([9, 8, 7]), 'midnight/dust/spend', 42n);
    await vi.waitFor(() => expect(remote.posted).toHaveLength(1));
    const request = remote.posted[0];
    expect(request).toMatchObject({ type: 'prove', keyLocation: 'midnight/dust/spend', shielded: false, overwriteBindingInput: '42' });
    expect(request.type === 'prove' && base64ToBytes(request.preimage)).toEqual(new Uint8Array([9, 8, 7]));
    expect(createDocument).toHaveBeenCalledWith(expect.objectContaining({ url: MIDNIGHT_PROVER_DOCUMENT, reasons: ['WORKERS'] }));
    remote.reply({ type: 'busy' });
    remote.reply({ type: 'result', id: (request as { id: number }).id, ok: true, proof: bytesToBase64(new Uint8Array([1, 2, 3])) });
    await expect(proving).resolves.toEqual(new Uint8Array([1, 2, 3]));
  });

  it('allows the Zswap circuits only for a shielded provider', async () => {
    const remote = fakePort(ownSender);
    acceptMidnightProverPort(remote.port);
    const proving = makeDeviceProvingProvider({ shielded: true }).prove(new Uint8Array([1]), 'midnight/zswap/output');
    await vi.waitFor(() => expect(remote.posted).toHaveLength(1));
    expect(remote.posted[0]).toMatchObject({ keyLocation: 'midnight/zswap/output', shielded: true });
    remote.reply({ type: 'result', id: (remote.posted[0] as { id: number }).id, ok: true, proof: bytesToBase64(new Uint8Array([5])) });
    await expect(proving).resolves.toEqual(new Uint8Array([5]));
  });

  it('turns a prover error into a DeviceProvingError, and fails in-flight proofs when the document goes away', async () => {
    const remote = fakePort(ownSender);
    acceptMidnightProverPort(remote.port);
    const provider = makeDeviceProvingProvider({ shielded: false });
    const first = provider.prove(new Uint8Array([1]), 'midnight/dust/spend');
    await vi.waitFor(() => expect(remote.posted).toHaveLength(1));
    remote.reply({ type: 'result', id: (remote.posted[0] as { id: number }).id, ok: false, error: 'Proving key dust-9-spend.prover does not match its pinned hash' });
    await expect(first).rejects.toThrow(/On-device proving failed: Proving key .* pinned hash/);

    const second = provider.prove(new Uint8Array([2]), 'midnight/dust/spend');
    await vi.waitFor(() => expect(remote.posted).toHaveLength(2));
    remote.drop();
    await expect(second).rejects.toBeInstanceOf(DeviceProvingError);
  });

  it('runs one proof at a time', async () => {
    const remote = fakePort(ownSender);
    acceptMidnightProverPort(remote.port);
    const provider = makeDeviceProvingProvider({ shielded: false });
    const a = provider.prove(new Uint8Array([1]), 'midnight/dust/spend');
    const b = provider.prove(new Uint8Array([2]), 'midnight/dust/spend');
    await vi.waitFor(() => expect(remote.posted).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 10));
    expect(remote.posted).toHaveLength(1);
    remote.reply({ type: 'result', id: (remote.posted[0] as { id: number }).id, ok: true, proof: bytesToBase64(new Uint8Array([1])) });
    await a;
    await vi.waitFor(() => expect(remote.posted).toHaveLength(2));
    remote.reply({ type: 'result', id: (remote.posted[1] as { id: number }).id, ok: true, proof: bytesToBase64(new Uint8Array([2])) });
    await expect(b).resolves.toEqual(new Uint8Array([2]));
  });
});

describe('makeDappBrowserProvingProvider', () => {
  const ORIGIN = 'https://dapp.example';
  const PROOF_TIMEOUT = 300_000;
  const material = { ir: new Uint8Array([1, 1]), proverKey: new Uint8Array([2, 2]), verifierKey: new Uint8Array([3, 3]) };
  let closeDocument: ReturnType<typeof vi.fn>;
  let remote: ReturnType<typeof fakePort>;
  let jobs: number;

  const idOf = (request: MidnightProverRequest) => (request as { id: number }).id;
  const proofReply = (request: MidnightProverRequest, bytes: number[]): MidnightProverReply =>
    ({ type: 'result', id: idOf(request), ok: true, proof: bytesToBase64(new Uint8Array(bytes)) });

  beforeEach(() => {
    resetDeviceProverForTests();
    jobs = 0;
    vi.mocked(stageDappJob).mockReset().mockImplementation(async () => { jobs += 1; return `job-${jobs}`; });
    vi.mocked(deleteDappJob).mockReset().mockResolvedValue(undefined);
    closeDocument = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', {
      runtime: {
        id: EXTENSION_ID,
        getURL: (path: string) => `chrome-extension://${EXTENSION_ID}/${path}`,
        getContexts: vi.fn().mockResolvedValue([]),
      },
      offscreen: { createDocument: vi.fn().mockResolvedValue(undefined), closeDocument, Reason: { WORKERS: 'WORKERS' } },
    });
    remote = fakePort(ownSender);
    acceptMidnightProverPort(remote.port);
  });

  afterEach(() => {
    vi.useRealTimers();
    resetDeviceProverForTests();
    vi.unstubAllGlobals();
  });

  it('proves a built-in circuit with the pinned keys over the existing request, never the DApp job path', async () => {
    const provider = makeDappBrowserProvingProvider({ origin: ORIGIN, timeoutMs: PROOF_TIMEOUT });
    const dust = provider.prove(new Uint8Array([4]), 'midnight/dust/spend', 7n);
    await vi.waitFor(() => expect(remote.posted).toHaveLength(1));
    expect(remote.posted[0]).toMatchObject({ type: 'prove', keyLocation: 'midnight/dust/spend', shielded: false, overwriteBindingInput: '7' });
    remote.reply(proofReply(remote.posted[0], [6]));
    await expect(dust).resolves.toEqual(new Uint8Array([6]));

    const zswap = provider.prove(new Uint8Array([5]), 'midnight/zswap/spend');
    await vi.waitFor(() => expect(remote.posted).toHaveLength(2));
    expect(remote.posted[1]).toMatchObject({ type: 'prove', keyLocation: 'midnight/zswap/spend', shielded: true });
    remote.reply(proofReply(remote.posted[1], [8]));
    await expect(zswap).resolves.toEqual(new Uint8Array([8]));
    expect(stageDappJob).not.toHaveBeenCalled();
  });

  it('stages a contract circuit and posts only the job id, never its bytes', async () => {
    const provider = makeDappBrowserProvingProvider({ origin: ORIGIN, threaded: true, timeoutMs: PROOF_TIMEOUT });
    provider.setKeyMaterial('counter/increment', material);
    const proving = provider.prove(new Uint8Array([9, 9]), 'counter/increment', 12n);
    await vi.waitFor(() => expect(remote.posted).toHaveLength(1));
    expect(stageDappJob).toHaveBeenCalledWith(expect.objectContaining({
      origin: ORIGIN, preimage: new Uint8Array([9, 9]), ir: material.ir, proverKey: material.proverKey, verifierKey: material.verifierKey,
    }));
    const request = remote.posted[0];
    expect(request).toEqual({ type: 'dapp-prove', id: idOf(request), jobId: 'job-1', keyLocation: 'counter/increment', overwriteBindingInput: '12', threaded: true });
    remote.reply({ type: 'started', id: idOf(request) });
    remote.reply(proofReply(request, [1, 2]));
    await expect(proving).resolves.toEqual(new Uint8Array([1, 2]));
    expect(deleteDappJob).not.toHaveBeenCalled();
  });

  it('checks a contract circuit with its ir alone', async () => {
    const provider = makeDappBrowserProvingProvider({ origin: ORIGIN, timeoutMs: PROOF_TIMEOUT });
    provider.setKeyMaterial('counter/increment', { ir: material.ir });
    const checking = provider.check(new Uint8Array([3]), 'counter/increment');
    await vi.waitFor(() => expect(remote.posted).toHaveLength(1));
    expect(remote.posted[0]).toMatchObject({ type: 'dapp-check', jobId: 'job-1', keyLocation: 'counter/increment' });
    remote.reply({ type: 'started', id: idOf(remote.posted[0]) });
    remote.reply({ type: 'result', id: idOf(remote.posted[0]), ok: true, check: encodeCheckResult([5n, undefined]) });
    await expect(checking).resolves.toEqual([5n, undefined]);
  });

  it('refuses a contract circuit without key material before staging anything', async () => {
    const provider = makeDappBrowserProvingProvider({ origin: ORIGIN, timeoutMs: PROOF_TIMEOUT });
    await expect(provider.prove(new Uint8Array([1]), 'counter/increment')).rejects.toMatchObject({ kind: 'missing-keys' });
    await expect(provider.check(new Uint8Array([1]), 'counter/increment')).rejects.toMatchObject({ kind: 'missing-keys' });
    provider.setKeyMaterial('counter/increment', material);
    provider.setKeyMaterial('counter/increment', undefined);
    await expect(provider.prove(new Uint8Array([1]), 'counter/increment')).rejects.toBeInstanceOf(DappBrowserProvingError);
    expect(stageDappJob).not.toHaveBeenCalled();
    expect(remote.posted).toHaveLength(0);
  });

  it('times out a job that never starts, deletes its staged row and closes the document', async () => {
    vi.useFakeTimers();
    const provider = makeDappBrowserProvingProvider({ origin: ORIGIN, timeoutMs: PROOF_TIMEOUT });
    provider.setKeyMaterial('counter/increment', material);
    const proving = provider.prove(new Uint8Array([1]), 'counter/increment');
    const settled = proving.catch((e: unknown) => e);
    await vi.waitFor(() => expect(remote.posted).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(DAPP_BROWSER_LOAD_TIMEOUT_MS - 1_000);
    expect(closeDocument).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    const error = await settled;
    expect(error).toBeInstanceOf(DappBrowserProvingError);
    expect(error).toMatchObject({ kind: 'timeout' });
    expect(isRetryableDappBrowserError(error)).toBe(true);
    await vi.waitFor(() => expect(deleteDappJob).toHaveBeenCalledWith('job-1'));
    expect(closeDocument).toHaveBeenCalled();
  });

  it('counts the proving deadline from started: a late reply times out, one inside it resolves', async () => {
    vi.useFakeTimers();
    const provider = makeDappBrowserProvingProvider({ origin: ORIGIN, timeoutMs: PROOF_TIMEOUT });
    provider.setKeyMaterial('counter/increment', material);

    const fast = provider.prove(new Uint8Array([1]), 'counter/increment');
    await vi.waitFor(() => expect(remote.posted).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(DAPP_BROWSER_LOAD_TIMEOUT_MS - 1_000);
    remote.reply({ type: 'started', id: idOf(remote.posted[0]) });
    await vi.advanceTimersByTimeAsync(PROOF_TIMEOUT - 1_000);
    remote.reply(proofReply(remote.posted[0], [4]));
    await expect(fast).resolves.toEqual(new Uint8Array([4]));

    const slow = provider.prove(new Uint8Array([2]), 'counter/increment');
    const settled = slow.catch((e: unknown) => e);
    await vi.waitFor(() => expect(remote.posted).toHaveLength(2));
    remote.reply({ type: 'started', id: idOf(remote.posted[1]) });
    await vi.advanceTimersByTimeAsync(PROOF_TIMEOUT);
    expect(await settled).toMatchObject({ kind: 'timeout' });
    await vi.waitFor(() => expect(deleteDappJob).toHaveBeenCalledWith('job-2'));
    expect(closeDocument).toHaveBeenCalled();
  });

  it('reads a prover that never starts as crashed, so the proof can be retried', async () => {
    resetDeviceProverForTests();
    vi.useFakeTimers();
    const provider = makeDappBrowserProvingProvider({ origin: ORIGIN, timeoutMs: PROOF_TIMEOUT });
    provider.setKeyMaterial('counter/increment', material);
    for (const keyLocation of ['midnight/dust/spend', 'counter/increment']) {
      const settled = provider.prove(new Uint8Array([1]), keyLocation).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(60_000);
      const error = await settled;
      expect(error).toMatchObject({ kind: 'crashed', message: 'The Midnight prover did not start' });
      expect(isRetryableDappBrowserError(error)).toBe(true);
    }
    expect(stageDappJob).not.toHaveBeenCalled();
  });

  it('maps the worker code to the error kind and a stopped prover to crashed', async () => {
    const provider = makeDappBrowserProvingProvider({ origin: ORIGIN, timeoutMs: PROOF_TIMEOUT });
    provider.setKeyMaterial('counter/increment', material);
    const cases: Array<[Extract<MidnightProverReply, { type: 'result'; ok: false }>, string, boolean]> = [
      [{ type: 'result', id: 0, ok: false, error: 'circuit needs k = 17', code: 'too-large' }, 'too-large', false],
      [{ type: 'result', id: 0, ok: false, error: 'not a zkir file', code: 'unsupported-format' }, 'unsupported-format', false],
      [{ type: 'result', id: 0, ok: false, error: 'no job', code: 'missing-job' }, 'missing-job', false],
      [{ type: 'result', id: 0, ok: false, error: 'no prover key', code: 'missing-keys' }, 'missing-keys', false],
      [{ type: 'result', id: 0, ok: false, error: 'boom', code: 'failed' }, 'failed', false],
      [{ type: 'result', id: 0, ok: false, error: 'the prover stopped (out of memory)' }, 'crashed', true],
      [{ type: 'result', id: 0, ok: false, error: 'the background restarted' }, 'crashed', true],
      [{ type: 'result', id: 0, ok: false, error: 'released' }, 'crashed', true],
    ];
    for (const [index, [reply, kind, retryable]] of cases.entries()) {
      const proving = provider.prove(new Uint8Array([index]), 'counter/increment');
      await vi.waitFor(() => expect(remote.posted).toHaveLength(index + 1));
      remote.reply({ ...reply, id: idOf(remote.posted[index]) });
      const error = await proving.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DappBrowserProvingError);
      expect(error).toBeInstanceOf(DeviceProvingError);
      expect(error).toMatchObject({ kind });
      expect(isRetryableDappBrowserError(error)).toBe(retryable);
    }
    expect(isRetryableDappBrowserError(new Error('x'))).toBe(false);
  });

  it('runs a wallet proof queued behind a running DApp job before the DApp jobs queued earlier', async () => {
    const dappProvider = makeDappBrowserProvingProvider({ origin: ORIGIN, timeoutMs: PROOF_TIMEOUT });
    dappProvider.setKeyMaterial('counter/increment', material);
    const a = dappProvider.prove(new Uint8Array([1]), 'counter/increment');
    await vi.waitFor(() => expect(remote.posted).toHaveLength(1));
    const b = dappProvider.prove(new Uint8Array([2]), 'counter/increment');
    await new Promise((r) => setTimeout(r, 10));
    const wallet = makeDeviceProvingProvider({ shielded: false }).prove(new Uint8Array([3]), 'midnight/dust/spend');
    await new Promise((r) => setTimeout(r, 10));
    expect(remote.posted).toHaveLength(1);

    remote.reply({ type: 'started', id: idOf(remote.posted[0]) });
    remote.reply(proofReply(remote.posted[0], [1]));
    await expect(a).resolves.toEqual(new Uint8Array([1]));
    await vi.waitFor(() => expect(remote.posted).toHaveLength(2));
    expect(remote.posted[1]).toMatchObject({ type: 'prove', keyLocation: 'midnight/dust/spend' });
    await new Promise((r) => setTimeout(r, 10));
    expect(remote.posted).toHaveLength(2);

    remote.reply(proofReply(remote.posted[1], [3]));
    await expect(wallet).resolves.toEqual(new Uint8Array([3]));
    await vi.waitFor(() => expect(remote.posted).toHaveLength(3));
    expect(remote.posted[2]).toMatchObject({ type: 'dapp-prove', jobId: 'job-2' });
    remote.reply({ type: 'started', id: idOf(remote.posted[2]) });
    remote.reply(proofReply(remote.posted[2], [2]));
    await expect(b).resolves.toEqual(new Uint8Array([2]));
  });
});

describe('walletProverFor', () => {
  // The device keys are ledger 9's (generation 10 DUST); the chain decides, not the name.
  beforeEach(() => useMidnightChains({ preprod: [L9, L8], mainnet: [L9, L8], preview: [L9, L9] }));

  it('proves public sends on this device in Gero Cloud mode on ledger 9 chains', () => {
    expect(walletProverFor('Preprod', { mode: 'remote' }, 'unshielded')).toBe('device');
    expect(walletProverFor('Mainnet', { mode: 'remote' }, 'unshielded')).toBe('device');
    expect(walletProverFor('Preview', { mode: 'remote' }, 'unshielded')).toBe('device');
  });

  it('keeps private sends on Gero Cloud unless the shielded flag is on', () => {
    expect(walletProverFor('Preprod', { mode: 'remote' }, 'shielded')).toBe('cloud');
    expect(walletProverFor('Preprod', { mode: 'remote' }, 'shielded', { shieldedOnDevice: true })).toBe('device');
  });

  it('leaves a chain still on ledger 8 (no pinned keys) on Gero Cloud', () => {
    useMidnightChains({ mainnet: [L8, L8] });
    expect(walletProverFor('Mainnet', { mode: 'remote' }, 'unshielded')).toBe('cloud');
    expect(walletProverFor('Mainnet', { mode: 'remote' }, 'shielded', { shieldedOnDevice: true })).toBe('cloud');
  });

  it('never overrides a local server or zkPaaS the user chose', () => {
    expect(walletProverFor('Preprod', { mode: 'local' }, 'unshielded')).toBe('local');
    expect(walletProverFor('Preprod', { mode: 'zkpaas' }, 'unshielded')).toBe('zkpaas');
    expect(walletProverFor('Preprod', { mode: 'zkpaas' }, 'shielded', { shieldedOnDevice: true })).toBe('zkpaas');
  });
});
