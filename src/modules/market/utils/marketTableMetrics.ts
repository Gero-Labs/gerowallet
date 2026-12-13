import type { AssetFlow, CurrencyRate, DexSwap } from '@/api/market-terminal-api';
import { formatCompact } from '@/shared/utils/format';

// Pure figures behind the market table's extra columns and the stat bar's extra picks. No Vue,
// no requests: useMarketTableData.ts fetches, useMarketData.ts stamps the results on the rows.

/** RSI(14) at or below this reads as oversold. */
export const RSI_OVERSOLD = 30;
/** RSI(14) at or above this reads as overbought. */
export const RSI_OVERBOUGHT = 70;

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * Organic (non-arbitrage) share of 24h volume as a FRACTION, 0..1. Null when either figure is
 * missing or the volume is zero or negative, so the cell shows the dash instead of 0 % or NaN.
 * Clamped to 0..1: the two figures are computed separately upstream and can disagree slightly.
 */
export function organicShareOf(organicVolume24h: number | null | undefined, volume24h: number | null | undefined): number | null {
  if (!finite(organicVolume24h) || !finite(volume24h) || volume24h <= 0 || organicVolume24h < 0) return null;
  return Math.min(organicVolume24h / volume24h, 1);
}

/** Percent change from a past price to the current one; null when either is unknown or the past price is not positive. */
export function changeFromPastPrice(now: number | null | undefined, past: number | null | undefined): number | null {
  if (!finite(now) || !finite(past) || past <= 0 || now <= 0) return null;
  return ((now - past) / past) * 100;
}

/** The ADA row's 7d and 30d changes, from the currency-rate route's past PRICES. Null where unknown. */
export function nativeChangesFromRate(rate: CurrencyRate | null | undefined): { change7d: number | null; change30d: number | null } {
  if (!rate) return { change7d: null, change30d: null };
  return {
    change7d: changeFromPastPrice(rate.adaUsd, rate.adaUsd7D),
    change30d: changeFromPastPrice(rate.adaUsd, rate.adaUsd30D),
  };
}

export type RsiZone = 'oversold' | 'overbought' | null;

export function rsiZone(rsi: number | null | undefined): RsiZone {
  if (!finite(rsi)) return null;
  if (rsi <= RSI_OVERSOLD) return 'oversold';
  if (rsi >= RSI_OVERBOUGHT) return 'overbought';
  return null;
}

/** assetId → RSI, keeping only well-formed entries in range. */
export function indexRsi(entries: readonly { assetId: string; rsi: number }[] | null | undefined): Map<string, number> {
  const map = new Map<string, number>();
  for (const entry of entries ?? []) {
    if (entry && typeof entry.assetId === 'string' && entry.assetId && finite(entry.rsi) && entry.rsi >= 0 && entry.rsi <= 100) {
      map.set(entry.assetId, entry.rsi);
    }
  }
  return map;
}

/** assetId → flow, skipping the total row (null assetId) and rows without a finite net flow. */
export function indexFlows(tokens: readonly AssetFlow[] | null | undefined): Map<string, AssetFlow> {
  const map = new Map<string, AssetFlow>();
  for (const flow of tokens ?? []) {
    if (flow && typeof flow.assetId === 'string' && flow.assetId && finite(flow.netFlowAda)) map.set(flow.assetId, flow);
  }
  return map;
}

/** Tokens with the largest POSITIVE net flow first; tokens with no inflow are left out. */
export function topInflows(flows: Iterable<AssetFlow>, count = 5): AssetFlow[] {
  return [...flows]
    .filter(flow => finite(flow.netFlowAda) && flow.netFlowAda > 0)
    .sort((a, b) => b.netFlowAda - a.netFlowAda)
    .slice(0, count);
}

/**
 * A signed ADA amount in compact form, '+12.3K ADA' / '-800 ADA' (the sign carries direction;
 * callers add delta-up / delta-down for colour). Built on formatCompact, which only takes
 * non-negative numbers.
 */
export function signedAdaText(value: number, symbol: string): string {
  if (value === 0) return `0 ${symbol}`;
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  return `${sign}${formatCompact(Math.abs(value))} ${symbol}`;
}

/** Trades with a positive ADA volume, largest first (at most `count`). */
export function largestTrades(swaps: readonly DexSwap[] | null | undefined, count = 20): DexSwap[] {
  return (swaps ?? [])
    .filter(swap => !!swap && !!swap.assetId && finite(swap.volumeAda) && swap.volumeAda > 0)
    .sort((a, b) => (b.volumeAda as number) - (a.volumeAda as number))
    .slice(0, count);
}

/**
 * The first entry whose token the market list knows (so it has a ticker and opens a drawer), or
 * null. Works for flows (assetId) and trades alike.
 */
export function firstKnown<T extends { assetId: string | null }>(entries: readonly T[], known: ReadonlySet<string>): T | null {
  return entries.find(entry => !!entry.assetId && known.has(entry.assetId)) ?? null;
}
