import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string; preventDefault: () => void }) => void) | null = null;
  posted: unknown[] = [];
  terminated = false;
  constructor(public url: URL) { FakeWorker.all.push(this); }
  postMessage(message: unknown): void { this.posted.push(message); }
  terminate(): void { this.terminated = true; }
  reply(data: unknown): void { this.onmessage?.({ data }); }
  fail(message = 'boom'): void { this.onerror?.({ message, preventDefault: () => undefined }); }
}

let sent: { type: string; id?: number; ok?: boolean }[];
let requestListener: (request: unknown) => void;
let disconnectListener: () => void;

const dappProve = (id: number) => ({ type: 'dapp-prove', id, jobId: `job-${id}`, keyLocation: 'k' });
const dappWorkers = () => FakeWorker.all.filter((w) => w.url.href.includes('midnightDappCircuitWorker'));
const pinnedWorkers = () => FakeWorker.all.filter((w) => w.url.href.includes('midnightDeviceProverWorker'));

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  FakeWorker.all = [];
  sent = [];
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('chrome', {
    runtime: {
      connect: () => ({
        postMessage: (m: (typeof sent)[number]) => sent.push(m),
        onMessage: { addListener: (l: (r: unknown) => void) => { requestListener = l; } },
        onDisconnect: { addListener: (l: () => void) => { disconnectListener = l; } },
      }),
    },
  });
  await import('./midnightProverOffscreen');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('offscreen prover: Cardano ownership', () => {
  const job = () => ({ type: 'ownership-prove', id: 20, account: 1, credential: 'ab'.repeat(28), root: Array(96).fill(3) });
  beforeEach(() => {
    vi.stubEnv('VITE_OWNERSHIP_ENABLED', 'true');
  });
  it('wipes an unexpected key and refuses to load the worker in a standard build', () => {
    vi.stubEnv('VITE_OWNERSHIP_ENABLED', undefined);
    const request = job();
    requestListener(request);
    expect(request.root).toEqual(Array(96).fill(0));
    expect(FakeWorker.all).toHaveLength(0);
    expect(sent).toEqual([{ type: 'ownership-result', id: 20, ok: false, error: 'unavailable' }]);
  });
  it('ignores obsolete verification jobs without starting any worker', () => {
    requestListener({ type: 'ownership-verify', id: 20, credential: job().credential });
    expect(FakeWorker.all).toHaveLength(0);
    expect(sent).toEqual([]);
  });
  it.each([{ method: 'cuda' }, { method: 'cpu' }, { method: 'native' }, { pairing: 'ab'.repeat(16) }, { relayPort: {} }])(
    'wipes and refuses obsolete jobs %o', extra => {
      const request = { ...job(), ...extra };
      requestListener(request);
      expect(request.root).toEqual(Array(96).fill(0));
      expect(FakeWorker.all).toHaveLength(0);
      expect(sent).toEqual([{ type: 'ownership-result', id: 20, ok: false, error: 'unavailable' }]);
    });
  it.each(['browser', 'browser-cpu'])('passes %s to the isolated worker and drops unsupported progress data', method => {
    requestListener({ ...job(), method });
    const [worker] = FakeWorker.all;
    expect(worker.posted[0]).toMatchObject({ type: 'ownership-prove', method });
    const progress = { type: 'progress', id: 20, stage: 'prove', fraction: 0.7 };
    worker.reply({ ...progress, stage: 'native' });
    worker.reply({ ...progress, fraction: 1.2 });
    worker.reply({ ...progress, backend: 'webgpu', gpuBatches: 3, root: 'private' });
    worker.reply({ ...progress, backend: 'webgpu', gpuBatches: -2 });
    worker.reply({ ...progress, backend: 'cpu', gpuBatches: 3, detail: 'private' });
    expect(sent).toEqual([
      method === 'browser' ? { ...progress, backend: 'webgpu', gpuBatches: 3 } : progress,
      progress, { ...progress, backend: 'cpu' },
    ]);
  });
  it('preserves the timeout error and drops private worker details', () => {
    requestListener(job());
    FakeWorker.all[0].reply({ type: 'ownership-result', id: 20, ok: false, error: 'timeout', detail: 'private' });
    expect(sent).toEqual([{ type: 'ownership-result', id: 20, ok: false, error: 'timeout' }]);
  });
  it('uses an isolated, single-use worker and returns only the verified credential', () => {
    const request = job();
    requestListener(request);
    const [worker] = FakeWorker.all;
    expect(worker.url.href).toContain('ownershipWorker');
    expect(request.root).toEqual(Array(96).fill(0));
    expect(worker.posted[0]).toMatchObject({ method: 'browser', root: new Uint8Array(96).fill(3) });
    worker.reply({ type: 'ownership-result', id: 20, ok: true, credential: request.credential, extra: 'never forward' });
    expect(worker.terminated).toBe(true);
    expect(sent).toEqual([{ type: 'ownership-result', id: 20, ok: true, credential: request.credential }]);
  });
  it('terminates on cancellation, drops late results and stops busy pings', () => {
    requestListener(job());
    const [worker] = FakeWorker.all;
    requestListener({ type: 'ownership-cancel', id: 20 });
    expect(worker.terminated).toBe(true);
    worker.reply({ type: 'ownership-result', id: 20, ok: true, credential: job().credential });
    vi.advanceTimersByTime(20_000);
    expect(sent).toEqual([]);
  });
});

describe('offscreen prover: DApp jobs', () => {
  it('starts a new DApp worker, never the pinned-key worker', () => {
    requestListener(dappProve(1));
    expect(dappWorkers()).toHaveLength(1);
    expect(pinnedWorkers()).toHaveLength(0);
    expect(dappWorkers()[0].posted).toEqual([dappProve(1)]);
  });

  it('keeps pinned requests off DApp workers', () => {
    requestListener(dappProve(1));
    requestListener({ type: 'check', id: 2 });
    expect(pinnedWorkers()).toHaveLength(1);
    expect(pinnedWorkers()[0].posted).toHaveLength(1);
    expect(dappWorkers()[0].posted).toHaveLength(1);
  });

  it('terminates the worker after its result and uses a fresh one next time', () => {
    requestListener(dappProve(1));
    const first = dappWorkers()[0];
    first.reply({ type: 'result', id: 1, ok: true, proof: 'x' });
    expect(first.terminated).toBe(true);
    expect(sent).toContainEqual(expect.objectContaining({ type: 'result', id: 1 }));
    requestListener(dappProve(2));
    expect(dappWorkers()).toHaveLength(2);
    expect(dappWorkers()[1].terminated).toBe(false);
  });

  it('forwards started and keeps the id in flight', () => {
    requestListener(dappProve(1));
    const worker = dappWorkers()[0];
    worker.reply({ type: 'started', id: 1 });
    expect(sent).toContainEqual({ type: 'started', id: 1 });
    expect(worker.terminated).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(sent).toContainEqual({ type: 'busy' });
    requestListener({ type: 'release' });
    expect(sent.filter((m) => m.type === 'result' && m.id === 1)).toHaveLength(1);
  });

  it('fails only its own id and worker on onerror', () => {
    requestListener(dappProve(1));
    requestListener(dappProve(2));
    const [a, b] = dappWorkers();
    a.fail();
    expect(a.terminated).toBe(true);
    expect(b.terminated).toBe(false);
    expect(sent.filter((m) => m.type === 'result' && m.ok === false)).toEqual([
      expect.objectContaining({ id: 1, ok: false }),
    ]);
  });

  it('busy ping covers a DApp job alone and stops after it ends', () => {
    requestListener(dappProve(1));
    vi.advanceTimersByTime(10_000);
    expect(sent.filter((m) => m.type === 'busy')).toHaveLength(1);
    dappWorkers()[0].reply({ type: 'result', id: 1, ok: true });
    sent.length = 0;
    vi.advanceTimersByTime(30_000);
    expect(sent).toEqual([]);
  });

  it('release stops the pinned worker and every DApp worker, failing each id once', () => {
    requestListener({ type: 'prove', id: 10 });
    requestListener(dappProve(1));
    requestListener(dappProve(2));
    requestListener({ type: 'release' });
    expect(pinnedWorkers()[0].terminated).toBe(true);
    expect(dappWorkers().every((w) => w.terminated)).toBe(true);
    const failed = sent.filter((m) => m.type === 'result').map((m) => m.id).sort((a, b) => a - b);
    expect(failed).toEqual([1, 2, 10]);
  });

  it('port disconnect stops everything too', () => {
    requestListener(dappProve(1));
    disconnectListener();
    expect(dappWorkers()[0].terminated).toBe(true);
  });
});
