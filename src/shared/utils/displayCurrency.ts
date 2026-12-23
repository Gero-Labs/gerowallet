/**
 * The currencies amounts can be shown in (Settings, "Currency preference"; `config.currency`).
 * ADA is not a fiat: it means "plain ADA", so a line that would repeat an ADA amount is left out
 * (showsPlainAda in adaDisplay.ts). No store here: format.ts and filters.ts read this file.
 */
import { Currency } from '@/models/types';

export type DisplayCurrency = 'usd' | 'eur' | 'jpy' | 'cad' | 'aud' | 'ada';

/** In the order the setting lists them. */
export const DISPLAY_CURRENCIES: readonly { code: DisplayCurrency; symbol: string }[] = [
  { code: 'usd', symbol: Currency.USD.symbol },
  { code: 'eur', symbol: Currency.EUR.symbol },
  { code: 'jpy', symbol: Currency.JPY.symbol },
  { code: 'cad', symbol: Currency.CAD.symbol },
  { code: 'aud', symbol: Currency.AUD.symbol },
  { code: 'ada', symbol: Currency.ADA.symbol },
];

/** A stored setting as a currency; anything unknown or unset is USD. */
export function displayCurrencyOf(value: unknown): DisplayCurrency {
  return DISPLAY_CURRENCIES.find(({ code }) => code === value)?.code ?? 'usd';
}

export function displayCurrencySymbol(currency: DisplayCurrency): string {
  return DISPLAY_CURRENCIES.find(({ code }) => code === currency)?.symbol ?? Currency.USD.symbol;
}

/** Decimals of an amount (not of a unit price) shown with this symbol: the yen has no minor unit. */
export function amountDecimals(symbol: string | undefined): number {
  return symbol === Currency.JPY.symbol ? 0 : 2;
}
