import { computed, getCurrentScope, onScopeDispose, ref } from 'vue';
import { PortfolioCacheService, PortfolioDataPoint } from '@/db/portfolio-cache';
import { pendingRetryDelayMs, WALLET_PENDING_MAX_WAIT_MS } from '@/api/market-api';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { debugLog } from '@/utils/debug';
import { isPointSeries, readLastKnown, writeLastKnown } from '@/shared/utils/lastKnown';

const service = new PortfolioCacheService();

/** How much of a series each chart timeframe shows (PortfolioChart's tabs, by API timeframe). */
const TIMEFRAME_WINDOW_MS: Record<string, number> = {
  '24h': 24 * 3_600_000,
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
  '90d': 90 * 86_400_000,
  '1y': 365 * 86_400_000,
};

interface LastKnownHistory {
  ada: PortfolioDataPoint[];
  usd: PortfolioDataPoint[];
  eur: PortfolioDataPoint[];
}

function isLastKnownHistory(value: unknown): value is LastKnownHistory {
  const v = value as Partial<LastKnownHistory> | null;
  return !!v && isPointSeries(v.ada) && isPointSeries(v.usd) && isPointSeries(v.eur)
    && (v.ada.length > 0 || v.usd.length > 0);
}

const historyKey = (address: string, timeframe: string, adaOnly: boolean) =>
  `${address}|${timeframe}|${adaOnly ? 'ada' : 'full'}`;

/**
 * The part of a series the chart draws for `timeframe`: the points in the window before the newest
 * one, plus the last point before it (the chart anchors the window's left edge on it). The server
 * answers a wallet's whole history, which is far more than is worth keeping.
 */
export function lastWindow(series: PortfolioDataPoint[], timeframe: string): PortfolioDataPoint[] {
  const span = TIMEFRAME_WINDOW_MS[timeframe];
  if (!span || series.length === 0) return series;
  const sorted = [...series].sort((a, b) => a[0] - b[0]);
  const cutoff = sorted[sorted.length - 1][0] - span;
  const first = sorted.findIndex(([ts]) => ts >= cutoff);
  return sorted.slice(Math.max(0, first - 1));
}

const { usdToEurRate, loadExchangeRate } = useCurrencyConverter();
void loadExchangeRate();

export function usePortfolioData() {
  // Loading state
  const isLoading = ref(false);
  // The wallet's full history is still being fetched upstream (202 PENDING): the series are
  // empty because nothing is ready yet, not because the wallet has no history.
  const historyPending = ref(false);

  // Only the latest request may write state or schedule a retry; a newer one (timeframe,
  // mode, wallet) or unmount cancels a pending retry.
  let requestSeq = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingSince: number | null = null;
  let pendingAddress: string | null = null;
  let disposed = false;
  const clearRetry = () => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
  };
  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true;
      clearRetry();
    });
  }

  // Data refs
  const adaData = ref<PortfolioDataPoint[]>([]);
  const usdData = ref<PortfolioDataPoint[]>([]);
  const reportedEurData = ref<PortfolioDataPoint[]>([]);
  // History and rates can arrive in either order. Keep estimates out of the stored series
  // so a new rate updates only the timestamps missing a historical EUR total.
  const eurData = computed<PortfolioDataPoint[]>(() => {
    const rate = usdToEurRate.value;
    if (!rate || !usdData.value.length) return reportedEurData.value;
    const totals = new Map(reportedEurData.value);
    for (const [time, usd] of usdData.value) {
      if (!totals.has(time)) totals.set(time, usd * rate);
    }
    return [...totals].sort(([a], [b]) => a - b);
  });

  // Track first loaded currency for progressive loading
  const firstLoadedCurrency = ref<string | null>(null);
  // Which wallet and view the shown series belong to (null: nothing, or a pending answer's).
  let shownKey: string | null = null;

  const show = (ada: PortfolioDataPoint[], usd: PortfolioDataPoint[], eur: PortfolioDataPoint[]) => {
    adaData.value = ada;
    usdData.value = usd;
    reportedEurData.value = eur;
    if (!firstLoadedCurrency.value) {
      if (ada.length > 0) firstLoadedCurrency.value = 'ADA';
      else if (usd.length > 0) firstLoadedCurrency.value = 'USD';
    }
  };

  // Latest portfolio values from data
  const latestPortfolioValues = computed(() => {
    const getLatest = (data: PortfolioDataPoint[]): number | null => {
      if (!data || data.length === 0) return null;
      return data[data.length - 1][1];
    };
    return {
      ada: getLatest(adaData.value),
      usd: getLatest(usdData.value),
      eur: getLatest(eurData.value),
    };
  });

  /**
   * Load data for a specific timeframe and mode (single API call)
   */
  const loadForTimeframe = async (address: string, timeframe: string, adaOnly: boolean = false): Promise<void> => {
    if (!address) return;

    debugLog(`📊 composable loadForTimeframe: timeframe=${timeframe}, adaOnly=${adaOnly}`);
    clearRetry();
    const seq = ++requestSeq;
    isLoading.value = true;
    const key = historyKey(address, timeframe, adaOnly);
    // The last series this wallet got for this view, drawn at once; the answer replaces it.
    if (shownKey !== key) {
      const lastKnown = readLastKnown('walletHistory', key, isLastKnownHistory);
      if (lastKnown) {
        show(lastKnown.ada, lastKnown.usd, lastKnown.eur);
        shownKey = key;
      }
    }
    try {
      const result = await service.loadForTimeframe(address, timeframe, adaOnly);
      if (seq !== requestSeq || disposed) return;
      debugLog(`📊 composable: received adaData=${result.adaData.length}, usdData=${result.usdData.length}`);

      // A failed read says nothing about the history: keep what is shown.
      if (result.failed) return;
      const pending = result.pendingRetryAfterSeconds != null;
      // Still being fetched upstream: a last-known series of this view stays until it is ready.
      if (!pending || shownKey !== key) {
        show(result.adaData, result.usdData, result.eurData);
        shownKey = pending ? null : key;
      }
      if (!pending) {
        writeLastKnown('walletHistory', key, {
          ada: lastWindow(result.adaData, timeframe),
          usd: lastWindow(result.usdData, timeframe),
          eur: lastWindow(result.eurData, timeframe),
        });
      }

      if (result.pendingRetryAfterSeconds != null) {
        historyPending.value = true;
        if (pendingAddress !== address || pendingSince == null) {
          pendingAddress = address;
          pendingSince = Date.now();
        }
        const delay = pendingRetryDelayMs(result.pendingRetryAfterSeconds);
        // Past the cap the chart stays pending; the next visit or refresh asks again.
        if (Date.now() - pendingSince + delay <= WALLET_PENDING_MAX_WAIT_MS) {
          retryTimer = setTimeout(() => {
            retryTimer = null;
            void loadForTimeframe(address, timeframe, adaOnly);
          }, delay);
        }
      } else {
        historyPending.value = false;
        pendingSince = null;
        pendingAddress = null;
      }
    } catch (error) {
      console.error('Error loading portfolio data:', error);
    } finally {
      if (seq === requestSeq) isLoading.value = false;
    }
  };

  /**
   * Refresh data (re-fetch with default timeframe)
   */
  const refreshPortfolioData = async (address: string, adaOnly: boolean = false): Promise<void> => {
    return loadForTimeframe(address, '7d', adaOnly);
  };

  return {
    // Data
    adaData,
    usdData,
    eurData,

    // Loading
    isLoading,
    historyPending,
    firstLoadedCurrency,

    // Latest values
    latestPortfolioValues,

    // Methods
    loadForTimeframe,
    refreshPortfolioData,
  };
}
