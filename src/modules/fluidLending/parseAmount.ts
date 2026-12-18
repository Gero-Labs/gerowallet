/**
 * A typed amount in whole units, or null when it is not a positive number with at most
 * `decimals` places. Takes "1,000.5" and "1000.5"; a comma is a thousands separator only.
 */
export function parseAmount(text: string, decimals: number): number | null {
  const s = text.trim().replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [, frac = ''] = s.split('.');
  if (frac.length > decimals) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}
