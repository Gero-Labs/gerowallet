// Direct arithmetic checks for msmCurve.js. Supply CHROMIUM_PATH. All
// points and field values are public. No extension or proving data needed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { bls12_381 as bls } from '@noble/curves/bls12-381.js';
import { chromium } from 'playwright';

const p = bls.fields.Fp.ORDER;
const r = (1n << 384n) % p;
const inverseR = bls.fields.Fp.inv(r);
const bytes = x => Buffer.from(x.toString(16).padStart(96, '0'), 'hex');
const words = x => Array.from({ length: 12 }, (_, i) => Number((x >> BigInt(32 * i)) & 0xffffffffn));

// Exercise carries and borrows at packed-word and internal digit boundaries.
const field = [0n, 1n, p - 1n, p - 2n, p / 2n, p / 2n + 1n];
for (let bit = 12n; bit < 381n; bit += 12n) {
  const a = 1n << bit;
  field.push(a - 1n, a, a + 1n, p - a - 1n, p - a, p - a + 1n);
}
while (field.length < 256) {
  const digest = createHash('sha512').update('public BLS12-381 field ' + field.length).digest('hex');
  field.push(BigInt('0x' + digest) % p);
}
const pairs = field.flatMap((x, i) => [x, field[(i * 59 + 11) % field.length]]);
const expectedField = field.flatMap((x, i) => {
  const y = pairs[2 * i + 1];
  return [(x + y) % p, (x + p - y) % p, x * y * inverseR % p, x * x * inverseR % p].flatMap(words);
});

const harness = `
@group(0) @binding(0) var<storage,read> rawPoints:array<u32>;
@group(0) @binding(1) var<storage,read_write> invalid:atomic<u32>;
@group(0) @binding(2) var<storage,read_write> points:array<Point>;
@group(0) @binding(3) var<storage,read_write> result:array<Point>;
@group(0) @binding(4) var<storage,read> elements:array<Fp>;
@group(0) @binding(5) var<storage,read_write> computed:array<Fp>;
@compute @workgroup_size(64) fn arithmetic(@builtin(global_invocation_id) id:vec3u) {
  let a = elements[2u * id.x]; let b = elements[2u * id.x + 1u];
  computed[4u * id.x] = fpAdd(a,b);
  computed[4u * id.x+1u] = fpSub(a,b);
  computed[4u * id.x+2u] = fpMul(a,b);
  computed[4u * id.x+3u] = fpMul(a,a);
}
@compute @workgroup_size(64) fn decode(@builtin(global_invocation_id) id:vec3u) {
  points[id.x] = pointDecode(id.x);
}
@compute @workgroup_size(64) fn mixed(@builtin(global_invocation_id) id:vec3u) {
  result[id.x] = pointMixed(points[2u*id.x], points[2u*id.x+1u]);
}
@compute @workgroup_size(64) fn doubled(@builtin(global_invocation_id) id:vec3u) {
  points[id.x] = pointNeg(pointDouble(points[id.x]));
}
@compute @workgroup_size(64) fn sum(@builtin(global_invocation_id) id:vec3u) {
  result[id.x] = pointAdd(points[2u*id.x], points[2u*id.x+1u]);
}`;

async function checkGroup(page, g2) {
  const group = (g2 ? bls.G2 : bls.G1).Point;
  const fp = g2 ? bls.fields.Fp2 : bls.fields.Fp;
  const points = Array.from({ length: 128 }, (_, i) => group.BASE.multiply(BigInt(i + 1)));
  points[0] = group.ZERO;
  points[3] = group.ZERO;
  points[5] = points[4];
  points[7] = points[6].negate();
  points[8] = points[9] = group.ZERO;
  const enc = point => Buffer.from(point.toBytes(false));
  const malformed = [
    Buffer.from(enc(group.ZERO)), Buffer.from(enc(group.BASE)), Buffer.from(enc(group.BASE)), Buffer.from(enc(group.BASE)),
  ];
  malformed[0][malformed[0].length - 1] = 1; // Nonzero infinity payload
  malformed[1][0] |= 0x80; // Compressed flag
  malformed[2][malformed[2].length - 1] ^= 1; // Off curve
  bytes(p).copy(malformed[3]); // Noncanonical coordinate
  const actual = await page.evaluate(async ({ g2, harness, raw, elements, bad }) => {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter) throw new Error('Hardware WebGPU required');
    const device = await adapter.requestDevice();
    try {
      const module = device.createShaderModule({ code: self.ownershipCurveWGSL(g2) + harness });
      const entries = ['decode', 'mixed', 'doubled', 'sum'];
      if (!g2) entries.push('arithmetic');
      const pipes = new Map(await Promise.all(entries.map(async entryPoint => [entryPoint,
        await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } })])));
      const usage = GPUBufferUsage;
      const stride = g2 ? 288 : 144;
      const buffers = [raw.length, 4, stride * 128, stride * 64, elements.length * 4, elements.length * 8].map(size =>
        device.createBuffer({ size, usage: usage.STORAGE | usage.COPY_DST | usage.COPY_SRC }));
      const read = device.createBuffer({ size: Math.max(buffers[5].size, buffers[2].size), usage: usage.COPY_DST | usage.MAP_READ });
      const dispatch = async (op, count, bindings, output) => {
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        const pipe = pipes.get(op);
        pass.setPipeline(pipe);
        pass.setBindGroup(0, device.createBindGroup({
          layout: pipe.getBindGroupLayout(0),
          entries: bindings.map(binding => ({ binding, resource: { buffer: buffers[binding] } })),
        }));
        pass.dispatchWorkgroups(count / 64);
        pass.end();
        const size = buffers[output].size;
        encoder.copyBufferToBuffer(buffers[output], 0, read, 0, size);
        device.queue.submit([encoder.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        try { return Array.from(new Uint32Array(read.getMappedRange(0, size))); }
        finally { read.unmap(); }
      };
      device.queue.writeBuffer(buffers[0], 0, Uint8Array.from(raw));
      device.queue.writeBuffer(buffers[4], 0, Uint32Array.from(elements));
      const arith = g2 ? [] : await dispatch('arithmetic', elements.length / 24, [4, 5], 5);
      const valid = await dispatch('decode', 128, [0, 1, 2], 1);
      const mixed = await dispatch('mixed', 64, [2, 3], 3);
      const doubled = await dispatch('doubled', 128, [2], 2);
      const sum = await dispatch('sum', 64, [2, 3], 3);
      for (const invalid of bad) {
        device.queue.writeBuffer(buffers[0], 0, Uint8Array.from(invalid));
        device.queue.writeBuffer(buffers[1], 0, new Uint32Array(1));
        const [flag] = await dispatch('decode', 128, [0, 1, 2], 1);
        if (flag !== 1) throw new Error('Malformed point accepted');
      }
      return { valid, arith, mixed, doubled, sum };
    } finally { device.destroy(); }
  }, { g2, harness, raw: [...Buffer.concat(points.map(enc))], elements: pairs.flatMap(words), bad: malformed.map(b => [...b]) });
  assert.deepEqual(actual.valid, [0]);
  if (!g2) assert.deepEqual(actual.arith, expectedField);
  function check(values, expected) {
    let cursor = 0;
    function read() {
      let x = 0n;
      for (let i = 0; i < 12; i++) x |= BigInt(values[cursor++]) << BigInt(i * 32);
      assert.ok(x < p);
      return x * inverseR % p;
    }
    const readF = () => g2 ? { c0: read(), c1: read() } : read();
    for (const point of expected) {
      const x = readF(), y = readF(), z = readF();
      if (fp.is0(z)) { assert.ok(point.is0()); continue; }
      const iz = fp.inv(z);
      const affine = { x: fp.mul(x, fp.sqr(iz)), y: fp.mul(y, fp.mul(fp.sqr(iz), iz)) };
      assert.deepEqual(affine, point.toAffine());
    }
    assert.equal(cursor, values.length);
  }
  const sums = points => Array.from({ length: 64 }, (_, i) => points[2 * i].add(points[2 * i + 1]));
  const doubled = points.map(point => point.double().negate());
  check(actual.mixed, sums(points));
  check(actual.doubled, doubled);
  check(actual.sum, sums(doubled));
  console.log('PASS', g2 ? 'G2' : 'G1', 'Jacobian and mixed addition, negation, doubling and invalid encodings');
}

const executablePath = process.env.CHROMIUM_PATH;
assert.ok(executablePath, 'Set CHROMIUM_PATH to the Chromium executable');
const browser = await chromium.launch({ executablePath, headless: true, args: [
  '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>',
] });
try {
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' });
  await page.route('**/*', route => route.request().url() === 'http://127.0.0.1/'
    ? route.fulfill({ contentType: 'text/html', body: '<title>Public curve arithmetic</title>' }) : route.abort());
  await page.goto('http://127.0.0.1/');
  const source = new URL('../src/chains/cardano/ownership/msmCurve.js', import.meta.url);
  await page.addScriptTag({ content: await readFile(source, 'utf8') });
  await checkGroup(page, false);
  await checkGroup(page, true);
} finally {
  await browser.close();
}
