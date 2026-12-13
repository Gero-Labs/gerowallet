// @vitest-environment node
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

// The Vite alias for 'crypto' would hand the Go runtime a polyfill without getRandomValues.
const { webcrypto } = createRequire(import.meta.url)('node:crypto');

const pinned = name => readFileSync(new URL('../src/vendor/ownership/runtime/' + name, import.meta.url));
const guard = readFileSync(new URL('../src/chains/cardano/ownership/guard.js', import.meta.url), 'utf8');
const runtime = 'chrome-extension://test/ownership/runtime/';

// Run the real guard, prover worker, Go bridge and pinned prover in a context shaped like the
// extension's prover worker, then ask the Go program which engine it selects, through
// proof-tool's own probeMSMEngine. Only Worker is a stand-in: it records what the prover starts.
// No proving key, wallet key or network is involved.
async function selectEngine({ parallel, sharing }) {
  const started = [];
  const replies = [];
  const adapter = vi.fn(() => { throw new Error('Unexpected device access'); });
  class WorkerNavigator {
    hardwareConcurrency = 16;
    get gpu() { return { requestAdapter: adapter, requestDevice: adapter }; }
  }
  class NestedWorker {
    constructor(url) {
      this.url = String(url);
      started.push(this.url);
    }
    addEventListener() {}
    removeEventListener() {}
    terminate() {}
    postMessage(message) {
      if (!this.url.endsWith('?probe=1')) return;
      if (sharing) Atomics.store(message, 0, 1);
      setTimeout(() => this.onmessage?.({ data: true }), 0);
    }
  }
  const realm = createContext({
    URL, Request, Response, Headers, Uint8Array, Uint8ClampedArray, ArrayBuffer, SharedArrayBuffer, Int32Array, Atomics,
    DataView, TextEncoder, TextDecoder, TransformStream, WebAssembly, performance, crypto: webcrypto, setTimeout, clearTimeout,
    console: {}, Worker: NestedWorker, navigator: new WorkerNavigator(), location: new URL(runtime + 'guard.js'),
    fetch: async url => {
      const name = new URL(url).pathname.split('/').at(-1);
      return new Response(pinned(name), {
        headers: { 'content-type': name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript' },
      });
    },
    postMessage: message => { replies.push(message); },
    importScripts: url => {
      const name = new URL(url).pathname.split('/').at(-1);
      if (!['prover-worker.js', 'wasm_exec.js'].includes(name)) throw new Error('Unexpected worker dependency');
      runInContext(pinned(name).toString(), realm);
    },
  });
  runInContext('self = globalThis', realm);
  runInContext(guard, realm);
  await realm.onmessage({ data: {
    id: 'init', type: 'init', wasmUrl: runtime + 'proof-destination.wasm', wasmExecUrl: runtime + 'wasm_exec.js',
    msmWorkerWasmUrl: runtime + 'msmworker.wasm', gogc: 15, gomemlimit: '3200MiB', parallel,
  } });
  const ready = replies.find(reply => reply.id === 'init');
  // prover.ts sets exactly these three switches from the guard's answer.
  const shared = parallel && ready?.shared === true;
  const probes = started.splice(0);
  const selected = await realm.probeMSMEngine(JSON.stringify({
    artifacts: { chunk_manifest_url: 'chrome-extension://test/ownership/assets/chunk-manifest.json', worker_js_url: runtime + 'msm-worker.js' },
    tuning: {
      force_cpu: !shared, worker_count: 8, shard_count: 8, range_fetch_concurrency: 2, chunk_prefetch_window: 2,
      chunk_readahead: 0, pinned_decode: true, opt_w1: shared, opt_w2: true, opt_w3: true, opt_w5: true, opt_w6: true,
      opt_w7: false, opt_w8: shared,
    },
  }));
  return { ready, probes, workers: started, selected, adapter, realm };
}

describe('ownership prover engine behind the guard', () => {
  it('starts eight CPU workers through the guard once the shared-memory probe passes', async () => {
    const { ready, probes, workers, selected, adapter, realm } = await selectEngine({ parallel: true, sharing: true });
    expect(ready).toEqual({ id: 'init', type: 'ready', shared: true });
    expect(probes).toEqual([runtime + 'guard.js?probe=1']);
    expect(selected.engine).toBe('sharded');
    expect(selected.applied_tuning.worker_count).toBe(8);
    // Eight MSM workers, and up to three transform workers if their start wins the race with the probe's close.
    expect(workers.length).toBeGreaterThanOrEqual(8);
    expect(workers.length).toBeLessThanOrEqual(11);
    expect(new Set(workers)).toEqual(new Set([runtime + 'guard.js?msm=1']));
    // The guard answers the Go bridge's read. It never changes the realm's own isolation state.
    expect(realm.crossOriginIsolated).toBeUndefined();
    expect(realm.navigator.gpu).toBeUndefined();
    expect(adapter).not.toHaveBeenCalled();
  }, 120_000);

  it.each([
    ['the pool is not requested', { parallel: false, sharing: true }, []],
    ['nested workers cannot share memory', { parallel: true, sharing: false }, [runtime + 'guard.js?probe=1']],
  ])('stays on one CPU worker when %s', async (_reason, options, expectedProbes) => {
    const { ready, probes, workers, selected, adapter, realm } = await selectEngine(options);
    expect(ready).toEqual({ id: 'init', type: 'ready', shared: false });
    expect(probes).toEqual(expectedProbes);
    expect(selected.engine).toBe('cpu');
    expect(workers).toEqual([]);
    expect(realm.navigator.gpu).toBeUndefined();
    expect(adapter).not.toHaveBeenCalled();
  }, 120_000);
});
