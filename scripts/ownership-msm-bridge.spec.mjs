// @vitest-environment node
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { MessageChannel } from 'node:worker_threads';
import { bls12_381 as bls } from '@noble/curves/bls12-381';
import { blake2b } from '@noble/hashes/blake2.js';
import { beforeAll, describe, expect, it } from 'vitest';

const { createHash, webcrypto } = createRequire(import.meta.url)('node:crypto');
const bridge = name => readFileSync(new URL('../src/chains/cardano/ownership/' + name, import.meta.url), 'utf8');
const pinned = name => readFileSync(new URL('../src/vendor/ownership/runtime/' + name, import.meta.url));
const scope = createContext({ Uint32Array, Uint8Array });
runInContext('self = globalThis', scope);
runInContext(bridge('msmFinish.js'), scope);

// Build independent Jacobians via noble. Non-unit Z catches accidentally
// treating Jacobian coordinates as homogeneous or as affine.
function encode(g2, points) {
  const f = g2 ? bls.fields.Fp2 : bls.fields.Fp;
  const words = [];
  for (const [i, point] of points.entries()) {
    const { x, y } = point.toAffine();
    const z = point.is0() ? f.ZERO : g2 ? { c0: BigInt(i + 2), c1: 7n } : BigInt(i + 2);
    const zz = f.sqr(z);
    for (const coord of [f.mul(x, zz), f.mul(y, f.mul(zz, z)), z]) {
      for (const limb of g2 ? [coord.c0, coord.c1] : [coord]) {
        let mont = (limb << 384n) % bls.fields.Fp.ORDER;
        for (let j = 0; j < 12; j++) {
          words.push(Number(mont & 0xffffffffn));
          mont >>= 32n;
        }
      }
    }
  }
  return Uint32Array.from(words);
}

describe.each([false, true])('BLS12-381 shard output (g2=%s)', g2 => {
  const { BASE, ZERO } = (g2 ? bls.G2 : bls.G1).Point;
  it('recombines signed windows, equal points, cancellation and infinity', () => {
    const base = BASE.multiply(1024n);
    for (const points of [
      [ZERO], [BASE], [base, BASE], [base.negate(), BASE], [BASE, ZERO, base.negate(), base, ZERO],
    ]) {
      const words = encode(g2, points);
      const expected = points.reduceRight((sum, point) => sum.multiply(1024n).add(point), ZERO);
      expect(scope.finishOwnershipMSM(words, g2, 10)).toEqual(expected.toBytes(false));
      expect(words.every(word => !word)).toBe(true);
    }
  });
  it('recombines the full 255-bit GPU readback in least-significant order', () => {
    const scalar = bls.fields.Fr.ORDER - 1n;
    const points = Array.from({ length: 255 }, (_, i) =>
      scalar & (1n << BigInt(i)) ? BASE : ZERO);
    const words = encode(g2, points);
    expect(scope.finishOwnershipMSM(words, g2, 1)).toEqual(BASE.negate().toBytes(false));
    expect(words.every(word => !word)).toBe(true);
  });
  it('rejects non-canonical and off-curve windows and wipes them on error', () => {
    for (const corrupt of [words => words.fill(0xffffffff), words => { words[0] ^= 1; }]) {
      const words = encode(g2, [BASE]);
      corrupt(words);
      expect(() => scope.finishOwnershipMSM(words, g2, 12)).toThrow();
      expect(words.every(word => !word)).toBe(true);
    }
  });
});

// Exercise the actual pinned worker, including its WASM digest checker and
// CPU fallback. Only the chunk source and the GPU endpoint are synthetic.
describe('authenticated MSM bridge', () => {
  let chunk;
  let reply;
  const worker = createContext({
    URL, Uint8Array, Uint8ClampedArray, ArrayBuffer, SharedArrayBuffer, TextEncoder, TextDecoder,
    WebAssembly, performance, crypto: webcrypto, setTimeout, clearTimeout,
    location: { href: 'https://example.invalid/' },
    fetch: async () => new Response(chunk),
    postMessage: value => { reply = value; },
    importScripts: name => {
      if (name !== 'wasm_exec.js') throw new Error('Unexpected worker dependency');
      runInContext(pinned(name).toString(), worker);
    },
  });
  beforeAll(async () => {
    runInContext('self = globalThis', worker);
    runInContext(pinned('msm-worker.js').toString(), worker);
    runInContext(bridge('msmBridge.js'), worker);
    const compiledModule = await WebAssembly.compile(pinned('msmworker.wasm'));
    await worker.onmessage({ data: { type: 'init', compiledModule } });
    expect(reply.type, reply.error).toBe('ready');
  });

  async function exercise({ g2 = false, invalidDigest, decline = false, gpu = true }) {
    const point = (g2 ? bls.G2 : bls.G1).Point.BASE;
    chunk = point.toBytes(false);
    const size = chunk.byteLength;
    const entry = {
      path: 'points', index: 0, size, offset: 0,
      sha256: 'sha256:' + createHash('sha256').update(chunk).digest('hex'),
      blake2b256: 'blake2b256:' + Buffer.from(blake2b(chunk, { dkLen: 32 })).toString('hex'),
    };
    if (invalidDigest) entry[invalidDigest] += '0';
    const pkPlan = JSON.stringify({
      base_url: 'https://example.invalid/', file_size: size, chunks: [entry],
      sections: { A: { elem_size: size, offset: 0, len: size } },
    });
    const scalars = new Uint8Array(new SharedArrayBuffer(32));
    scalars[31] = 5;
    const { port1, port2 } = new MessageChannel();
    const seen = [];
    const expected = point.multiply(5n).toBytes(false);
    port2.onmessage = ({ data }) => {
      seen.push([data.g2, data.points, data.scalars[31], data.scalars.buffer instanceof SharedArrayBuffer]);
      port2.postMessage({ partial: decline ? new Uint8Array(3) : expected });
    };
    try {
      await worker.onmessage({ data: {
        id: 8, type: 'msm-section-range', lo: 0, hi: 1, section: 'A', g2, pkPlan,
        pinnedDecode: true, optW7: true, scs: scalars.buffer, msmPort: gpu ? port1 : undefined,
      } });
      expect(reply.id).toBe(8);
      expect(scalars.every(x => !x)).toBe(true);
      expect(seen).toEqual(gpu && !invalidDigest ? [[g2, chunk, 5, true]] : []);
      if (invalidDigest) {
        expect(reply.error_code).toBe('chunk-integrity');
        expect(reply.partial).toBeUndefined();
      } else {
        expect(reply.partial).toEqual(expected);
        expect(reply.timings.w7_applied).toBe(1);
        expect(reply.bytes.used).toBe(size);
      }
    } finally {
      port1.close();
      port2.close();
    }
  }
  it.each(['sha256', 'blake2b256'])('fails closed before dispatch on %s mismatch', invalidDigest =>
    exercise({ invalidDigest }));
  it.each([false, true])('uses only verified points and authentic ABI (g2=%s)', g2 => exercise({ g2 }));
  it.each([false, true])('retries malformed GPU replies in WASM (g2=%s)', g2 => exercise({ g2, decline: true }));
  it('keeps the original CPU path without a private port', () => exercise({ gpu: false }));
});
