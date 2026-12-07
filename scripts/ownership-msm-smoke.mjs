// Chromium hardware smoke for both BLS12-381 groups. Public deterministic
// vectors only. Set CHROMIUM_PATH and optionally pass --large for full shards.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { bls12_381 } from '@noble/curves/bls12-381.js';
import { createHash } from 'node:crypto';

const executablePath = process.env.CHROMIUM_PATH;
assert.ok(executablePath, 'Set CHROMIUM_PATH to a WebGPU-capable Chromium executable');
const browser = await chromium.launch({ executablePath, headless: true, args: [
  '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>',
] });
try {
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' });
  await page.route('**/*', route => route.request().url() === 'http://127.0.0.1/'
    ? route.fulfill({ contentType: 'text/html', body: '<title>Public MSM tests</title>' }) : route.abort());
  await page.goto('http://127.0.0.1/');
  for (const name of ['msmCurve', 'msmFinish', 'msm']) {
    await page.addScriptTag({ content: await readFile(new URL('../src/chains/cardano/ownership/' + name + '.js', import.meta.url), 'utf8') });
  }
  const start = performance.now();
  const gpu = await page.evaluate(async () => {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || adapter.info?.isFallbackAdapter) throw new Error('Hardware WebGPU required');
    const device = await adapter.requestDevice();
    self.testMSM = await self.createOwnershipMSM(device);
    return adapter.info.vendor;
  });
  console.log('Started shader compilation on', gpu, Math.round(performance.now() - start), 'ms');
  for (const g2 of [false, true]) {
    const group = g2 ? bls12_381.G2 : bls12_381.G1;
    const order = bls12_381.fields.Fr.ORDER;
    const encode = point => point.toHex(false);
    const bases = [0, 1, 2, -1, 19, 7, 7, -31, 37, 11, 1, 2, -47, 3, 5, 13];
    const points = bases.map(k => encode(!k ? group.Point.ZERO : group.Point.BASE.multiply((BigInt(k) + order) % order)));
    const inputs = [0n, 1n, 2n, 4095n, 4096n, 4097n, 1n << 254n, order - 1n, order - 2n];
    for (let i = 0; i < 248; i++) {
      const digest = createHash('sha256').update('public MSM test ' + i).digest('hex');
      inputs.push(BigInt('0x' + digest) % order);
    }
    const sizes = process.argv.includes('--large') ? [1057, 8192, g2 ? 94658 : 149797] : [1057];
    for (const count of sizes) {
      let total = 0n;
      for (let i = 0; i < count; i++) {
        total += BigInt(bases[i % bases.length]) * (i < 1025 ? 1n : inputs[i % inputs.length]);
      }
      total = (total % order + order) % order;
      const expected = encode(total ? group.Point.BASE.multiply(total) : group.Point.ZERO);
      const report = await page.evaluate(async ({ g2, count, points, inputs }) => {
        const bytes = hex => Uint8Array.from(hex.match(/../g), v => parseInt(v, 16));
        const bases = points.map(bytes);
        const values = inputs.map(bytes);
        const pts = new Uint8Array(count * bases[0].length);
        const scs = new Uint8Array(32 * count);
        for (let i = 0; i < count; i++) {
          pts.set(bases[i % bases.length], i * bases[0].length);
          scs.set(values[i < 1025 ? 1 : i % values.length], i * 32);
        }
        const started = performance.now();
        const actual = await self.testMSM({ points: pts, scalars: scs, g2 });
        return { result: Array.from(actual, b => b.toString(16).padStart(2, '0')).join(''), ms: Math.round(performance.now() - started) };
      }, { g2, count, points, inputs: inputs.map(n => n.toString(16).padStart(64, '0')) });
      assert.equal(report.result, expected);
      console.log('PASS', g2 ? 'G2' : 'G1', count, 'points', report.ms, 'ms');
    }
    await page.evaluate(async g2 => {
      const points = new Uint8Array(g2 ? 192 : 96);
      points[0] = 0x40;
      points[points.length - 1] = 1;
      try { await self.testMSM({ points, scalars: new Uint8Array(32), g2 }); }
      catch { return; }
      throw new Error('Accepted malformed infinity');
    }, g2);
  }
} finally {
  await browser.close();
}
