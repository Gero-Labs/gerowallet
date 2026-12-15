import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localChallenge } from './challenge';
import { proveOwnership, type OwnershipProofInput } from './prover';
import { OWNERSHIP_ASSET_BASE, OWNERSHIP_CACHE, OWNERSHIP_FILES } from './assetInventory';

const credentialHex = 'ab'.repeat(28);
const destinationHex = 'ff4765726f57616c6c65742f6c6f63616c2d636865636b2f7631' + '11'.repeat(32);
const publicInputDigestHex = 'c40fde2a1ca3bfcd0d1b5555431025699c81ea1944f2d0a614118cc648b510cd';
const vkHash = 'blake2b256:6eff516979c0563834254a14640ca9206d28bc53118f599d9bbbd5695ea040a2';
const preflight = {
  ok: true, vk_hash: vkHash, chunk_manifest: true, chunks: 64, constraints: 1444667,
  signature_key_id: 'mainnet-8471106-6eff',
  deployment_id: 'mainnet:963e7ccb6af75e957ed1a56b8b5fd4927b0177ace9ddfd045175fa83:963360f6e4cf71046d40be50b1b923fc7f22c991',
};
const artifact = {
  schema: 'root-ownership-proof-artifact-v1', circuit_id: 'root-ownership-destination-v3/bls12-381/groth16',
  vk_hash: vkHash, target_credential: credentialHex, destination_address: destinationHex,
  destination_address_encoding: 'destination-address-v1', public_input_encoding: 'single-credential-destination-v1',
  public_input: '0x59230df59cee93cc73971a3c1048a99715676c405556bf0ecdbfa31d2ade0fc3',
  cardano: { format: 'groth16-bls12-381-bsb22', proof_hex: 'fe'.repeat(336), public_input_digest_hex: publicInputDigestHex },
};

function input(): OwnershipProofInput {
  return {
    masterXPrv: new Uint8Array(96).fill(23), credentialHex, destinationHex,
    path: { account: 1, role: 0, index: 0 }, onProgress: vi.fn(),
  };
}

type Packet = { type: string; id: string; requestJson?: string; request?: object; masterXPrv?: Uint8Array };
let messages: Packet[];
let onRequest: (message: Packet) => object | null;
const terminate = vi.fn();
class ProverWorker {
  constructor(url: string) { expect(new URL(url).pathname).toBe('/ownership/runtime/guard.js'); }
  terminate = terminate;
  onmessage!: (event: { data: object }) => void;
  postMessage(packet: Packet, transfer: Transferable[]) {
    const copy = structuredClone(packet, { transfer });
    messages.push(copy);
    const response = onRequest(copy);
    if (copy.type === 'prove') {
      for (const frac of [-1, 0.43, 1, Infinity]) this.onmessage({ data: { id: copy.id, type: 'progress', frac } });
    }
    if (response) this.onmessage({ data: { id: copy.id, ...response } });
  }
}

function success(message: Packet) {
  if (message.type === 'init') return { type: 'ready' };
  if (message.type === 'preflight') return { type: 'preflight-result', result: preflight };
  return { type: 'prove-result', result: { verified_locally: true, artifact, trace: { ignored: true } } };
}

it('binds each check to a fresh challenge outside the Reclaim payout encoding', () => {
  const first = localChallenge();
  const second = localChallenge();
  const prefix = 'ff' + Buffer.from('GeroWallet/local-check/v1').toString('hex');
  for (const challenge of [first, second]) {
    expect(challenge).toHaveLength(116);
    expect(challenge.startsWith(prefix)).toBe(true);
    expect(challenge.slice(prefix.length)).toMatch(/^[0-9a-f]{64}$/);
  }
  expect(first).not.toBe(second);
});

describe('ownership proof worker bridge', () => {
  beforeEach(() => {
    messages = [];
    onRequest = success;
    terminate.mockClear();
    vi.stubGlobal('Worker', ProverWorker);
    vi.stubGlobal('navigator', { hardwareConcurrency: 8 });
    vi.stubGlobal('caches', {
      has: async () => true,
      open: async () => ({ keys: async () => OWNERSHIP_FILES.map(file => ({ url: OWNERSHIP_ASSET_BASE + file.path })) }),
    });
    // Authenticate the real packaged binaries without starting Go or using the network.
    vi.stubGlobal('fetch', async (url: string) => {
      const path = new URL(url).pathname;
      if (!path.startsWith('/ownership/runtime/')) throw new Error();
      const bytes = readFileSync(path === '/ownership/runtime/guard.js'
        ? 'src/chains/cardano/ownership/guard.js' : 'src/vendor' + path);
      return { ok: true, arrayBuffer: () => Uint8Array.from(bytes).buffer };
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([[4, 2], [6, 4], [8, 8], [12, 8], [16, 8], [32, 8]])('caps the shared pool at eight workers on %i logical processors', async (threads, workers) => {
    vi.stubGlobal('navigator', { hardwareConcurrency: threads, deviceMemory: 8 });
    vi.stubGlobal('crossOriginIsolated', false);
    onRequest = msg => msg.type === 'init' ? { type: 'ready', shared: true } : success(msg);
    await proveOwnership(input());
    const tuning = JSON.parse(messages[1].requestJson!).tuning;
    expect(tuning).toMatchObject({
      worker_count: workers, shard_count: workers, force_cpu: workers < 8,
      opt_w1: workers >= 8, opt_w7: false, opt_w8: workers >= 8, pinned_decode: true,
    });
    expect(messages[2].request).toMatchObject({ tuning });
  });

  it('keeps a large desktop on the serial CPU path after a failed shared-memory probe', async () => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 16, deviceMemory: 8 });
    vi.stubGlobal('crossOriginIsolated', false);
    await proveOwnership(input());
    expect(messages[0]).toMatchObject({ parallel: true });
    expect(JSON.parse(messages[1].requestJson!).tuning).toMatchObject({ force_cpu: true, opt_w1: false, opt_w8: false });
  });

  it('keeps the root out of preflight and returns only the checked public fields', async () => {
    vi.stubGlobal('crossOriginIsolated', false);
    const job = input();
    const result = await proveOwnership(job);
    expect(result).toEqual({
      credentialHex, destinationHex, publicInputDigestHex, proofHex: artifact.cardano.proof_hex,
      circuitId: artifact.circuit_id, vkHash,
    });
    expect(messages.map(msg => msg.type)).toEqual(['init', 'preflight', 'prove']);
    expect(messages[0]).not.toHaveProperty('masterXPrv');
    expect(messages[1]).not.toHaveProperty('masterXPrv');
    expect(messages[1].requestJson).not.toContain(credentialHex);
    expect(JSON.parse(messages[1].requestJson!).tuning.opt_w1).toBe(false);
    expect(JSON.parse(messages[1].requestJson!).tuning.chunk_readahead).toBe(0);
    expect(messages[2].masterXPrv).toEqual(new Uint8Array(96).fill(23));
    expect(messages[2].request).toEqual({
      ...JSON.parse(messages[1].requestJson!), target_credential_hex: credentialHex,
      destination_address_hex: destinationHex, path: job.path, include_debug_path: false,
    });
    expect(job.masterXPrv.every(b => b === 0)).toBe(true);
    expect(job.onProgress).toHaveBeenCalledWith('prove', 0.43);
    expect(job.onProgress).toHaveBeenLastCalledWith('verified', 1);
    expect(job.onProgress).toHaveBeenCalledTimes(5);
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('keeps the pool on CPU workers in a browser that offers WebGPU', async () => {
    const requestAdapter = vi.fn(() => { throw new Error('Unexpected adapter request'); });
    vi.stubGlobal('navigator', { hardwareConcurrency: 16, deviceMemory: 8, gpu: { requestAdapter } });
    onRequest = msg => msg.type === 'init' ? { type: 'ready', shared: true } : success(msg);
    const job = input();
    await proveOwnership(job);
    expect(messages[0]).toMatchObject({ parallel: true });
    expect(messages[0]).not.toHaveProperty('webgpu');
    expect(JSON.parse(messages[1].requestJson!).tuning).toMatchObject({
      worker_count: 8, shard_count: 8, force_cpu: false, opt_w1: true, opt_w7: false, opt_w8: true,
    });
    expect(job.onProgress).toHaveBeenLastCalledWith('verified', 1);
    expect(requestAdapter).not.toHaveBeenCalled();
    expect(job.masterXPrv.every(b => b === 0)).toBe(true);
  });

  it.each([
    { result: null }, { result: undefined }, { result: [] }, { result: { verified_locally: false, artifact } },
  ])('does not retry an invalid parallel CPU result %#', async ({ result }) => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 16, deviceMemory: 8 });
    onRequest = msg => {
      if (msg.type === 'init') return { type: 'ready', shared: true };
      if (msg.type === 'prove') return { type: 'prove-result', result };
      return success(msg);
    };
    const job = input();
    await expect(proveOwnership(job)).rejects.toThrow('Ownership proof failed.');
    expect(messages.map(m => m.type)).toEqual(['init', 'preflight', 'prove']);
    expect(job.masterXPrv.every(b => b === 0)).toBe(true);
    expect(terminate).toHaveBeenCalledOnce();
  });

  it.each(['init', 'prove'])('retries a failed CPU pool once in serial mode during %s', async stage => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 8, deviceMemory: 8 });
    let failed = false;
    onRequest = msg => {
      if (msg.type === stage && !failed) {
        failed = true;
        return { type: 'error' };
      }
      if (!failed && msg.type === 'init') return { type: 'ready', shared: true };
      return success(msg);
    };
    const job = input();
    expect((await proveOwnership(job)).credentialHex).toBe(credentialHex);
    expect(messages.filter(m => m.type === 'init')).toMatchObject([
      { parallel: true }, { parallel: false },
    ]);
    expect(messages.every(packet => !('webgpu' in packet))).toBe(true);
    if (stage === 'prove') {
      expect(messages[5].request).toMatchObject({ target_credential_hex: credentialHex, destination_address_hex: destinationHex });
      expect(messages[5].masterXPrv).toEqual(messages[2].masterXPrv);
    }
    expect(JSON.parse(messages.at(-2)!.requestJson!).tuning).toMatchObject({ force_cpu: true, opt_w1: false, opt_w8: false });
    expect(job.onProgress).toHaveBeenLastCalledWith('verified', 1);
    expect(job.masterXPrv.every(b => b === 0)).toBe(true);
  });

  it('does not start the eight-worker pool on a memory-constrained browser', async () => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 16, deviceMemory: 4 });
    await proveOwnership(input());
    expect(messages[0]).toMatchObject({ parallel: false });
    expect(messages[0]).not.toHaveProperty('webgpu');
    expect(JSON.parse(messages[1].requestJson!).tuning.force_cpu).toBe(true);
  });

  it('rejects unpinned executables before worker execution', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: () => new ArrayBuffer(1) }));
    const job = input();
    await expect(proveOwnership(job)).rejects.toThrow('Ownership proof failed.');
    expect(messages).toEqual([]);
    expect(job.masterXPrv.every(b => b === 0)).toBe(true);
  });

  it('wipes the key and fails before execution when the public cache has been cleared', async () => {
    vi.stubGlobal('caches', { has: async () => false });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const job = input();
    await expect(proveOwnership(job)).rejects.toThrow('Ownership proof failed.');
    expect(fetch).not.toHaveBeenCalled();
    expect(messages).toEqual([]);
    expect(job.masterXPrv.every(b => b === 0)).toBe(true);
  });

  it('does not transfer the key to a deployment with the wrong verifier', async () => {
    onRequest = msg => msg.type === 'preflight'
      ? { type: 'preflight-result', result: { ...preflight, vk_hash: 'other' } } : success(msg);
    await expect(proveOwnership(input())).rejects.toThrow('Ownership proof failed.');
    expect(messages.map(msg => msg.type)).toEqual(['init', 'preflight']);
    expect(terminate).toHaveBeenCalledOnce();
  });

  it.each([
    { verified_locally: false, artifact },
    { verified_locally: true, artifact: { ...artifact, path: {} } },
    { verified_locally: true, artifact: { ...artifact, destination_address: 'ff'.repeat(58) } },
    { verified_locally: true, artifact: { ...artifact, public_input: '0x1' } },
    { verified_locally: true, artifact: { ...artifact, cardano: { ...artifact.cardano, public_input_digest_hex: '01'.repeat(32) } } },
    { verified_locally: true, artifact: { ...artifact, cardano: { ...artifact.cardano, proof_hex: 'aa' } } },
  ])('fails closed on a mismatched or unverified artifact %#', async result => {
    onRequest = msg => msg.type === 'prove' ? { type: 'prove-result', result } : success(msg);
    await expect(proveOwnership(input())).rejects.toThrow('Ownership proof failed.');
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('does not expose worker errors or raw inputs', async () => {
    onRequest = () => ({ type: 'error', message: 'sensitive details' });
    const job = input();
    await expect(proveOwnership(job)).rejects.toThrow(/^Ownership proof failed\.$/);
    expect(job.masterXPrv.every(b => b === 0)).toBe(true);
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('aborts pending work and destroys its worker', async () => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 16, deviceMemory: 8 });
    const controller = new AbortController();
    onRequest = msg => {
      if (msg.type === 'init') return { type: 'ready', shared: true };
      if (msg.type !== 'prove') return success(msg);
      queueMicrotask(() => controller.abort());
      return null;
    };
    await expect(proveOwnership({ ...input(), signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('rejects real payout destinations and out-of-range path indices', async () => {
    // Reclaim payment credentials use tag 01 (key) or 02 (script).
    for (const paymentTag of ['01', '02']) {
      const job = input();
      const payout = paymentTag + 'ab'.repeat(28) + '01' + 'cd'.repeat(28);
      await expect(proveOwnership({ ...job, destinationHex: payout })).rejects.toThrow();
      expect(job.masterXPrv.every(b => b === 0)).toBe(true);
    }
    await expect(proveOwnership({ ...input(), path: { account: 0x80000000, role: 0, index: 0 } })).rejects.toThrow();
    expect(messages).toEqual([]);
  });
});

describe('classic worker transport guard', () => {
  const script = readFileSync('src/chains/cardano/ownership/guard.js', 'utf8');
  const cdn = 'https://proof-assets.reclaim-proof.com/proof-assets/mainnet-8471106-6eff/';
  function install(query = '') {
    const get = vi.fn();
    const match = vi.fn();
    const load = vi.fn();
    const upstream = vi.fn();
    const scope = {
      location: new URL('chrome-extension://test/ownership/runtime/guard.js' + query),
      Worker: class { constructor(readonly url: string) {} }, console: {}, postMessage: vi.fn(),
      fetch: get as typeof fetch, caches: { match }, importScripts: load, onmessage: upstream,
    };
    runInNewContext(script, { self: scope, URL, Request, Response, Headers, Uint8Array, TransformStream });
    return { get, match, load, scope, upstream };
  }

  it.each([false, true])('forwards private jobs unchanged to CPU workers even with a stale init (isolated=%s)', async isolated => {
    const forbidden = vi.fn(() => { throw new Error('Unexpected device or bridge access'); });
    const load = vi.fn();
    const send = vi.fn();
    const upstream = vi.fn();
    const cpu = vi.fn();
    const navigator = { gpu: { requestAdapter: forbidden, requestDevice: forbidden, queue: { writeBuffer: forbidden } } };
    const scope = {
      location: new URL('chrome-extension://test/ownership/runtime/guard.js'),
      crossOriginIsolated: isolated, navigator, openOwnershipGPU: forbidden,
      Worker: class {
        constructor(readonly url: string) {}
        onmessage?: () => void;
        terminate() {}
        postMessage(message: unknown) {
          if (this.url.endsWith('?probe=1')) {
            Atomics.store(message as Int32Array, 0, 1);
            this.onmessage?.();
          } else cpu(message);
        }
      },
      console: {}, postMessage: send, fetch: vi.fn(), importScripts: load, onmessage: upstream,
    };
    runInNewContext(script, { self: scope, navigator, URL, Uint8Array, SharedArrayBuffer, setTimeout, clearTimeout });
    await scope.onmessage({ data: { id: 'init', type: 'init', parallel: true, webgpu: true, accelerated: true } });
    expect(upstream.mock.calls[0][0].data).not.toHaveProperty('webgpu');
    expect(upstream.mock.calls[0][0].data).not.toHaveProperty('accelerated');
    scope.postMessage({ id: 'init', type: 'ready' });
    expect(send).toHaveBeenCalledWith({ id: 'init', type: 'ready', shared: true });
    const worker = new scope.Worker('msm-worker.js');
    expect(worker.url).toBe('chrome-extension://test/ownership/runtime/guard.js?msm=1');
    const jobs: object[] = [];
    for (const section of ['A', 'B', 'G2B', 'K', 'Basis', 'BasisExpSigma', 'Z']) {
      for (const lo of [0, 2048]) jobs.push({ type: 'msm-section-range', section, lo, pinnedDecode: true });
    }
    for (const [inverse, coset] of [[true, false], [false, true], [true, true]]) {
      jobs.push({ type: 'fft-transform', inverse, coset, vec: new SharedArrayBuffer(32) });
    }
    for (const job of jobs) worker.postMessage(job);
    expect(cpu.mock.calls).toEqual(jobs.map(job => [job]));
    expect(cpu.mock.calls.every(([job], i) => job === jobs[i] && !('msmPort' in job))).toBe(true);
    expect(load.mock.calls).toEqual([['chrome-extension://test/ownership/runtime/prover-worker.js']]);
    expect(forbidden).not.toHaveBeenCalled();
  });

  it.each(['', '?msm=1', '?probe=1'])('removes WebGPU from the proof realm "%s" before any proof code loads', query => {
    const requestAdapter = vi.fn(() => { throw new Error('Unexpected adapter request'); });
    class WorkerNavigator { get gpu() { return { requestAdapter }; } }
    const device = new WorkerNavigator();
    const seen: unknown[] = [];
    const scope = {
      location: new URL('chrome-extension://test/ownership/runtime/guard.js' + query), navigator: device,
      Worker: class {}, console: {}, postMessage: vi.fn(), fetch: vi.fn(), onmessage: null,
      importScripts: () => { seen.push(device.gpu); },
    };
    runInNewContext(script, { self: scope, URL, Request, Response, Headers, Uint8Array, TransformStream });
    // The probe realm loads no proof code. The two others load exactly one script, after the removal.
    expect(seen).toEqual(query === '?probe=1' ? [] : [undefined]);
    expect(device.gpu).toBeUndefined();
    expect(Object.hasOwn(WorkerNavigator.prototype, 'gpu')).toBe(false);
    expect(Object.getOwnPropertyDescriptor(device, 'gpu')).toEqual({
      value: undefined, writable: false, enumerable: false, configurable: false,
    });
    expect(requestAdapter).not.toHaveBeenCalled();
  });

  it('loads no proof code when WebGPU cannot be removed', () => {
    const device = Object.defineProperty({}, 'gpu', { value: {}, configurable: false });
    const load = vi.fn();
    const scope = {
      location: new URL('chrome-extension://test/ownership/runtime/guard.js'), navigator: device,
      Worker: class {}, console: {}, postMessage: vi.fn(), fetch: vi.fn(), onmessage: null, importScripts: load,
    };
    expect(() => runInNewContext(script, { self: scope, URL, Request, Response, Headers, Uint8Array, TransformStream })).toThrow();
    expect(load).not.toHaveBeenCalled();
    expect(scope.onmessage).toBeNull();
  });

  it.each(['', '?msm=1'])('reads public files offline and only fetches local code for worker %s', async query => {
    const { scope, get, match, load } = install(query);
    expect(load).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledWith('chrome-extension://test/ownership/runtime/' + (query ? 'msm-worker.js' : 'prover-worker.js'));
    const url = cdn + 'ownership.pk.part0063';
    match.mockResolvedValueOnce(new Response(new Uint8Array(8998123)));
    const data = await scope.fetch(url, { headers: { 'X-Secret': 'ignored' } });
    expect((await data.arrayBuffer()).byteLength).toBe(8998123);
    expect(match).toHaveBeenCalledWith(url, expect.objectContaining({ cacheName: OWNERSHIP_CACHE }));
    await expect(scope.fetch(url)).rejects.toThrow();
    await expect(scope.fetch(cdn + 'ownership-destination.ccs')).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
    await scope.fetch('msmworker.wasm', { headers: { 'X-Secret': 'ignored' } });
    expect(get).toHaveBeenCalledWith('chrome-extension://test/ownership/runtime/msmworker.wasm', expect.objectContaining({
      method: 'GET', credentials: 'omit', redirect: 'error', headers: {}, referrerPolicy: 'no-referrer',
    }));
    await expect(scope.fetch(url + '?data=1')).rejects.toThrow();
    await expect(scope.fetch(url, { method: 'POST', body: 'denied' })).rejects.toThrow();
    await expect(scope.fetch(cdn + 'ownership.pk.part0064')).rejects.toThrow();
    await expect(scope.fetch('https://other.example/')).rejects.toThrow();
    await expect(scope.fetch(cdn + 'ownership.pk')).rejects.toThrow();
    expect(get).toHaveBeenCalledOnce();
    expect(() => scope.importScripts(url)).toThrow();
    expect(() => new scope.Worker(url)).toThrow();
  });

  it('bounds responses before decoding, even with a missing or dishonest content length', async () => {
    const { scope, get, match } = install();
    const url = cdn + 'ownership.pk.part0063';
    match.mockResolvedValueOnce(new Response(new Uint8Array(1), { headers: { 'content-length': '9999999999' } }));
    await expect(scope.fetch(url)).rejects.toThrow();
    match.mockResolvedValueOnce(new Response(new Uint8Array(8998124), { headers: { 'content-length': '8998123' } }));
    await expect((await scope.fetch(url)).arrayBuffer()).rejects.toThrow();
    match.mockResolvedValueOnce(new Response(new Uint8Array(4)));
    await expect((await scope.fetch(url)).arrayBuffer()).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
  });

  it('selects the signed chunk reader without making any arbitrary remote range requests', async () => {
    const { scope, get } = install();
    const key = cdn + 'ownership.pk';
    expect((await scope.fetch(key, { headers: { Range: 'bytes=0-63' } })).status).toBe(200);
    await expect(scope.fetch(key, { headers: { Range: 'bytes=0-1065962731' } })).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
  });

  it('routes nested workers through the guard and wipes transferred bytes after encoding', () => {
    const { scope, upstream } = install();
    expect(new scope.Worker('msm-worker.js').url).toBe('chrome-extension://test/ownership/runtime/guard.js?msm=1');
    const key = new Uint8Array(96).fill(21);
    scope.onmessage({ data: { type: 'prove', id: 'prove', request: { path: {} }, masterXPrv: key } });
    expect(key.every(b => b === 0)).toBe(true);
    expect(JSON.parse(upstream.mock.calls[0][0].data.requestJson)).toEqual({ path: {}, master_xprv_hex: '15'.repeat(96) });
  });
});
