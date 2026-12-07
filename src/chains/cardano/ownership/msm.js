// Pippenger MSM for proof-tool's authenticated G1 and G2 sections. CPU
// counting sort, GPU point validation, bucket sums and binary reduction.
// The master key stays in the extension. Bucket assignments are a reversible
// encoding of witness scalars. The GPU and its driver must be trusted.
(() => {
  'use strict';

  const WINDOWS = 22; // 255 bits in unsigned 12-bit digits, last digit has three bits
  const BUCKETS = WINDOWS * 4096;
  const FAN_IN = 32;
  const MAX_POINTS = (1 << 18) + 16; // last shard includes the remainder

  // Split large buckets (notably the final short window and small scalars)
  // into bounded jobs. Retain empty buckets to preserve their positional weight.
  function bucketJobs(scalars) {
    const counts = new Uint32Array(BUCKETS);
    const n = scalars.length / 32;
    const ids = new Uint32Array(n * WINDOWS);
    const indices = new Uint32Array(ids.length);
    const cursor = new Uint32Array(BUCKETS);
    const rounds = [];
    try {
      let end = 0;
      for (let i = 0; i < n; i++) {
        let x = 0;
        let bits = 0;
        for (let offset = i * 32 + 31, w = 0; w < WINDOWS; w++) {
          while (bits < 12 && offset >= i * 32) {
            x |= scalars[offset--] << bits;
            bits += 8;
          }
          const d = x & 4095;
          if (d) {
            const bucket = w * 4096 + d;
            counts[bucket]++;
            ids[end++] = bucket;
          } else ids[end++] = 0;
          x >>>= 12;
          bits -= 12;
        }
      }
      for (let j = 1; j < BUCKETS; j++) cursor[j] = cursor[j - 1] + counts[j - 1];
      for (let k = 0; k < end; k++) {
        const b = ids[k];
        if (b) indices[cursor[b]++] = Math.floor(k / WINDOWS);
      }
      for (;;) {
        let jobs = 0;
        for (let i = 0; i < BUCKETS; i++) jobs += Math.max(1, Math.ceil(counts[i] / FAN_IN));
        const spans = new Uint32Array(jobs * 2);
        let k = 0;
        let start = 0;
        for (let i = 0; i < BUCKETS; i++) {
          let left = counts[i];
          counts[i] = Math.max(1, Math.ceil(left / FAN_IN));
          do {
            const length = Math.min(left, FAN_IN);
            spans[k++] = start;
            spans[k++] = length;
            left -= length;
            start += length;
          } while (left);
        }
        rounds.push(spans);
        if (jobs === BUCKETS) break;
      }
      return { indices, rounds };
    } catch (error) {
      indices.fill(0);
      for (const spans of rounds) spans.fill(0);
      throw error;
    } finally {
      counts.fill(0);
      cursor.fill(0);
      ids.fill(0);
    }
  }

  // Project each 12-bit bucket number onto its two 6-bit halves. Then
  // project each half onto its bits. The sum for bit j contains every
  // point whose scalar has bit j set, once. Recombine by doubling on CPU.
  const shader = `
@group(0) @binding(0) var<storage,read> rawPoints:array<u32>;
@group(0) @binding(1) var<storage,read_write> invalid:atomic<u32>;
@group(0) @binding(2) var<storage,read_write> dst:array<Point>;
@group(0) @binding(3) var<storage,read> src:array<Point>;
@group(0) @binding(4) var<storage,read> terms:array<u32>;
@group(0) @binding(5) var<storage,read> spans:array<vec2<u32>>;

@compute @workgroup_size(64)
fn decode(@builtin(global_invocation_id) gid:vec3u) {
  if (gid.x < arrayLength(&dst)) { dst[gid.x] = pointDecode(gid.x); }
}

@compute @workgroup_size(64)
fn buckets(@builtin(global_invocation_id) gid:vec3u) {
  let i = gid.x;
  if (i >= arrayLength(&dst)) { return; }
  let span = spans[i];
  var p = Point();
  for (var k = 0u; k < span.y; k++) {
    p = pointMixed(p, src[terms[span.x + k]]);
  }
  dst[i] = p;
}

@compute @workgroup_size(64)
fn reduce(@builtin(global_invocation_id) gid:vec3u) {
  let i = gid.x;
  let n = arrayLength(&dst);
  if (i >= n) { return; }
  var p = Point();
  var length = 32u;
  if (n == 2816u) { length = 64u; }
  if (n > 2816u) { length = spans[i].y; }
  for (var k = 0u; k < length; k++) {
    var index = 0u;
    if (n > 2816u) {
      index = spans[i].x + k;
    } else if (n == 2816u) {
      let part = i & 63u;
      let base = (i >> 7u) * 4096u;
      index = base + select(part + 64u*k, part*64u + k, (i & 64u) != 0u);
    } else {
      // Insert a 1 at bit j into the five bits of k.
      let mask = 1u << (i % 6u);
      index = (i / 6u)*64u + (k & (mask - 1u)) + mask + ((k & ~(mask - 1u)) << 1u);
    }
    p = pointAdd(p, src[index]);
  }
  dst[i] = p;
}
`;

  async function compile(device, g2) {
    const module = device.createShaderModule({ code: self.ownershipCurveWGSL(g2) + shader });
    const [decode, buckets, reduce] = await Promise.all(['decode', 'buckets', 'reduce'].map(entryPoint =>
      device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } })));
    return { decode, buckets, reduce };
  }

  async function run(device, pipelines, { points, scalars, g2 }) {
    const stride = g2 ? 288 : 144;
    const n = scalars.length / 32;
    if (!(points instanceof Uint8Array) || !(scalars instanceof Uint8Array) || typeof g2 !== 'boolean' ||
        !Number.isInteger(n) || n < 1 || n > MAX_POINTS || points.length !== n * (g2 ? 192 : 96)) throw new Error();
    const U = GPUBufferUsage;
    const allocations = [];
    const secret = [];
    let jobs;
    function alloc(size, usage, sensitive = false) {
      if (size > device.limits.maxStorageBufferBindingSize) throw new Error();
      const buffer = device.createBuffer({ size, usage: usage | (sensitive ? U.COPY_DST : 0) });
      allocations.push(buffer);
      if (sensitive) secret.push(buffer);
      return buffer;
    }
    function upload(data, sensitive) {
      const buffer = alloc(data.byteLength, U.STORAGE | U.COPY_DST, sensitive);
      device.queue.writeBuffer(buffer, 0, data);
      return buffer;
    }
    device.pushErrorScope('validation');
    device.pushErrorScope('out-of-memory');
    device.pushErrorScope('internal');
    let popped = false;
    async function check() {
      popped = true;
      const errors = await Promise.all([device.popErrorScope(), device.popErrorScope(), device.popErrorScope()]);
      if (errors.some(Boolean)) throw new Error('MSM device error.');
    }
    try {
      jobs = bucketJobs(scalars);
      const { indices, rounds } = jobs;
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      function dispatch(pipe, count, buffers) {
        const entries = Object.entries(buffers).map(([binding, buffer]) => ({
          binding: Number(binding), resource: { buffer },
        }));
        pass.setPipeline(pipe);
        pass.setBindGroup(0, device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries }));
        pass.dispatchWorkgroups(Math.ceil(count / 64));
      }
      const status = alloc(4, U.STORAGE | U.COPY_SRC);
      let src = alloc(n * stride, U.STORAGE);
      dispatch(pipelines.decode, n, { 0: upload(points, false), 1: status, 2: src });
      const terms = upload(indices, true);
      let spans;
      for (let i = 0; i < rounds.length; i++) {
        const size = rounds[i].length / 2;
        spans = upload(rounds[i], true);
        const dst = alloc(size * stride, U.STORAGE, true);
        dispatch(i ? pipelines.reduce : pipelines.buckets, size,
          { 2: dst, 3: src, 5: spans, ...(!i && { 4: terms }) });
        src = dst;
      }
      const halves = alloc(WINDOWS * 128 * stride, U.STORAGE, true);
      dispatch(pipelines.reduce, WINDOWS * 128, { 2: halves, 3: src, 5: spans });
      const sums = alloc(255 * stride, U.STORAGE | U.COPY_SRC, true);
      dispatch(pipelines.reduce, 255, { 2: sums, 3: halves, 5: spans });
      pass.end();
      const read = alloc(sums.size + 4, U.MAP_READ | U.COPY_DST);
      encoder.copyBufferToBuffer(status, 0, read, 0, 4);
      encoder.copyBufferToBuffer(sums, 0, read, 4, sums.size);
      for (const b of secret) encoder.clearBuffer(b);
      device.queue.submit([encoder.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      try {
        const view = new Uint32Array(read.getMappedRange());
        try {
          await check();
          if (view[0] !== 0) throw new Error('Invalid MSM point.');
          return self.finishOwnershipMSM(view.subarray(1), g2, 1);
        } finally { view.fill(0); }
      } finally {
        read.unmap();
        // Writes to a mapped-read range are not copied back to the device.
        const wipe = device.createCommandEncoder();
        wipe.clearBuffer(read);
        device.queue.submit([wipe.finish()]);
      }
    } finally {
      jobs?.indices.fill(0);
      for (const spans of jobs?.rounds ?? []) spans.fill(0);
      for (const b of allocations) b.destroy();
      if (!popped) await check();
    }
  }

  self.createOwnershipMSM = async device => {
    // Compile while the CPU authenticates assets and solves the circuit. G1
    // can begin before G2 is ready. Handle a rejected compile immediately,
    // including if this proof is cancelled before using the corresponding group.
    const pipelines = [false, true].map(g2 => compile(device, g2).catch(() => null));
    const tested = [false, false];
    // Standard BLS12-381 generators. Exercise high bits, mixed doubling,
    // addition and cancellation with public scalars before using a witness.
    const generators = [
      '17f1d3a73197d7942695638c4fa9ac0fc3688c4f9774b905a14e3a3f171bac586c55e83ff97a1aeffb3af00adb22c6bb08b3f481e3aaa0f1a09e30ed741d8ae4fcf5e095d5d00af600db18cb2c04b3edd03cc744a2888ae40caa232946c5e7e1',
      '13e02b6052719f607dacd3a088274f65596bd0d09920b61ab5da61bbdc7f5049334cf11213945d57e5ac7d055d042b7e024aa2b2f08f0a91260805272dc51051c6e47ad4fa403b02b4510b647ae3d1770bac0326a805bbefd48056c8c121bdb80606c4a02ea734cc32acd2b02bc28b99cb3e287e85a763af267492ab572e99ab3f370d275cec1da1aaa9075ff05f79be0ce5d527727d6e118cc9cdc6da2e351aadfd9baa8cbdd3a76d429a695160d12c923ac9cc3baca289e193548608b82801',
    ];
    const bytes = hex => Uint8Array.from(hex.match(/../g), pair => parseInt(pair, 16));
    const minusOne = '73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000000';
    return async request => {
      const index = Number(request.g2);
      const pipeline = await pipelines[index];
      if (!pipeline) throw new Error('MSM shader unavailable.');
      if (!tested[index]) {
        const point = generators[index];
        const partial = await run(device, pipeline, { points: bytes(point.repeat(3)), g2: request.g2,
          scalars: bytes(minusOne + '03'.padStart(64, '0') + minusOne) });
        if (!bytes(point).every((v, i) => v === partial[i])) throw new Error('MSM self-test failed.');
        tested[index] = true;
      }
      return run(device, pipeline, request);
    };
  };
})();
