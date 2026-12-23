import { amountDecimals } from '@/shared/utils/displayCurrency';
import filters from '@/shared/utils/filters';

/**
 * Canonical number/price formatting. This is the ONE home for these functions.
 *
 * scripts/design/audit.mjs counts definitions of formatPrice / formatBalance /
 * formatUsd outside this file as `formatFnForks` and ratchets that number down,
 * so new forks fail the build. Re-point a fork here rather than copying it.
 */

/** Lovelace as ADA with the symbol and up to six decimals, grouped: 1200489603 → "₳1,200.489603". */
export function formatAda(lovelace: number | bigint): string {
  return filters.toCurrency(Number(lovelace), false, 6, '₳', '', false, 6);
}

/** Format a number in compact notation (e.g. 1.20B, 3.50M, 800.0K) — 2dp for B/M, 1dp for K */
export function formatCompact(value: number): string {
  if (value >= 1e12) return (value / 1e12).toFixed(2) + 'T';
  if (value >= 1e9) return (value / 1e9).toFixed(2) + 'B';
  if (value >= 1e6) return (value / 1e6).toFixed(2) + 'M';
  if (value >= 1e3) return (value / 1e3).toFixed(1) + 'K';
  return value.toFixed(value < 1 ? 4 : 0);
}

/**
 * A quantity for a notification line: at most one decimal, and K/M/B once it gets long
 * (12.5 → "12.5", 1234.56 → "1.2K", 2500000 → "2.5M", 0.04 → "<0.1"). Trailing ".0" is dropped.
 */
export function formatAmountShort(value: number): string {
  if (!Number.isFinite(value)) return '';
  const one = (v: number) => v.toFixed(1).replace(/\.0$/, '');
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}${one(abs / 1e9)}B`;
  if (abs >= 1e6) return `${sign}${one(abs / 1e6)}M`;
  if (abs >= 1e3) return `${sign}${one(abs / 1e3)}K`;
  if (abs > 0 && abs < 0.05) return `${sign}<0.1`;
  return `${sign}${one(abs)}`;
}

/** Format an integer count with thousands separators (e.g. transaction / maker counts) */
export function formatInt(value: number | null | undefined): string {
  if (value == null) return '—';
  return Math.round(value).toLocaleString('en-US');
}

/** Format a balance (compact for large numbers, 2 decimals; under 1,000 `smallDigits`, 0 for yen) */
export function formatBalance(value: number, smallDigits: number = 2): string {
  if (value >= 1e9) return (value / 1e9).toFixed(2) + 'B';
  if (value >= 1e6) return (value / 1e6).toFixed(2) + 'M';
  if (value >= 1e3) return (value / 1e3).toFixed(2) + 'K';
  return value.toFixed(smallDigits);
}

/**
 * A token quantity in a holdings list, already divided by the token's decimals. Under 1,000 it
 * keeps the token's own decimals (at most 6), so 2.00457 stays "2.00457" instead of rounding to
 * "2"; from 1,000 up two decimals are plenty. Trailing zeros are dropped, and anything below
 * 0.001 reads "<0.001".
 */
export function formatTokenQuantity(amount: number, decimals: number): string {
  if (!Number.isFinite(amount) || amount === 0) return '0';
  if (amount < 0.001) return '<0.001';
  const digits = amount < 1e3 ? Math.min(Math.max(Math.trunc(decimals) || 0, 0), 6) : 2;
  return amount.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

/** Unicode subscript digits for micro-price leading-zero notation */
const SUBSCRIPT_DIGITS = ['₀', '₁', '₂', '₃', '₄', '₅', '₆', '₇', '₈', '₉'];

function toSubscript(n: number): string {
  return String(n).split('').map(d => SUBSCRIPT_DIGITS[Number(d)] ?? d).join('');
}

/**
 * Format a price with adaptive decimal places (no symbol).
 * For micro-cap prices (< 0.01) uses subscript-zero notation preserving 4 significant
 * digits — e.g. 0.000006735 → "0.0₅6735".
 */
export function formatPriceRaw(price: number): string {
  if (price >= 1) return price.toFixed(2);
  if (price >= 0.01) return price.toFixed(4);
  if (price <= 0) return '0.00';

  // Count leading zeros after the decimal point.
  const exponent = Math.floor(Math.log10(price)); // negative for < 1
  const leadingZeros = -exponent - 1; // zeros between '.' and first significant digit

  // Below the subscript threshold, fall back to fixed notation.
  if (leadingZeros < 2) return price.toFixed(6);

  // 4 significant digits, carry-safe: rounding can roll into a 5th digit
  // (e.g. 0.000099999 → 10000), which actually means one fewer leading zero.
  let zeros = leadingZeros;
  let digits = Math.round(price * Math.pow(10, zeros + 4)).toString();
  if (digits.length > 4) {
    zeros -= 1;
    digits = digits.slice(0, 4);
  }
  if (zeros < 2) return price.toFixed(6);
  const significant = digits.padStart(4, '0').slice(0, 4);
  return `0.0${toSubscript(zeros)}${significant}`;
}

/** Format a price with a currency symbol prefix */
export function formatPrice(price: number, symbol: string = '$'): string {
  return symbol + formatPriceRaw(price);
}

/**
 * Format a USD amount with thousands separators and exactly 2 decimals.
 * Pass `symbol: false` for a bare number (table cells that carry their own $ header).
 */
export function formatUsd(value: number | string | null | undefined, opts: { symbol?: boolean } = {}): string {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  if (!Number.isFinite(n)) return '—';
  const body = n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return opts.symbol === false ? body : `$${body}`;
}

/**
 * An amount already in the display currency, with its symbol (useCurrencyConverter's convertFiat
 * and getCurrencySymbol): "$1,234.56", "¥1,235". With `floor`, an amount under the smallest shown
 * unit reads "<$0.01" / "<¥1" instead of zero.
 */
export function formatMoney(amount: number, symbol: string, opts: { floor?: boolean } = {}): string {
  const digits = amountDecimals(symbol);
  const unit = 10 ** -digits;
  if (opts.floor && amount < unit) return `<${symbol}${unit}`;
  return symbol + amount.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** Satoshis in one bitcoin. */
export const SATS_PER_BTC = 100_000_000;

/** A satoshi amount in BTC, always eight decimals (123456 → "0.00123456", 1234e8 → "1,234.00000000"). */
export function formatBtc(sats: number | bigint): string {
  return (Number(sats) / SATS_PER_BTC).toLocaleString('en-US', { minimumFractionDigits: 8, maximumFractionDigits: 8 });
}

/** A bitcoin amount from an API that reports BTC, not sats, on the same format (0.0012 → "0.00120000"). */
export function formatBtcFromBtc(btc: number): string {
  return formatBtc(Math.round(btc * SATS_PER_BTC));
}

/** A satoshi amount as a grouped integer (1234567 → "1,234,567"). */
export function formatSats(sats: number | bigint): string {
  return Number(sats).toLocaleString('en-US');
}

/**
 * A fraction of one as a percent number for a locale code ("en-US", "de-DE"): at most two
 * decimals, no trailing zeros, the locale's own decimal separator (0.128125 → "12.81", and
 * "12,81" in de-DE). No % sign: the caller's copy carries it.
 */
export function formatPercentOfFraction(fraction: number, localeCode: string = 'en-US'): string {
  return (fraction * 100).toLocaleString(localeCode, { maximumFractionDigits: 2 });
}

/**
 * An exact lovelace amount as ADA (en-US, like every ADA amount in the wallet): the whole part
 * grouped by thousands, up to six decimals with no trailing zeros. Worked in bigint end to end,
 * so a price near the ADA supply keeps every digit and a breakdown always adds up to the lovelace.
 * Use it where an amount is money being agreed to (a price, a fee, a deposit); formatTokenQuantity
 * rounds to two decimals above 1,000 and goes through a float.
 */
export function formatLovelaceAsAda(lovelace: bigint): string {
  const negative = lovelace < 0n;
  const absolute = negative ? -lovelace : lovelace;
  const whole = (absolute / 1_000_000n).toLocaleString('en-US');
  const fraction = (absolute % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/**
 * Lovelace as ADA with exactly two decimals, grouped: 1200489603n -> "1,200.48". For a balance or
 * a row where the figure is read at a glance and the exact one is a click away. Cut, never rounded
 * up, so it does not show more than there is; bigint end to end like formatLovelaceAsAda.
 */
export function formatLovelaceAsAda2(lovelace: bigint): string {
  const negative = lovelace < 0n;
  const absolute = negative ? -lovelace : lovelace;
  const whole = (absolute / 1_000_000n).toLocaleString('en-US');
  const cents = ((absolute % 1_000_000n) / 10_000n).toString().padStart(2, '0');
  return `${negative && absolute >= 10_000n ? '-' : ''}${whole}.${cents}`;
}

/** A balance already in whole units, with exactly two decimals, grouped: 2083.786213 -> "2,083.79". */
export function formatAmount2(value: number): string {
  return (Number.isFinite(value) ? value : 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Format a percentage change (absolute value + %) */
export function formatChange(change: number): string {
  return Math.abs(change).toFixed(1) + '%';
}

/**
 * One delta grammar: the glyph carries direction, so the color is redundant
 * reinforcement rather than the sole signal (colorblind-safe).
 * e.g. "▲ 2.4%" / "▼ 1.1%" / "0.0%"
 */
export function formatSignedChange(change: number): string {
  if (!Number.isFinite(change) || change === 0) return '0.0%';
  return `${change > 0 ? '▲' : '▼'} ${formatChange(change)}`;
}

/**
 * The 'YYYY-MM-DD' day a v-date-picker selection stands for. Vuetify 4 emits a
 * local-midnight Date; Vuetify 2 emitted this string, which date filters expect.
 */
export function toPickerDay(value: Date | string | null): string | null {
  if (!(value instanceof Date)) return value;
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

/** Return a color string for positive/negative/zero change. Canon token values. */
export function changeColor(change: number): string {
  if (change === 0) return 'var(--g-text-3)';
  return change > 0 ? 'var(--g-success)' : 'var(--g-error)';
}
