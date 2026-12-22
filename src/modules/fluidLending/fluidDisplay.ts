import i18n, { getLocaleCode } from '@/plugins/i18n';
import { formatAmount2, formatPercentOfFraction } from '@/shared/utils/format';

/** Display helpers shared by the Lending tab and its dialogs. */

export function pct(fraction: number | null | undefined): string {
  if (fraction === null || fraction === undefined || !Number.isFinite(fraction)) return '—';
  return i18n.t('fluidLending.percent', { value: formatPercentOfFraction(fraction, getLocaleCode(i18n.locale)) });
}

export function amount(value: number, ticker: string): string {
  return i18n.t('fluidLending.amount', { amount: formatAmount2(value), ticker });
}

/** A price can be far below 0.01 (HOSKY), so it keeps significant digits instead of two decimals. */
export function price(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', { maximumSignificantDigits: 4 });
}

/** Health as a percent; infinite (nothing owed) reads as a dash. */
export function health(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '—' : pct(value);
}
