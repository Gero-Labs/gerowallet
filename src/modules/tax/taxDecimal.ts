/**
 * Exact decimal strings, as Nexus sends values ("13375.000000123"): added without floating point,
 * rounded half to even for a two-decimal cell. Pure.
 */

interface Scaled {
  readonly units: bigint;
  readonly scale: number;
}

function parse(text: string): Scaled {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) throw new Error('Not a decimal');
  const frac = m[3] ?? '';
  const units = BigInt(`${m[2]}${frac}`);
  return { units: m[1] === '-' ? -units : units, scale: frac.length };
}

function rescale(value: Scaled, scale: number): bigint {
  return value.units * 10n ** BigInt(scale - value.scale);
}

function format({ units, scale }: Scaled): string {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(scale + 1, '0');
  const int = digits.slice(0, digits.length - scale);
  const frac = scale > 0 ? digits.slice(digits.length - scale).replace(/0+$/, '') : '';
  const body = frac ? `${int}.${frac}` : int;
  return negative && body !== '0' ? `-${body}` : body;
}

/** The exact sum of decimal strings; "0" for none. */
export function sumDecimals(values: readonly string[]): string {
  if (values.length === 0) return '0';
  const parsed = values.map(parse);
  const scale = Math.max(...parsed.map(p => p.scale));
  return format({ units: parsed.reduce((acc, p) => acc + rescale(p, scale), 0n), scale });
}

/** `a - b`, exactly. */
export function subtractDecimals(a: string, b: string): string {
  const pa = parse(a);
  const pb = parse(b);
  const scale = Math.max(pa.scale, pb.scale);
  return format({ units: rescale(pa, scale) - rescale(pb, scale), scale });
}

/** True when two decimal strings are the same number ("2.000000" and "2"). */
export function sameDecimal(a: string, b: string): boolean {
  return subtractDecimals(a, b) === '0';
}

/** Rounded to `places` decimals, half to even, always with that many decimals ("12.50"). */
export function roundHalfEven(text: string, places = 2): string {
  const p = parse(text);
  let units: bigint;
  if (p.scale <= places) {
    units = rescale(p, places);
  } else {
    const divisor = 10n ** BigInt(p.scale - places);
    const negative = p.units < 0n;
    const abs = negative ? -p.units : p.units;
    let q = abs / divisor;
    const r = abs % divisor;
    const twice = r * 2n;
    if (twice > divisor || (twice === divisor && q % 2n === 1n)) q += 1n;
    units = negative ? -q : q;
  }
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(places + 1, '0');
  const body = places > 0 ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
  return negative && /[1-9]/.test(body) ? `-${body}` : body;
}

/** A raw integer quantity scaled by its decimals, exact ("1250172211", 6 → "1250.172211"). */
export function scaleQuantity(raw: bigint, decimals: number | null): string {
  if (decimals === null || decimals === 0) return raw.toString();
  return format({ units: raw, scale: decimals });
}
