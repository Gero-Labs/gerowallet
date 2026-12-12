/**
 * Recent large trades across tokens (GET /api/dex/swaps/recent with minAda: executed trades of
 * at least that many ADA from the last 7 days). Units (DexSwap): volumeAda in ADA, blockTime in
 * epoch SECONDS, assetId policy id + hex asset name.
 *
 * The rows are filtered and ordered here as well, so an answer that ignored `minAda` or came back
 * in another order still shows only trades of the chosen size, newest first.
 */
import { ref, watch } from 'vue';
import terminalApi, { type DexSwap } from '@/api/market-terminal-api';
import { isMarketViewWallet } from './useMarketViewTokens';

/** Minimum trade sizes offered, in ADA: the engine's own flow size bands start at 1k and 10k. */
export const LARGE_TRADE_THRESHOLDS: readonly number[] = [1_000, 10_000, 50_000];
export const DEFAULT_LARGE_TRADE_THRESHOLD = 10_000;
/** Rows asked for per refresh. */
export const LARGE_TRADES_LIMIT = 100;
/** Refresh interval while the view is on screen. */
export const LARGE_TRADES_REFRESH_MS = 60_000;

export function tradeKey(trade: Pick<DexSwap, 'id' | 'txHash' | 'assetId' | 'poolId'>): string {
  return trade.id != null ? `id:${trade.id}` : `${trade.txHash}:${trade.assetId}:${trade.poolId ?? ''}`;
}

/** Only trades of at least `minAda`, deduplicated, newest first. Pure. */
export function filterLargeTrades(trades: readonly DexSwap[], minAda: number): DexSwap[] {
  const seen = new Set<string>();
  return trades
    .filter((trade) => {
      if (!trade || trade.volumeAda == null || !(trade.volumeAda >= minAda)) return false;
      const key = tradeKey(trade);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => (b.blockTime || 0) - (a.blockTime || 0));
}

export function useMarketViewLargeTrades() {
  const minAda = ref(DEFAULT_LARGE_TRADE_THRESHOLD);
  const trades = ref<DexSwap[]>([]);
  const loading = ref(false);
  const failed = ref(false);
  const unavailable = ref(false);
  let seq = 0;

  async function load() {
    const threshold = minAda.value;
    const mine = ++seq;
    if (!isMarketViewWallet()) {
      trades.value = [];
      loading.value = false;
      return;
    }
    loading.value = true;
    try {
      const result = await terminalApi.getRecentSwaps({ minAda: threshold, limit: LARGE_TRADES_LIMIT });
      if (mine !== seq) return;
      if (result.state === 'unavailable') {
        unavailable.value = true;
        trades.value = [];
        return;
      }
      unavailable.value = false;
      failed.value = false;
      trades.value = filterLargeTrades(Array.isArray(result.data) ? result.data : [], threshold);
    } catch {
      // A failed refresh keeps the rows already shown; only an empty view shows the error.
      if (mine === seq) failed.value = true;
    } finally {
      if (mine === seq) loading.value = false;
    }
  }

  watch(minAda, (next, previous) => {
    if (next !== previous) trades.value = [];
    failed.value = false;
    void load();
  }, { immediate: true });

  return { minAda, trades, loading, failed, unavailable, load };
}
