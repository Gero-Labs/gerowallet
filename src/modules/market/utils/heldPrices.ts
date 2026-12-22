/**
 * Last-known prices of the wallet's own units.
 *
 * Until the token price list arrives the holdings have no price, so the portfolio value read as
 * the ADA balance alone (771 ADA against 26,000) and the chart ended on that. The market rows of
 * the units the logged wallet holds are kept from the last list (lastKnown.ts) and stand in for
 * it, in valuation only, until the next list arrives.
 */
import type { MarketToken } from '@/modules/market/composables/useMarketData';
import { readLastKnown, writeLastKnown } from '@/shared/utils/lastKnown';

/** Held rows are written at most this often per wallet (the list is polled every 15 s). */
export const HELD_PRICES_WRITE_MS = 60_000;
const writtenAt = new Map<string, number>();

function isMarketRowList(value: unknown): value is MarketToken[] {
  return Array.isArray(value) && value.every(row => !!row && typeof row === 'object'
    && typeof (row as MarketToken).unit === 'string' && Number.isFinite((row as MarketToken).price));
}

/** Keeps the rows of `heldUnits` from a freshly loaded list, at most every HELD_PRICES_WRITE_MS. */
export function keepHeldPrices(
  rows: MarketToken[],
  stakeAddress: string | undefined,
  heldUnits: Set<string>,
  now: number = Date.now(),
): void {
  if (!stakeAddress) return;
  for (const [address, at] of writtenAt) {
    if (at > now || now - at >= HELD_PRICES_WRITE_MS) writtenAt.delete(address);
  }
  if (writtenAt.has(stakeAddress)) return;
  const held = rows.filter(row => heldUnits.has(row.unit));
  if (held.length === 0) return;
  writtenAt.set(stakeAddress, now);
  writeLastKnown('heldPrices', stakeAddress, held, now);
}

/**
 * The wallet's last-known rows by unit while `tokens` (the market list) has no token rows yet;
 * null once it has, or when nothing is kept for this wallet.
 */
export function heldPricesWhileLoading(
  tokens: MarketToken[],
  stakeAddress: string | undefined,
  now: number = Date.now(),
): Map<string, MarketToken> | null {
  if (!stakeAddress || tokens.some(t => !t.isNative)) return null;
  const rows = readLastKnown('heldPrices', stakeAddress, isMarketRowList, now);
  return rows ? new Map(rows.map(row => [row.unit, row])) : null;
}

/**
 * ADA/USD as the holdings are valued with: the market list's, or while it loads the last-known one;
 * 0 when neither is there. The holdings and the ADA display currency (adaPriceUsd) both read it here,
 * so a balance valued in USD and shown in ADA gives the balance back.
 */
export function valuationAdaPrice(
  marketRow: MarketToken | undefined,
  heldRows: Map<string, MarketToken> | null,
): number {
  return marketRow?.price || heldRows?.get('lovelace')?.price || 0;
}

/** Test hook: forget when the rows were last written. */
export function resetHeldPrices(): void {
  writtenAt.clear();
}
