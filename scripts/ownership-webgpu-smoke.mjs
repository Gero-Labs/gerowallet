// Run with CHROMIUM_PATH set to a WebGPU-capable Chromium executable.
// No extension build, proving assets, wallet credentials or network required.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';

const SMALL = 256;
const FULL = 1 << 21;
const P = 52435875175126190479447740508185965837690552500527637822603658699938581184513n;
const shapes = [
  { inverse: true, coset: false },
  { inverse: false, coset: true },
  { inverse: true, coset: true },
];

function pow(base, exponent) {
  let value = 1n;
  for (const digit of exponent.toString(2)) {
    value = value * value % P;
    if (digit === '1') value = value * base % P;
  }
  return value;
}

// Direct O(n²) polynomial evaluation, independent of the GPU's radix-2 stages,
// Montgomery arithmetic and root tables. gnark stores coefficients bit-reversed
// and evaluations in natural order. All wire elements are 32-byte big-endian.
function dft(input, { inverse, coset }) {
  const n = BigInt(input.length);
  const reverse = k => parseInt(k.toString(2).padStart(Math.log2(input.length), '0').split('').reverse().join(''), 2);
  const root = pow(7n, (P - 1n) / n);
  const step = inverse ? pow(root, P - 2n) : root;
  const shift = coset ? 7n : 1n;
  const invN = pow(n, P - 2n);
  const coefficients = inverse ? input : input.map((_, i) => input[reverse(i)]);
  const result = [];
  for (let k = 0; k < input.length; k++) {
    const point = pow(step, BigInt(k)) * (inverse ? 1n : shift) % P;
    const value = coefficients.reduceRight((sum, x) => (sum * point + x) % P, 0n);
    if (inverse) result[reverse(k)] = value * invN * pow(shift, P - 1n - BigInt(k)) % P;
    else result[k] = value;
  }
  return result;
}

const values = [0n, 1n, P - 1n, P - 2n, P >> 1n, (P >> 1n) + 1n];
for (let bit = 16n; bit < 255n; bit += 16n) {
  const x = 1n << bit;
  values.push(x - 1n, x, x + 1n, P - x - 1n, P - x, P - x + 1n);
}
while (values.length < SMALL) {
  const hash = createHash('sha256').update('public-hfft-vector-' + values.length).digest('hex');
  values.push(BigInt('0x' + hash) % P);
}
const hex = x => x.toString(16).padStart(64, '0');
const input = Array.from(Buffer.from(values.map(hex).join(''), 'hex'));
const expected = shapes.map(shape => dft(values, shape));
assert.deepEqual(dft(expected[1], shapes[2]), values, 'CPU coset round trip failed');

// Run inside a disposable classic worker, just like the browser prover.
function workerMain() {
  self.onmessage = async ({ data: { cardinality, input, shapes } }) => {
    let gpu;
    let phase = 'WebGPU initialization and self-test';
    try {
      if (!self.crossOriginIsolated || !navigator.gpu) throw new Error('WebGPU or cross-origin isolation unavailable');
      gpu = await self.openOwnershipGPU();
      const vec = new SharedArrayBuffer(cardinality * 32);
      const bytes = new Uint8Array(vec);
      const transform = shape => gpu.transform({ vec, cardinality, ...shape });
      const output = [];
      if (bytes.length === input.length) {
        for (const shape of shapes) {
          phase = 'small transform ' + JSON.stringify(shape);
          bytes.set(input);
          await transform(shape);
          output.push(Array.from(bytes));
        }
      } else {
        // Vary every block's first element to exercise high-index twiddles.
        // Retain a full copy to compare every byte, including leading zeroes.
        const original = new Uint8Array(bytes.length);
        const view = new DataView(original.buffer);
        for (let offset = 0; offset < bytes.length; offset += input.length) {
          original.set(input, offset);
          view.setUint32(offset + 28, offset / input.length);
        }
        bytes.set(original);
        phase = 'full forward coset transform';
        await transform({ inverse: false, coset: true });
        if (bytes.every((x, i) => x === original[i])) throw new Error('Forward transform did not change the vector');
        phase = 'full inverse coset transform';
        await transform({ inverse: true, coset: true });
        const mismatch = bytes.findIndex((x, i) => x !== original[i]);
        if (mismatch !== -1) throw new Error('Round trip differs at byte ' + mismatch);
      }
      self.postMessage({ output });
    } catch (error) {
      self.postMessage({ error: phase + ' failed. ' + error.message });
    } finally {
      gpu?.close();
    }
  };
}

const source = await readFile(new URL('../src/chains/cardano/ownership/webgpu.js', import.meta.url), 'utf8');
const declaration = 'const N = 1 << 21;';
assert.equal(source.split(declaration).length, 2, 'Expected a single production cardinality declaration');
// Only the reduced-size worker gets this in-memory substitution. The full
// round trip loads the untouched shipping source. No test API is built in.
const smallSource = source.replace(declaration, 'const N = ' + SMALL + ';');
const executablePath = process.env.CHROMIUM_PATH;
assert.ok(executablePath, 'Set CHROMIUM_PATH to the Chromium executable');
const browser = await chromium.launch({
  executablePath, headless: true,
  args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>'],
});
try {
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
  // A synthetic isolated origin enables SharedArrayBuffer. No HTTP server runs.
  const origin = 'http://127.0.0.1/';
  await context.route('**/*', route => route.request().url() === origin ? route.fulfill({
    contentType: 'text/html', body: '<!doctype html><title>Public HFFT test</title>',
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
  }) : route.abort());
  const page = await context.newPage();
  await page.goto(origin);
  async function run(script, cardinality) {
    return page.evaluate(async ({ script, harness, ...args }) => {
      const url = URL.createObjectURL(new Blob([script, '\n(', harness, ')();'], { type: 'text/javascript' }));
      const worker = new Worker(url);
      let timer;
      try {
        return await new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error('WebGPU worker timed out')), 120_000);
          worker.onerror = event => reject(new Error(event.message));
          worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.output);
          worker.postMessage(args);
        });
      } finally {
        clearTimeout(timer);
        worker.terminate();
        URL.revokeObjectURL(url);
      }
    }, { script, harness: workerMain.toString(), cardinality, input, shapes });
  }

  const actual = await run(smallSource, SMALL);
  assert.equal(actual.length, shapes.length);
  for (const [index, shape] of shapes.entries()) {
    const bytes = Buffer.from(actual[index]);
    assert.equal(bytes.length, SMALL * 32);
    for (let i = 0; i < SMALL; i++) {
      assert.equal(bytes.toString('hex', i * 32, (i + 1) * 32), hex(expected[index][i]),
        'Field mismatch at index ' + i + ' for ' + JSON.stringify(shape));
    }
    console.log('PASS', SMALL, 'elements against BigInt DFT', shape);
  }
  await run(source, FULL);
  console.log('PASS', FULL, 'elements in production WebGPU coset round trip');
} finally {
  await browser.close();
}
