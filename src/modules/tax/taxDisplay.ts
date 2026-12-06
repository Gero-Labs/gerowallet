/**
 * How the Tax view writes numbers and dates: values in the read's currency, quantities exactly from
 * their raw amounts, and the window in its own time zone. A signed figure carries its direction in
 * the glyph (+ or −), as the rest of the wallet's deltas do. Pure but for the browser's locale.
 */
import { Cardano } from '@cardano-sdk/core';
import { Ed25519KeyHashHex } from '@cardano-sdk/crypto';
import { roundHalfEven, scaleQuantity } from './taxDecimal';
import type { TaxAmount } from './taxSummary';
import type { TaxWindow } from './taxPage';

const MINUS = '−';

function currencyFormat(currency: string): Intl.NumberFormat {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency });
  } catch {
    return new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
}

/**
 * A value in the read's currency; a negative one has −, and `signed` puts + on a positive one.
 * Rounded half to even, exactly, to the currency's decimals, as the CSV's two-decimal cell is, so
 * the screen and the file agree (0.125 is 0.12 in both); the browser only groups the result.
 */
export function formatFiat(value: string, currency: string, signed = false): string {
  const format = currencyFormat(currency);
  const n = Number(roundHalfEven(value, format.resolvedOptions().maximumFractionDigits ?? 2));
  const text = format.format(Math.abs(n));
  if (n === 0) return text;
  if (n < 0) return `${MINUS}${text}`;
  return signed ? `+${text}` : text;
}

/** An exact ADA decimal string as lovelace, for `formatQuantity`: rounded half to even past 6 places. */
export function adaLovelace(value: string): bigint {
  return BigInt(roundHalfEven(value, 6).replace('.', ''));
}

function decimalSeparator(): string {
  return new Intl.NumberFormat(undefined).formatToParts(1.5).find(p => p.type === 'decimal')?.value ?? '.';
}

/**
 * A quantity from its raw amount, exact: grouped whole part, the decimals it has (ADA at least two).
 */
export function formatQuantity(raw: bigint, decimals: number | null, minFraction = 0): string {
  const text = scaleQuantity(raw < 0n ? -raw : raw, decimals);
  const [whole, frac = ''] = text.split('.');
  const grouped = new Intl.NumberFormat(undefined).format(BigInt(whole));
  const fraction = frac.padEnd(minFraction, '0');
  return `${raw < 0n ? MINUS : ''}${grouped}${fraction ? `${decimalSeparator()}${fraction}` : ''}`;
}

/** "+25,000.00 ADA", "−500 USDM": an amount's net, signed. */
export function formatAmount(amount: TaxAmount, name: string): string {
  const net = amount.inRaw - amount.outRaw;
  const ada = amount.unit === 'lovelace';
  const q = formatQuantity(net < 0n ? -net : net, ada ? 6 : amount.decimals, ada ? 2 : 0);
  const sign = net > 0n ? '+' : net < 0n ? MINUS : '';
  return `${sign}${q} ${name}`;
}

/** An amount that moved both ways in one group, each way on its own ("+300.00 ADA · −4,300.00 ADA"). */
export function formatAmountBothWays(amount: TaxAmount, name: string): string[] {
  const ada = amount.unit === 'lovelace';
  const parts: string[] = [];
  const fmt = (q: bigint): string => formatQuantity(q, ada ? 6 : amount.decimals, ada ? 2 : 0);
  if (amount.inRaw > 0n) parts.push(`+${fmt(amount.inRaw)} ${name}`);
  if (amount.outRaw > 0n) parts.push(`${MINUS}${fmt(amount.outRaw)} ${name}`);
  return parts;
}

function dateIn(timezone: string, at: number, options: Intl.DateTimeFormatOptions): string {
  try {
    return new Intl.DateTimeFormat(undefined, { ...options, timeZone: timezone }).format(new Date(at));
  } catch {
    return new Intl.DateTimeFormat(undefined, { ...options, timeZone: 'UTC' }).format(new Date(at));
  }
}

/** The window as days in its own time zone: its first day and its last (the day before the end). */
export function windowDays(window: TaxWindow): { from: string; to: string } {
  const options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };
  return {
    from: dateIn(window.timezone, Date.parse(window.from), options),
    to: dateIn(window.timezone, Date.parse(window.toExclusive) - 1, options),
  };
}

/** The window's end as a moment, for a year still running ("3 Dec 2026, 15:45"). */
export function windowEnd(window: TaxWindow): string {
  return dateIn(window.timezone, Date.parse(window.toExclusive), { dateStyle: 'medium', timeStyle: 'short' });
}

/** An event's day and time in the window's time zone. */
export function eventDay(unix: number, timezone: string): { day: string; time: string; month: string } {
  return {
    day: dateIn(timezone, unix * 1000, { day: 'numeric', month: 'short', year: 'numeric' }),
    time: dateIn(timezone, unix * 1000, { hour: '2-digit', minute: '2-digit' }),
    month: dateIn(timezone, unix * 1000, { month: 'short', year: 'numeric' }),
  };
}

/** A tax year is at least 365 days: a shorter window ended early (still running, or Nexus's indexing behind). */
const FULL_YEAR_MS = 364.5 * 86_400_000;
export function endsEarly(window: TaxWindow): boolean {
  return Date.parse(window.toExclusive) - Date.parse(window.from) < FULL_YEAR_MS;
}

/** "9f2c…41ab": a hash shortened for a row. */
export function shortHash(text: string): string {
  return text.length > 16 ? `${text.slice(0, 8)}…${text.slice(-6)}` : text;
}

/** A reward's pool as people know it (`pool1…`); Nexus passes the chain's hex hash on as it is. */
export function poolIdText(poolId: string): string {
  if (!/^[0-9a-f]{56}$/.test(poolId)) return poolId;
  try {
    return Cardano.PoolId.fromKeyHash(Ed25519KeyHashHex(poolId));
  } catch {
    return poolId;
  }
}
