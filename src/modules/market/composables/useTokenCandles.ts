import marketApi from '@/api/market-api';
import type { CandlestickDataPoint } from '@/modules/market/composables/useMarketData';

/**
 * The drawer chart's timeframes. Values are what useMarketData.getTokenCandles takes; '4h' is
 * the drawer's own (that composable maps neither its resolution nor its lookback), so the panel
 * loads it through loadFourHourCandles below.
 */
export const TOKEN_CHART_TIMEFRAMES: readonly { value: string; label: string }[] = [
  { value: '15m', label: '15m' },
  { value: '1h', label: '1H' },
  { value: '4h', label: '4H' },
  { value: '1d', label: '1D' },
  { value: '1w', label: '1W' },
];

export const FOUR_HOUR_TIMEFRAME = '4h';
/** The candle service's own name for the 4-hour resolution. */
export const FOUR_HOUR_RESOLUTION = '4H';
/**
 * 120 days of 4-hour candles is 720 bars, the same count the 1H view loads (30 days of hours);
 * 1D loads 365 bars, 1W about 104.
 */
export const FOUR_HOUR_LOOKBACK_SECONDS = 120 * 86400;

/** Candles in another currency, at one rate for all of them. Volume is left as it is. */
export function scaleCandles(candles: CandlestickDataPoint[], rate: number): CandlestickDataPoint[] {
  if (rate === 1) return candles;
  return candles.map(candle => ({
    ...candle, open: candle.open * rate, high: candle.high * rate, low: candle.low * rate, close: candle.close * rate,
  }));
}

/**
 * 4-hour candles for a token (or 'lovelace' for ADA), in the same shape and with the same
 * currency rule as getTokenCandles: a token's candles are ADA-denominated unless USD/EUR is asked.
 * No price-history fallback: an empty or failed answer is "no chart data".
 */
export async function loadFourHourCandles(unit: string, currency?: string, nowMs: number = Date.now()): Promise<CandlestickDataPoint[]> {
  const isAda = unit === 'lovelace';
  const apiCurrency = isAda ? currency : (currency === 'ada' ? undefined : currency);
  const to = Math.floor(nowMs / 1000);
  const from = to - FOUR_HOUR_LOOKBACK_SECONDS;
  try {
    const candles = await marketApi.getCandles(unit, FOUR_HOUR_RESOLUTION, String(from), String(to), apiCurrency);
    return candles
      .filter(c => c.open != null && c.close != null)
      .map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume }));
  } catch {
    return [];
  }
}
