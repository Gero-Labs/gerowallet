// BLS12-381 arithmetic for the browser's authenticated proving-key shards.
// The wire format matches proof-tool's internal/msmengine/serialize.go.
// The GPU sees public points and witness-dependent bucket assignments only.
(() => {
  'use strict';
  const P = 0x1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaabn;
  const R = (1n << 384n) % P;
  const repeat = (count, fn) => Array.from({ length: count }, (_, i) => fn(i)).join('\n');
  const word = n => '0x' + n.toString(16) + 'u';
  const fp = n => 'Fp(' + Array.from({ length: 12 }, (_, i) => word((n >> BigInt(32 * i)) & 0xffffffffn)).join(',') + ')';

  // Generate fixed-index accesses to keep the running limbs in registers.
  const digit = i => {
    const j = Math.floor(12 * i / 32);
    const k = 12 * i % 32;
    const upper = k > 20 ? ' | (a[' + (j + 1) + '] << ' + (32 - k) + 'u)' : '';
    return `let a${i} = ((a[${j}] >> ${k}u)${upper}) & 4095u;`;
  };
  const field = `
alias Fp = array<u32,12>;
const fpP = ${fp(P)};
const fpOne = ${fp(R)};
const fpRR = ${fp(R * R % P)};
const fpFour = ${fp(4n * R % P)};

fn fpZero(a:Fp) -> bool {
  return (${Array.from({ length: 12 }, (_, i) => 'a[' + i + ']').join(' | ')}) == 0u;
}
fn fpLess(a:Fp, b:Fp) -> bool {
  var lt = false;
  ${repeat(12, i => `lt = select(a[${i}] < b[${i}], lt, a[${i}] == b[${i}]);`)}
  return lt;
}
fn fpPlus(a:Fp, b:Fp) -> Fp {
  var d:Fp; var c = 0u;
  ${repeat(12, i => `{
    let s = a[${i}] + b[${i}];
    d[${i}] = s + c;
    c = select(0u, 1u, (s < a[${i}]) | (d[${i}] < s));
  }`)}
  return d;
}
fn fpMinus(a:Fp, b:Fp) -> Fp {
  var d:Fp; var c = 0u;
  ${repeat(12, i => `{
    let s = a[${i}] - b[${i}];
    d[${i}] = s - c;
    c = select(0u, 1u, (a[${i}] < b[${i}]) | (s < c));
  }`)}
  return d;
}
fn fpCanonical(a:Fp) -> Fp {
  if (fpLess(a, fpP)) { return a; }
  return fpMinus(a, fpP);
}
fn fpAdd(a:Fp, b:Fp) -> Fp { return fpCanonical(fpPlus(a, b)); }
fn fpSub(a:Fp, b:Fp) -> Fp {
  let d = fpMinus(a, b);
  if (fpLess(a, b)) { return fpPlus(d, fpP); }
  return d;
}

// Montgomery multiplication with delayed carries. Each outer step adds
// a*v and p*q, cancels the low 12 bits and divides by 4096. The upper
// accumulators need no carries until packing. Each receives at most 32
// pairs of 12-bit products plus a carry below 2^18, safely below 2^31.
// 4093 = -p^(-1) mod 4096. The result is < 2p since a,b < p < 2^384.
fn fpMul(a:Fp, b:Fp) -> Fp {
  ${repeat(32, digit)}
  ${repeat(32, i => `var t${i} = 0u;`)}
  for (var i = 0u; i < 32u; i++) {
    let offset = 12u * i;
    let j = offset >> 5u;
    let k = offset & 31u;
    let high = select(0u, b[min(j+1u,11u)] << ((32u-k)&31u), k > 20u);
    let v = ((b[j] >> k) | high) & 4095u;
    let low = t0 + a0 * v;
    let q = (low * 4093u) & 4095u;
    let carry = (low + q * 2731u) >> 12u;
    ${repeat(31, i => `t${i} = t${i + 1} + a${i + 1} * v + q * ${word(P >> BigInt(12 * (i + 1)) & 4095n)};`)}
    t0 += carry;
  }
  var d:Fp;
  ${repeat(32, i => {
    const j = Math.floor(12 * i / 32);
    const k = 12 * i % 32;
    return (i === 31 ? '' : `t${i + 1} += t${i} >> 12u;\n`)
      + `d[${j}] |= (t${i} & 4095u) << ${k}u;`
      + (k > 20 ? `\nd[${j + 1}] = (t${i} & 4095u) >> ${32 - k}u;` : '');
  })}
  return fpCanonical(d);
}
fn fpDecode(offset:u32) -> Fp {
  var v:Fp;
  for (var j = 0u; j < 12u; j++) {
    let w = rawPoints[offset + 11u - j];
    v[j] = (w << 24u) | ((w << 8u) & 0xff0000u) | ((w >> 8u) & 0xff00u) | (w >> 24u);
  }
  if (!fpLess(v, fpP)) { atomicStore(&invalid, 1u); return Fp(); }
  return fpMul(v, fpRR);
}`;

  const g1 = `
alias F = Fp;
const fOne = fpOne;
const curveB = fpFour;
fn fZero(a:F) -> bool { return fpZero(a); }
fn fAdd(a:F, b:F) -> F { return fpAdd(a,b); }
fn fSub(a:F, b:F) -> F { return fpSub(a,b); }
fn fMul(a:F, b:F) -> F { return fpMul(a,b); }
fn fSq(a:F) -> F { return fpMul(a,a); }
fn fDecode(offset:u32) -> F { return fpDecode(offset); }`;

  const g2 = `
// Fp2 = Fp[u]/(u^2 + 1). gnark writes the imaginary component first.
struct F { c0:Fp, c1:Fp }
const fOne = F(fpOne, Fp());
const curveB = F(fpFour, fpFour);
fn fZero(a:F) -> bool { return fpZero(a.c0) & fpZero(a.c1); }
fn fAdd(a:F, b:F) -> F { return F(fpAdd(a.c0, b.c0), fpAdd(a.c1, b.c1)); }
fn fSub(a:F, b:F) -> F { return F(fpSub(a.c0, b.c0), fpSub(a.c1, b.c1)); }
// Keep each Karatsuba product in a short loop. Inlining separate copies of
// the entire Montgomery kernel at each site doubles cold shader compile time.
fn fMul(a:F, b:F) -> F {
  var ac:Fp; var bd:Fp; var both:Fp;
  for (var i = 0u; i < 3u; i++) {
    var x = a.c0; var y = b.c0;
    if (i == 1u) { x = a.c1; y = b.c1; }
    if (i == 2u) { x = fpAdd(a.c0,a.c1); y = fpAdd(b.c0,b.c1); }
    let term = fpMul(x,y);
    if (i == 0u) { ac = term; }
    if (i == 1u) { bd = term; }
    if (i == 2u) { both = term; }
  }
  return F(fpSub(ac,bd), fpSub(fpSub(both,ac),bd));
}
fn fSq(a:F) -> F {
  var real:Fp; var ab:Fp;
  for (var i = 0u; i < 2u; i++) {
    var x = a.c0; var y = a.c1;
    if (i == 1u) { x = fpAdd(a.c0,a.c1); y = fpSub(a.c0,a.c1); }
    let term = fpMul(x,y);
    if (i == 0u) { ab = term; }
    if (i == 1u) { real = term; }
  }
  return F(real, fpAdd(ab,ab));
}
fn fDecode(offset:u32) -> F { return F(fpDecode(offset+12u), fpDecode(offset)); }`;

  // Jacobian coordinates with a=0. Compare the Explicit-Formulas Database,
  // https://www.hyperelliptic.org/EFD/g1p/auto-shortw-jacobian-0.html
  const point = `
struct Point { x:F, y:F, z:F }
fn pointNeg(a:Point) -> Point { return Point(a.x, fSub(F(),a.y), a.z); }
fn pointDouble(a:Point) -> Point {
  if (fZero(a.z) || fZero(a.y)) { return Point(); }
  let xx = fSq(a.x);
  let yy = fSq(a.y);
  let yyyy = fSq(yy);
  let m = fAdd(fAdd(xx,xx),xx);
  let d = fSub(fSub(fSq(fAdd(a.x,yy)),xx),yyyy);
  let s = fAdd(d,d);
  let x = fSub(fSq(m), fAdd(s,s));
  let two = fAdd(yyyy,yyyy);
  let four = fAdd(two,two);
  let y = fSub(fMul(m, fSub(s,x)),fAdd(four,four));
  return Point(x,y,fMul(fAdd(a.y,a.y),a.z));
}

// In the common Jacobian scale z, the line through (u1,s1) and (u2,s2)
// has slope r/h. For equal points substitute the tangent slope 3u1²/2s1.
// This avoids emitting another entire doubling kernel on the addition path.
fn pointLine(u1:F, s1:F, u2:F, s2:F, z:F) -> Point {
  var h = fSub(u2,u1);
  var r = fSub(s2,s1);
  if (fZero(h)) {
    if (!fZero(r) || fZero(s1)) { return Point(); }
    h = fAdd(s1,s1);
    let xx = fSq(u1);
    r = fAdd(fAdd(xx,xx),xx);
  }
  let hh = fSq(h);
  let hhh = fMul(hh,h);
  let v = fMul(u1, hh);
  var x = fSub(fSq(r),fAdd(v,v));
  if (!fZero(fSub(u2,u1))) { x = fSub(x,hhh); }
  let y = fSub(fMul(r,fSub(v,x)),fMul(s1,hhh));
  return Point(x,y,fMul(z,h));
}
fn pointMixed(a:Point,b:Point) -> Point {
  if (fZero(a.z)) { return b; }
  if (fZero(b.z)) { return a; }
  let zz = fSq(a.z);
  return pointLine(a.x, a.y, fMul(b.x,zz), fMul(b.y,fMul(zz,a.z)), a.z);
}
fn pointAdd(a:Point,b:Point) -> Point {
  if (fZero(a.z)) { return b; }
  if (fZero(b.z)) { return a; }
  let aa = fSq(a.z);
  let bb = fSq(b.z);
  return pointLine(fMul(a.x,bb),fMul(a.y,fMul(bb,b.z)),
                   fMul(b.x,aa),fMul(b.y,fMul(aa,a.z)),fMul(a.z,b.z));
}`;

  self.ownershipCurveWGSL = useG2 => {
    const width = useG2 ? 24 : 12;
    return field + (useG2 ? g2 : g1) + point + `
// Only uncompressed authenticated points are accepted. The sole valid
// infinity encoding is 0x40 followed by all zeroes.
fn pointDecode(id:u32) -> Point {
  let base = id * ${2 * width}u;
  let first = rawPoints[base];
  if ((first & 0xe0u) != 0u) {
    var bad = first ^ 0x40u;
    for (var i = 1u; i < ${2 * width}u; i++) { bad |= rawPoints[base + i]; }
    if (bad != 0u) { atomicStore(&invalid, 1u); }
    return Point();
  }
  let x = fDecode(base);
  let y = fDecode(base + ${width}u);
  if (!fZero(fSub(fSq(y), fAdd(fMul(fSq(x),x),curveB)))) {
    atomicStore(&invalid, 1u);
    return Point();
  }
  return Point(x,y,fOne);
}
`;
  };
})();
