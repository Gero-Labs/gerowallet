import { MIDNIGHT_DECIMALS } from '@/chains/midnight/midnightTypes';

/**
 * A DUST capacity from Nexus (`max_capacity`, base units, 15 decimals) as text, with
 * `fractionDigits` decimals cut, not rounded.
 *
 * Always grouped the way the rest of the wallet writes numbers ('en-US': "188,172.96"),
 * never by the browser's locale: under a locale that groups thousands with "." a full cap
 * of 188,172 DUST read "188.172", and the dialog's "whole.frac" read "188.172.96".
 *
 * Empty string for a missing, unparseable, zero or negative value (callers hide the row).
 */
export function formatDustCapacity(raw: string | number | bigint | null | undefined, fractionDigits = 0): string {
  if (raw === null || raw === undefined || raw === '') return '';
  try {
    const units = BigInt(raw);
    if (units <= 0n) return '';
    const divisor = 10n ** BigInt(MIDNIGHT_DECIMALS.DUST);
    const whole = (units / divisor).toLocaleString('en-US');
    if (fractionDigits <= 0) return whole;
    const scale = 10n ** BigInt(fractionDigits);
    const frac = ((units % divisor) * scale) / divisor;
    return `${whole}.${frac.toString().padStart(fractionDigits, '0')}`;
  } catch {
    return '';
  }
}
