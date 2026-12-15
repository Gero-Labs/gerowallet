// @vitest-environment node
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { bls12_381 as bls } from '@noble/curves/bls12-381';
import { blake2b } from '@noble/hashes/blake2.js';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const { createHash, webcrypto } = createRequire(import.meta.url)('node:crypto');
const pinned = name => readFileSync(new URL('../src/vendor/ownership/runtime/' + name, import.meta.url));
const guard = readFileSync(new URL('../src/chains/cardano/ownership/guard.js', import.meta.url), 'utf8');

// Execute the real guarded shard and its WASM kernels. Only the tiny public
// point file is synthetic. No browser, adapter, network or wallet is needed.
describe('parallel ownership CPU worker', () => {
  let chunk;
  let reply;
  const forbidden = vi.fn(() => { throw new Error('Unexpected device access'); });
  const assets = 'https://example.invalid/ownership/assets/';
  const worker = createContext({
    URL, Request, Response, Headers, Uint8Array, Uint8ClampedArray, ArrayBuffer, SharedArrayBuffer,
    TextEncoder, TextDecoder, WebAssembly, performance, crypto: webcrypto, setTimeout, clearTimeout,
    console: {}, Worker: class {}, location: new URL('https://example.invalid/ownership/runtime/guard.js?msm=1'),
    navigator: { gpu: { requestAdapter: forbidden, requestDevice: forbidden, queue: { writeBuffer: forbidden } } },
    openOwnershipGPU: forbidden,
    fetch: async url => {
      // Use an allowed local asset URL as the in-memory chunk fixture.
      if (url !== assets + 'ownership.vk') throw new Error('Unexpected fetch');
      return new Response(chunk);
    },
    postMessage: value => { reply = value; },
    importScripts: url => {
      const name = new URL(url).pathname.split('/').at(-1);
      if (!['msm-worker.js', 'wasm_exec.js'].includes(name)) throw new Error('Unexpected worker dependency');
      runInContext(pinned(name).toString(), worker);
    },
  });
  beforeAll(async () => {
    runInContext('self = globalThis', worker);
    runInContext(guard, worker);
    const compiledModule = await WebAssembly.compile(pinned('msmworker.wasm'));
    await worker.onmessage({ data: { type: 'init', compiledModule, webgpu: true } });
    expect(reply.type, reply.error).toBe('ready');
    // The guard removes WebGPU from the shard realm before the pinned worker loads.
    expect(worker.navigator.gpu).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(worker.navigator, 'gpu')).toMatchObject({ writable: false, configurable: false });
  });
  afterEach(() => { expect(forbidden).not.toHaveBeenCalled(); });

  async function sectionJob(section, invalidDigest) {
    const g2 = section === 'G2B';
    const point = (g2 ? bls.G2 : bls.G1).Point.BASE;
    chunk = point.toBytes(false);
    const size = chunk.byteLength;
    const entry = {
      path: 'ownership.vk', index: 0, size, offset: 0,
      sha256: 'sha256:' + createHash('sha256').update(chunk).digest('hex'),
      blake2b256: 'blake2b256:' + Buffer.from(blake2b(chunk, { dkLen: 32 })).toString('hex'),
    };
    if (invalidDigest) entry[invalidDigest] += '0';
    const pkPlan = JSON.stringify({
      base_url: assets, file_size: size, chunks: [entry],
      sections: { [section]: { elem_size: size, offset: 0, len: size } },
    });
    const scalars = new Uint8Array(new SharedArrayBuffer(32));
    scalars[31] = 5;
    reply = undefined;
    await worker.onmessage({ data: {
      id: 8, type: 'msm-section-range', lo: 0, hi: 1, section, g2, pkPlan,
      pinnedDecode: true, optW7: false, scs: scalars.buffer, msmPort: { postMessage: forbidden },
    } });
    expect(reply.id).toBe(8);
    if (invalidDigest) {
      expect(reply.error_code).toBe('chunk-integrity');
      expect(reply.partial).toBeUndefined();
    } else {
      expect(reply.partial, reply.error).toEqual(point.multiply(5n).toBytes(false));
      expect(scalars.every(x => !x)).toBe(true);
      expect(reply.bytes.used).toBe(size);
    }
  }
  it.each(['sha256', 'blake2b256'])('rejects a %s mismatch', digest => sectionJob('A', digest));
  it.each(['A', 'B', 'G2B', 'K', 'Basis', 'BasisExpSigma', 'Z'])('computes %s on CPU despite a stale port',
    section => sectionJob(section));

  // For n=2 the polynomial 1 + 2x evaluates to (3, -1) at +/-1 and
  // (15, -13) at +/-7. The two-element bit reversal is the identity.
  const p = bls.fields.Fr.ORDER;
  const encode = values => Buffer.from(values.map(v => v.toString(16).padStart(64, '0')).join(''), 'hex');
  it.each([
    [true, false, [3n, p - 1n], [1n, 2n]],
    [false, true, [1n, 2n], [15n, p - 13n]],
    [true, true, [15n, p - 13n], [1n, 2n]],
  ])('writes CPU FFT results back to shared memory (inverse=%s, coset=%s)', async (inverse, coset, input, expected) => {
    const vec = new SharedArrayBuffer(64);
    new Uint8Array(vec).set(encode(input));
    reply = undefined;
    await worker.onmessage({ data: { id: 9, type: 'fft-transform', inverse, coset, cardinality: 2, vec } });
    expect(reply.partial, reply.error).toEqual(new Uint8Array(0));
    expect(Buffer.from(vec)).toEqual(encode(expected));
  });
});
