/**
 * A stake pool's margin as a percentage figure, without the sign: '1.5' for 0.015. The backend
 * serves the ledger's own value, a fraction from 0 to 1 (`/api/pools`), so it must never be
 * shown beside a % as it is. A pool without a readable margin gives a dash.
 */
export function poolMarginPercent(margin: number | string | null | undefined): string {
  if (margin === null || margin === undefined || margin === '') return '—';
  const percent = Number(margin) * 100;
  // Two decimals also drop the float noise of the product (0.07 * 100 is 7.000000000000001).
  return Number.isFinite(percent) ? String(Number(percent.toFixed(2))) : '—';
}

/** The margin with its sign, '1.5%', for a screen that shows it on its own; a bare dash when unreadable. */
export function poolMarginLabel(margin: number | string | null | undefined): string {
  const percent = poolMarginPercent(margin);
  return percent === '—' ? percent : `${percent}%`;
}
