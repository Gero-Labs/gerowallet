import type { ColumnKey } from '@/modules/market/composables/useColumnPreferences';

/** Columns that only mean something for market rows, never in the holdings view. */
export const MARKET_ONLY_COLUMNS: readonly ColumnKey[] = ['organicShare24h', 'rsi1h', 'netFlowAda24h'];

/** Which market-terminal routes have answered with data (useMarketTableData). */
export interface MarketColumnReadiness {
  rsiReady: boolean;
  flowsReady: boolean;
}

/**
 * Columns backed by a market-terminal route: shown, and offered in the picker, only while that
 * route's data is ready.
 */
const ROUTE_OF_COLUMN: Partial<Record<string, keyof MarketColumnReadiness>> = {
  rsi1h: 'rsiReady',
  netFlowAda24h: 'flowsReady',
};

/**
 * Whether a column may be shown (and offered in the picker) at all, before the user's own choice.
 * Market-only columns never appear in the holdings view; an API-backed column appears only while
 * its route's data is ready, so a route that is not deployed adds nothing to the table.
 */
export function marketColumnAvailable(key: string, holdingsView: boolean, ready: MarketColumnReadiness): boolean {
  if (holdingsView && (MARKET_ONLY_COLUMNS as readonly string[]).includes(key)) return false;
  const route = ROUTE_OF_COLUMN[key];
  return route ? ready[route] : true;
}
