/**
 * Text for the vault's holdings: money in the wallet's display currency, prices, the 24h change and
 * quantities, through the shared formatters (format.ts), never a fork of them.
 */
import type { MarketToken } from '@/modules/market/composables/useMarketData';
import { baseUnitsToDecimalString } from '@/shared/utils/amount';
import { formatPrice, formatSignedChange, formatTokenQuantity, formatUsd } from '@/shared/utils/format';

/** Hidden balances read the same everywhere in the wallet. */
export const HIDDEN = '••••••';

export interface FiatFormat {
  /** USD to the display currency (useCurrencyConverter.convertFiat). */
  convert(usd: number): number;
  symbol: string;
}

/** An amount of money in the display currency, two decimals; "—" when unknown. */
export function moneyText(usd: number | null | undefined, fiat: FiatFormat): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return '—';
  return fiat.symbol + formatUsd(fiat.convert(usd), { symbol: false });
}

/** A unit price in the display currency; "—" for an unpriced asset. */
export function priceText(row: Pick<MarketToken, 'price'>, fiat: FiatFormat): string {
  return row.price ? formatPrice(fiat.convert(row.price), fiat.symbol) : '—';
}

/** The 24h change with its direction glyph and the class that colours it, or "—" without a price. */
export function changeText(row: Pick<MarketToken, 'price' | 'change24h'>): { text: string; tone: 'up' | 'down' | 'flat' } {
  if (!row.price) return { text: '—', tone: 'flat' };
  const change = row.change24h || 0;
  return { text: formatSignedChange(change), tone: change > 0 ? 'up' : change < 0 ? 'down' : 'flat' };
}

/** A holding's quantity in display units. */
export function quantityText(row: Pick<MarketToken, 'balance' | 'decimals'>): string {
  return formatTokenQuantity(row.balance ?? 0, row.decimals);
}

/** A row matches a search on its name, ticker, unit or policy ID, case-insensitively. */
export function matchesAssetSearch(row: { name?: string; ticker?: string; unit: string }, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [row.name, row.ticker, row.unit].some(field => typeof field === 'string' && field.toLowerCase().includes(q));
}

/**
 * An exact token quantity in display units, its whole part grouped: 250000000n with 6 decimals is
 * "250", 1234567n with 0 is "1,234,567". Never through a float, so the figure an owner agrees to is
 * the figure the transaction carries.
 */
export function exactQuantityText(units: bigint, decimals: number): string {
  const text = baseUnitsToDecimalString(units, decimals);
  const negative = text.startsWith('-');
  const [whole, fraction] = (negative ? text.slice(1) : text).split('.');
  const grouped = BigInt(whole).toLocaleString('en-US');
  return `${negative ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`;
}
