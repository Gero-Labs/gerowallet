// Browser-only accelerator for proof-tool's opt-W8 computeH worker protocol.
// See internal/msmengine/hfft_kernel.go at the pinned proof-tool revision.
// This classic worker script has no network, wallet, credential or key API.
// Its only private inputs are the witness-derived field vectors.
(() => {
  'use strict';
  const P = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;
  // gnark-crypto v0.21.0 bls12-381/fr.Generator and fft.GeneratorFullMultiplicativeGroup.
  const ROOT32 = 10238227357739495823651030575849232062558860180284477541189508159991286009131n;
  const SHIFT = 7n;
  const R = (1n << 256n) % P;
  const N = 1 << 21;
  const BLOCK = 1024;

  function pow(x, e) {
    let y = 1n;
    for (; e; e >>= 1n) {
      if (e & 1n) y = (y * x) % P;
      x = (x * x) % P;
    }
    return y;
  }

  // Store public powers in two short tables, indexed by the low and high
  // bits of the exponent. Never perform variable-time JS bigint math on a
  // witness. Only the public multipliers are encoded in Montgomery form.
  function powers(n, inverse, coset) {
    const root = pow(ROOT32, (1n << 32n) / BigInt(n));
    const stride = BLOCK + Math.ceil(n / BLOCK);
    const words = new Uint32Array(2 * stride * 8);
    function table(offset, base, factor) {
      const high = pow(base, BigInt(BLOCK));
      let x = factor * R % P;
      for (let i = 0; i < stride; i++) {
        if (i === BLOCK) x = R;
        for (let j = 0; j < 8; j++) words[8 * (offset + i) + j] = Number(x >> BigInt(32 * j) & 0xffffffffn);
        x = x * (i < BLOCK ? base : high) % P;
      }
    }
    table(0, inverse ? pow(root, P - 2n) : root, 1n);
    const shift = coset ? SHIFT : 1n;
    table(stride, inverse ? pow(shift, P - 2n) : shift, inverse ? pow(BigInt(n), P - 2n) : 1n);
    return { words, stride };
  }

  // Generate fixed limb accesses for the inner loops. Dynamic indexing into
  // private arrays otherwise spills entire field elements on some drivers.
  const limbs = fn => Array.from({ length: 8 }, (_, j) => fn(j)).join('\n');
  const prime = Array.from({ length: 8 }, (_, j) => Number(P >> BigInt(32 * j) & 0xffffffffn) + 'u');
  const shader = `
alias Fr = array<u32, 8>;
const prime = Fr(${prime.join(',')});
struct Params { n:u32, stride:u32, inverse:u32, bits:u32, step:u32, halfSize:u32 }
@group(0) @binding(0) var<storage, read_write> data:array<Fr>;
@group(0) @binding(1) var<storage, read_write> roots:array<Fr>;
@group(0) @binding(2) var<storage, read> table:array<Fr>;
@group(0) @binding(3) var<uniform> cfg:Params;

fn canonical(a:Fr) -> Fr {
  var diff:Fr; var borrow = 0u;
  ${limbs(j => `{
    let x = a[${j}] - prime[${j}];
    diff[${j}] = x - borrow;
    borrow = select(0u, 1u, a[${j}] < prime[${j}] || x < borrow);
  }`)}
  ${limbs(j => `diff[${j}] = select(diff[${j}], a[${j}], borrow == 1u);`)}
  return diff;
}
fn add(a:Fr, b:Fr) -> Fr {
  var c:Fr; var carry = 0u;
  ${limbs(j => `{
    let x = a[${j}] + b[${j}];
    c[${j}] = x + carry;
    carry = select(0u, 1u, x < a[${j}] || c[${j}] < x);
  }`)}
  return canonical(c);
}
fn sub(a:Fr, b:Fr) -> Fr {
  var c:Fr; var borrow = 0u;
  ${limbs(j => `{
    let x = a[${j}] - b[${j}];
    c[${j}] = x - borrow;
    borrow = select(0u, 1u, a[${j}] < b[${j}] || x < borrow);
  }`)}
  var carry = 0u;
  ${limbs(j => `{
    let x = c[${j}] + (prime[${j}] & (0u - borrow));
    let y = x + carry;
    carry = select(0u, 1u, x < c[${j}] || y < x);
    c[${j}] = y;
  }`)}
  return c;
}
// High word of an unsigned 32x32 product using exact 16-bit partials.
fn high(a:u32, b:u32) -> u32 {
  let al = a & 65535u; let ah = a >> 16u;
  let bl = b & 65535u; let bh = b >> 16u;
  let mid = ah * bl + ((al * bl) >> 16u);
  return ah * bh + (mid >> 16u) + (((mid & 65535u) + al * bh) >> 16u);
}
fn mac(a:u32, b:u32, c:u32, carry:u32) -> vec2<u32> {
  let product = a * b;
  let x = product + c;
  let y = x + carry;
  return vec2<u32>(y, high(a,b) + select(0u,1u,x < product) + select(0u,1u,y < x));
}
// Coarsely integrated operand scanning. p[0] = 1, so n' = -1.
// The running reduced value is below 2p, which fits in eight words.
fn mul(a:Fr, b:Fr) -> Fr {
  var t:Fr;
  for (var i = 0u; i < 8u; i++) {
    var carry = 0u;
    let bi = b[i];
    ${limbs(j => `{
      let s = mac(a[${j}],bi,t[${j}],carry);
      t[${j}] = s.x; carry = s.y;
    }`)}
    let top = carry;
    let m = 0u - t[0];
    carry = select(0u,1u,m != 0u);
    ${limbs(j => j === 0 ? '' : `{
      let s = mac(prime[${j}],m,t[${j}],carry);
      t[${j - 1}] = s.x; carry = s.y;
    }`)}
    t[7] = top + carry;
  }
  return canonical(t);
}
fn power(offset:u32, i:u32) -> Fr {
  return mul(table[offset + (i & 1023u)],table[offset + 1024u + (i >> 10u)]);
}
fn wire(a:Fr) -> Fr {
  var b:Fr;
  ${limbs(j => `{
    let x = a[${7 - j}];
    b[${j}] = (x >> 24u) | ((x >> 8u) & 0xff00u) | ((x << 8u) & 0xff0000u) | (x << 24u);
  }`)}
  return b;
}
@compute @workgroup_size(128)
fn main(@builtin(global_invocation_id) id:vec3<u32>) {
  let i = id.x;
  if (i >= cfg.n || (cfg.step == 1u && i >= cfg.n / 2u)) { return; }
  let inverse = cfg.inverse == 1u;
  if (cfg.step == 0u) {
    if (i < cfg.n / 2u) { roots[i] = power(0u, i); }
    var x = wire(data[i]);
    if (!inverse) { x = mul(x, power(cfg.stride, reverseBits(i) >> (32u - cfg.bits))); }
    data[i] = x;
    return;
  }
  if (cfg.step == 2u) {
    var x = data[i];
    if (inverse) { x = mul(x, power(cfg.stride, reverseBits(i) >> (32u - cfg.bits))); }
    data[i] = wire(x);
    return;
  }
  // Each dispatch is one complete radix-2 stage. DIF inverse produces
  // bit-reversed coefficients. DIT forward consumes that same order.
  let h = cfg.halfSize;
  let j = i & (h - 1u);
  let k = 2u * (i - j) + j;
  let w = roots[j * (cfg.n / (2u * h))];
  let a = data[k];
  let b = data[k + h];
  if (inverse) {
    data[k] = add(a,b);
    data[k+h] = mul(sub(a,b),w);
  } else {
    let t = mul(b,w);
    data[k] = add(a,t);
    data[k+h] = sub(a,t);
  }
}`;

  // One device per proof. The guard serializes calls so at most one vector
  // plus its readback and public twiddles are resident on the GPU at a time.
  async function open() {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter ||
        adapter.limits.maxStorageBufferBindingSize < N * 32 || adapter.limits.maxBufferSize < N * 32) {
      throw new Error();
    }
    const device = await adapter.requestDevice();
    let lost = false;
    device.lost.then(() => { lost = true; });
    let pipeline;
    async function run(bytes, inverse, coset) {
      if (lost) throw new Error();
      const n = bytes.byteLength / 32;
      const bits = Math.log2(n);
      const size = bytes.byteLength;
      const buffers = [];
      function buffer(size, usage) {
        const b = device.createBuffer({ size, usage });
        buffers.push(b);
        return b;
      }
      const { words, stride } = powers(n, inverse, coset);
      const U = GPUBufferUsage;
      device.pushErrorScope('validation');
      device.pushErrorScope('out-of-memory');
      device.pushErrorScope('internal');
      let checked = false;
      async function check() {
        checked = true;
        if ((await Promise.all([device.popErrorScope(), device.popErrorScope(), device.popErrorScope()])).some(Boolean)) {
          throw new Error();
        }
      }
      try {
        const data = buffer(size, U.STORAGE | U.COPY_DST | U.COPY_SRC);
        const read = buffer(size, U.MAP_READ | U.COPY_DST);
        const roots = buffer(size / 2, U.STORAGE);
        const table = buffer(words.byteLength, U.STORAGE | U.COPY_DST);
        const params = new Uint32Array((bits + 2) * 64);
        for (let i = 0; i < bits + 2; i++) {
          const step = i === 0 ? 0 : i > bits ? 2 : 1;
          const half = step === 1 ? 1 << (inverse ? bits - i : i - 1) : 0;
          params.set([n, stride, Number(inverse), bits, step, half], i * 64);
        }
        const settings = buffer(params.byteLength, U.UNIFORM | U.COPY_DST);
        device.queue.writeBuffer(settings, 0, params);
        device.queue.writeBuffer(table, 0, words);
        device.queue.writeBuffer(data, 0, bytes);
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        const layout = pipeline.getBindGroupLayout(0);
        for (let i = 0; i < bits + 2; i++) {
          const group = device.createBindGroup({ layout, entries: [
            { binding: 0, resource: { buffer: data } },
            { binding: 1, resource: { buffer: roots } },
            { binding: 2, resource: { buffer: table } },
            { binding: 3, resource: { buffer: settings, offset: i * 256, size: 24 } },
          ] });
          pass.setBindGroup(0, group);
          pass.dispatchWorkgroups(Math.ceil((i === 0 || i > bits ? n : n / 2) / 128));
        }
        pass.end();
        encoder.copyBufferToBuffer(data, 0, read, 0, size);
        encoder.clearBuffer(data);
        device.queue.submit([encoder.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        await check();
        if (lost) throw new Error();
        // Commit only once all work and validation have completed. Until then
        // the CPU can always use the untouched input, even on device loss.
        bytes.set(new Uint8Array(read.getMappedRange()));
        read.unmap();
      } finally {
        for (const b of buffers) b.destroy();
        if (!checked) await check();
      }
    }

    // Exercise all three gnark transform shapes on public data before the
    // first witness. 1 - x in bit-reversed order evaluates to 1 - 7*w^i.
    async function selfTest() {
      const n = 4096;
      const bytes = new Uint8Array(n * 32);
      const view = new DataView(bytes.buffer);
      function field(i, x, write = false) {
        for (let j = 0; j < 4; j++) {
          const offset = i * 32 + 24 - 8 * j;
          const limb = BigInt.asUintN(64, x >> BigInt(64 * j));
          if (write) view.setBigUint64(offset, limb);
          else if (view.getBigUint64(offset) !== limb) throw new Error();
        }
      }
      field(0, 1n, true);
      field(n / 2, P - 1n, true);
      await run(bytes, false, true);
      const root = pow(ROOT32, (1n << 32n) / BigInt(n));
      let x = SHIFT;
      for (let i = 0; i < n; i++) {
        field(i, (1n - x + P) % P);
        x = x * root % P;
      }
      const evaluations = bytes.slice();
      await run(bytes, true, true);
      await run(evaluations, true, false);
      for (const [v, multiplier] of [[bytes, 1n], [evaluations, SHIFT]]) {
        bytes.set(v);
        for (let i = 0; i < n; i++) field(i, i === 0 ? 1n : i === n / 2 ? P - multiplier : 0n);
      }
    }
    try {
      const module = device.createShaderModule({ code: shader });
      pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } });
      await selfTest();
      const msm = self.createOwnershipMSM ? await self.createOwnershipMSM(device) : undefined;
      return {
        msm,
        transform({ vec, cardinality, inverse, coset }) {
          if (!(vec instanceof SharedArrayBuffer) || cardinality !== N || vec.byteLength !== N * 32 ||
              typeof inverse !== 'boolean' || typeof coset !== 'boolean' || !(inverse || coset)) throw new Error();
          return run(new Uint8Array(vec), inverse, coset);
        },
        close() { lost = true; device.destroy(); },
      };
    } catch (err) {
      device.destroy();
      throw err;
    }
  }
  self.openOwnershipGPU = open;
})();
