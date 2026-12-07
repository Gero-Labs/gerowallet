// Combine the small set of BLS12-381 window sums inside the proof worker.
// The GPU writes Jacobian coordinates in Montgomery form (R = 2^384), with
// the least significant window first. The signed proof-tool runtime consumes
// one uncompressed affine result and checks its encoding and subgroup.
(() => {
  'use strict';
  const P = 0x1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaabn;
  const mod = n => n < 0n ? (n % P + P) % P : n % P;
  function invert(a) {
    if (a === 0n) throw new Error('Cannot invert zero.');
    let out = 1n;
    for (let k = P - 2n; k; k >>= 1n) {
      if (k & 1n) out = out * a % P;
      a = a * a % P;
    }
    return out;
  }
  const fromMontgomery = invert((1n << 384n) % P);

  const fp = {
    b: 4n,
    add: (a, b) => (a + b) % P,
    sub: (a, b) => mod(a - b),
    mul: (a, b) => a * b % P,
    zero: a => a === 0n,
    inv: invert,
  };
  // Fp2 elements are c0 + c1 * u, where u^2 = -1.
  const fp2 = {
    b: [4n, 4n],
    add: ([a, b], [c, d]) => [(a + c) % P, (b + d) % P],
    sub: ([a, b], [c, d]) => [mod(a - c), mod(b - d)],
    mul: ([a, b], [c, d]) => [mod(a * c - b * d), (a * d + b * c) % P],
    zero: ([a, b]) => a === 0n && b === 0n,
    inv: ([a, b]) => {
      const factor = invert((a * a + b * b) % P);
      return [a * factor % P, mod(-b * factor)];
    },
  };

  function read(words, offset) {
    let value = 0n;
    for (let i = offset + 11; i >= offset; i--) value = (value << 32n) + BigInt(words[i]);
    if (value >= P) throw new Error('Invalid MSM coordinate.');
    return value * fromMontgomery % P;
  }

  function write(output, offset, value) {
    for (let i = offset + 47; i >= offset; i--) {
      output[i] = Number(value & 255n);
      value >>= 8n;
    }
  }

  self.finishOwnershipMSM = (words, g2, width) => {
    if (!(words instanceof Uint32Array)) throw new Error('Invalid MSM data.');
    try {
      const stride = g2 ? 24 : 12;
      const count = words.length / (3 * stride);
      if (typeof g2 !== 'boolean' || !Number.isSafeInteger(width) || width < 1 ||
          width > 32 || !Number.isSafeInteger(count) || count < 1 ||
          count > Math.ceil(256 / width) + 1) throw new Error('Invalid MSM windows.');
      const { b, add, sub, mul, zero, inv } = g2 ? fp2 : fp;
      const square = x => mul(x, x);
      const twice = x => add(x, x);
      const field = offset => g2 ? [read(words, offset), read(words, offset + 12)] : read(words, offset);

      // Jacobian coordinates (X : Y : Z) represent (X/Z², Y/Z³).
      // null represents infinity, including cancellation between windows.
      function double(point) {
        if (!point || zero(point.y)) return null;
        const { x, y, z } = point;
        const yy = square(y);
        const xx = square(x);
        const s = twice(twice(mul(x, yy)));
        const m = add(twice(xx), xx);
        const x3 = sub(square(m), twice(s));
        const y3 = sub(mul(m, sub(s, x3)), twice(twice(twice(square(yy)))));
        return { x: x3, y: y3, z: twice(mul(y, z)) };
      }
      function plus(left, right) {
        if (!left) return right;
        const a = square(left.z);
        const c = square(right.z);
        const u = mul(left.x, c);
        const s = mul(left.y, mul(c, right.z));
        const h = sub(mul(right.x, a), u);
        const r = sub(mul(right.y, mul(a, left.z)), s);
        if (zero(h)) return zero(r) ? double(left) : null;
        const hh = square(h);
        const hhh = mul(h, hh);
        const v = mul(u, hh);
        const x = sub(sub(square(r), hhh), twice(v));
        const y = sub(mul(r, sub(v, x)), mul(s, hhh));
        return { x, y, z: mul(mul(left.z, right.z), h) };
      }

      let sum = null;
      for (let i = count - 1; i >= 0; i--) {
        for (let bit = 0; bit < width; bit++) sum = double(sum);
        const offset = i * 3 * stride;
        const z = field(offset + 2 * stride);
        if (zero(z)) continue;
        const x = field(offset);
        const y = field(offset + stride);
        const z3 = mul(square(z), z);
        const rhs = add(mul(square(x), x), mul(b, square(z3)));
        if (!zero(sub(square(y), rhs))) throw new Error('Invalid MSM window.');
        sum = plus(sum, { x, y, z });
      }
      const out = new Uint8Array(g2 ? 192 : 96);
      if (!sum) {
        out[0] = 0x40;
        return out;
      }
      const iz = inv(sum.z);
      const iz2 = square(iz);
      const x = mul(sum.x, iz2);
      const y = mul(sum.y, mul(iz, iz2));
      // gnark and the BLS12-381 wire format put each c1 before c0.
      if (g2) {
        write(out, 0, x[1]);
        write(out, 48, x[0]);
        write(out, 96, y[1]);
        write(out, 144, y[0]);
      } else {
        write(out, 0, x);
        write(out, 48, y);
      }
      return out;
    } finally {
      words.fill(0);
    }
  };
})();
