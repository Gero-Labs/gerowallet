<template>
  <div class="portfolio-split-root">
    <!-- Left Panel: Portfolio Metrics (30%) -->
    <div class="portfolio-metrics-panel glass-panel">
      <div class="metrics-inner">
        <!-- Header row: label + mode toggle + refresh -->
        <div class="metrics-header-row">
          <div class="portfolio-label">{{ $t('dashboard.portfolio') }}</div>
          <v-spacer />
          <v-tooltip location="bottom" v-if="!adaOnly"  content-class="custom-tooltip">
            <template v-slot:activator="{ props: activatorProps }">
              <div class="mode-segmented-toggle" v-bind="activatorProps" >
                <button
                  class="mode-segment"
                  :class="{ active: portfolioMode === 'ada-only' }"
                  @click="setPortfolioMode('ada-only')"
                >₳</button>
                <button
                  class="mode-segment"
                  :class="{ active: portfolioMode === 'full' }"
                  @click="setPortfolioMode('full')"
                >{{ $t('dashboard.all') }}</button>
              </div>
            </template>
            <span>{{ portfolioMode === 'ada-only' ? $t('dashboard.adaOnlyTooltip') : $t('dashboard.fullPortfolioTooltip') }}</span>
          </v-tooltip>
          <v-btn icon variant="text" size="x-small" @click="handleRefresh" :disabled="isRefreshing" :aria-label="$t('common.refresh')">
            <v-icon size="small" :class="{ 'rotating': isRefreshing }">mdi-refresh</v-icon>
          </v-btn>
        </div>

        <div
          class="portfolio-amount"
          @click="!hideBalances && toggleCurrency()"
          :class="{ clickable: !hideBalances && availableCurrencies.length > 1 }"
        >
          <transition name="balance-fade" mode="out-in">
            <span v-if="hideBalances" key="masked" class="portfolio-amount-masked">••••••</span>
            <span v-else key="visible" class="portfolio-amount-visible">
              <span class="currency-symbol">{{ currentCurrencyConfig.symbol }}</span>
              <OdometerCounter v-if="isReadyToRender" :value="displayedPortfolioValue" format="float" :duration="1000" :key="selectedCurrency" />
              <span v-else class="portfolio-amount-placeholder">—</span>
            </span>
          </transition>
        </div>

        <div class="address-section" v-if="shortenAddress">
          <CopyButton
            :avatar="assets.walletSvg"
            :title="shortenAddress"
            :value="loggedWallet?.baseAddress || ''"
            x-small
          />
        </div>

        <v-divider class="my-1" style="opacity: 0.15" />

        <!-- P&L Summary -->
        <div class="pnl-column">
          <!-- Loading state -->
          <template v-if="pnlLoading">
            <div class="pnl-item">
              <span class="pnl-label">{{ $t('market.unrealizedPnlDetail') }}</span>
              <span class="pnl-skeleton"></span>
            </div>
            <div class="pnl-item">
              <span class="pnl-label">{{ $t('market.realizedPnlDetail') }}</span>
              <span class="pnl-skeleton"></span>
            </div>
          </template>
          <!-- Data state -->
          <template v-else-if="totalRealizedPnl != null || totalUnrealizedPnl != null">
            <div class="pnl-item">
              <span class="pnl-label">{{ $t('market.unrealizedPnlDetail') }}</span>
              <v-tooltip location="bottom" v-if="pnlIncomplete"  max-width="220" content-class="custom-tooltip">
                <template v-slot:activator="{ props: activatorProps }">
                  <span
                    v-bind="activatorProps"
                    class="pnl-value"
                    :style="{ color: (totalUnrealizedPnl || 0) >= 0 ? 'var(--g-success)' : 'var(--g-error)' }"

                  >
                    {{ hideBalances ? '••••••' : '~' + ((totalUnrealizedPnl || 0) >= 0 ? '+' : '') + formatPnl(totalUnrealizedPnl || 0) + ' ₳' }}
                  </span>
                </template>
                <span>{{ $t('market.pnlIncompleteHint') }}</span>
              </v-tooltip>
              <span
                v-else
                class="pnl-value"
                :style="{ color: hideBalances ? 'var(--g-text-a35)' : (totalUnrealizedPnl || 0) >= 0 ? 'var(--g-success)' : 'var(--g-error)' }"
              >
                {{ hideBalances ? '••••••' : ((totalUnrealizedPnl || 0) >= 0 ? '+' : '') + formatPnl(totalUnrealizedPnl || 0) + ' ₳' }}
              </span>
            </div>
            <div class="pnl-item">
              <span class="pnl-label">{{ $t('market.realizedPnlDetail') }}</span>
              <v-tooltip location="bottom" v-if="pnlIncomplete"  max-width="220" content-class="custom-tooltip">
                <template v-slot:activator="{ props: activatorProps }">
                  <span
                    v-bind="activatorProps"
                    class="pnl-value"
                    :style="{ color: hideBalances ? 'var(--g-text-a35)' : (totalRealizedPnl || 0) >= 0 ? 'var(--g-success)' : 'var(--g-error)' }"

                  >
                    {{ hideBalances ? '••••••' : '~' + ((totalRealizedPnl || 0) >= 0 ? '+' : '') + formatPnl(totalRealizedPnl || 0) + ' ₳' }}
                  </span>
                </template>
                <span>{{ $t('market.pnlIncompleteHint') }}</span>
              </v-tooltip>
              <span
                v-else
                class="pnl-value"
                :style="{ color: hideBalances ? 'var(--g-text-a35)' : (totalRealizedPnl || 0) >= 0 ? 'var(--g-success)' : 'var(--g-error)' }"
              >
                {{ hideBalances ? '••••••' : ((totalRealizedPnl || 0) >= 0 ? '+' : '') + formatPnl(totalRealizedPnl || 0) + ' ₳' }}
              </span>
            </div>
          </template>
          <!-- Empty state -->
          <template v-else>
            <div class="pnl-item">
              <span class="pnl-label">{{ $t('market.unrealizedPnlDetail') }}</span>
              <span class="pnl-value" style="opacity: 0.35">—</span>
            </div>
            <div class="pnl-item">
              <span class="pnl-label">{{ $t('market.realizedPnlDetail') }}</span>
              <span class="pnl-value" style="opacity: 0.35">—</span>
            </div>
          </template>
        </div>

      </div>
    </div>

    <!-- Right Panel: Chart (70%) -->
    <div class="portfolio-chart-panel glass-panel">
      <!-- Chart Controls Bar -->
      <div class="chart-controls-bar">
        <div class="timeframe-pills">
          <button
            v-for="tabItem in timeframeTabs"
            :key="tabItem.value"
            class="timeframe-pill"
            :class="{ active: selectedTimeframe === tabItem.value }"
            @click="handleTimeframeClick(tabItem)"
          >
            {{ tabItem.label }}
          </button>
        </div>
      </div>

      <!-- Chart Area -->
      <div class="chart-area">
        <!-- Loading State -->
        <div v-if="globalLoading || showHistoryPending" class="loading-container">
          <v-progress-circular indeterminate color="primary" :size="40" :width="3" :aria-label="$t('common.loading')"></v-progress-circular>
          <div class="loading-text">{{ showHistoryPending ? $t('dashboard.fetchingWalletHistory') : $t('dashboard.loadingChart') }}</div>
        </div>

        <!-- Lightweight Charts Container -->
        <div
          ref="chartContainerRef"
          v-show="isReadyToRender"
          class="lw-chart-container"
        ></div>

        <!-- Crosshair Tooltip -->
        <div ref="tooltipRef" class="chart-tooltip" style="display: none;">
          <div class="tooltip-date"></div>
          <div class="tooltip-value"></div>
        </div>

        <!-- Empty State -->
        <div v-if="!hasAnyChartData && !globalLoading && !showHistoryPending" class="empty-state text-center">
          <v-avatar size="24">
            <v-img :src="assets.walletSvg" :alt="$t('common.wallet')"></v-img>
          </v-avatar>
          <span class="ml-2" style="color: var(--g-text-a50)">{{ $t('dashboard.noDataInWallet') }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';
import { computed, onMounted, ref, watch, toRefs, nextTick, onBeforeUnmount } from 'vue';
import { createChart, AreaSeries } from 'lightweight-charts';
import type { IChartApi, ISeriesApi, AreaData, Time, SolidColor, MouseEventParams } from 'lightweight-charts';
import filters from '@/shared/utils/filters';
import networks from '@/utils/networks';
import assets from '@/utils/assets';
import { walletStore } from '@/stores/walletStore';
import { chartPaletteFor } from '@/config/themes';
import { resolvedTheme } from '@/shared/appearance/useAppearance';
import CopyButton from '@/shared/components/CopyButton.vue';
import OdometerCounter from '@/shared/components/OdometerCounter.vue';

const { t } = useTranslation();


// Currency Types
enum CurrencyType {
  ADA = 'ADA',
  USD = 'USD',
  EUR = 'EUR',
}

interface CurrencyConfig {
  symbol: string;
  displayName: string;
}

interface TimeframeTab {
  value: string;
  label: string;
}

// Currency Configuration
const currencyConfigs: Record<CurrencyType, CurrencyConfig> = {
  [CurrencyType.ADA]: {
    symbol: '',
    displayName: t('dashboard.nativeCurrency'),
  },
  [CurrencyType.USD]: {
    symbol: '$',
    displayName: t('dashboard.usDollar'),
  },
  [CurrencyType.EUR]: {
    symbol: '\u20AC',
    displayName: 'Euro',
  },
};

const { loggedWallet } = toRefs(walletStore);

const hideBalances = computed(() => walletStore.config?.hideBalances || false);

const priceFormatter = (price: number) => {
  if (hideBalances.value) return '••••••';
  if (price >= 1e6) return (price / 1e6).toFixed(2) + 'M';
  if (price >= 1e3) return (price / 1e3).toFixed(2) + 'K';
  if (price >= 1) return price.toFixed(2);
  return price.toFixed(4);
};

// Follows the chain accent for EVERY chain, so Bitcoin and Midnight do not
// draw a Cardano cyan line, and the appearance, so light draws ink, not white.
const chartTheme = computed(() => chartPaletteFor(loggedWallet.value?.chain, resolvedTheme.value));

const props = defineProps({
  chartData: {
    type: Array,
    default: () => [],
  },
  chartDataUsd: {
    type: Array,
    default: () => [],
  },
  chartDataEur: {
    type: Array,
    default: () => [],
  },
  portfolioValueAda: {
    type: Number,
    default: 0,
  },
  portfolioValueUsd: {
    type: Number,
    default: 0,
  },
  portfolioValueEur: {
    type: Number,
    default: 0,
  },
  loading: {
    type: Boolean,
    default: true,
  },
  progressiveLoading: {
    type: Boolean,
    default: false,
  },
  firstLoadedCurrency: {
    type: String,
    default: null,
  },
  adaOnlyChartData: {
    type: Array,
    default: () => [],
  },
  adaOnlyChartDataUsd: {
    type: Array,
    default: () => [],
  },
  adaOnlyChartDataEur: {
    type: Array,
    default: () => [],
  },
  adaOnlyValueAda: {
    type: Number,
    default: 0,
  },
  adaOnlyValueUsd: {
    type: Number,
    default: 0,
  },
  adaOnlyValueEur: {
    type: Number,
    default: 0,
  },
  totalRealizedPnl: {
    type: Number,
    default: null,
  },
  totalUnrealizedPnl: {
    type: Number,
    default: null,
  },
  pnlLoading: {
    type: Boolean,
    default: false,
  },
  pnlIncomplete: {
    type: Boolean,
    default: false,
  },
  // The wallet's full history is still being fetched upstream (the history API answered
  // 202 PENDING). An empty chart then means "not ready yet", never "no data in wallet".
  historyPending: {
    type: Boolean,
    default: false,
  },
  // Lock the chart to ADA-only: force ada-only mode + ADA currency, hide the
  // full/ada toggle and fiat currencies. Used on non-mainnet Cardano
  // (preprod/preview), where tokens have no market price so fiat is meaningless.
  adaOnly: {
    type: Boolean,
    default: false,
  },
});

// Define emits
const emit = defineEmits<{
  (e: 'refresh'): void;
  (e: 'timeframe-change', timeframe: string): void;
  (e: 'mode-change', adaOnly: boolean): void;
}>();

// Refs
const chartContainerRef = ref<HTMLElement | null>(null);
const isRefreshing = ref(false);
const portfolioMode = ref<'full' | 'ada-only'>('full');
const selectedCurrency = ref<CurrencyType>(CurrencyType.ADA);
const selectedTimeframe = ref('WEEK');

// Non-mainnet Cardano locks the chart to ADA-only (no fiat, no mode toggle).
watch(() => props.adaOnly, (locked) => {
  if (locked) {
    portfolioMode.value = 'ada-only';
    selectedCurrency.value = CurrencyType.ADA;
  }
}, { immediate: true });

// Chart instances
let chart: IChartApi | null = null;
let areaSeries: ISeriesApi<'Area'> | null = null;
let resizeObserver: ResizeObserver | null = null;
let initRetryTimer: ReturnType<typeof setTimeout> | null = null;
let animationFrameId: number | null = null;

// Tooltip DOM ref (direct manipulation for zero-lag tracking)
const tooltipRef = ref<HTMLElement | null>(null);

// Timeframe tabs (ordered as displayed)
const timeframeTabs: TimeframeTab[] = [
  { value: 'DAY', label: '24H' },
  { value: 'WEEK', label: '7D' },
  { value: 'MONTH', label: '1M' },
  { value: 'QUARTER', label: '3M' },
  { value: 'YEAR', label: '1Y' },
];

// Timeframe cutoff durations in milliseconds
const timeframeCutoffs: Record<string, number> = {
  DAY: 24 * 60 * 60 * 1000,
  WEEK: 7 * 24 * 60 * 60 * 1000,
  MONTH: 30 * 24 * 60 * 60 * 1000,
  QUARTER: 90 * 24 * 60 * 60 * 1000,
  YEAR: 365 * 24 * 60 * 60 * 1000,
};


// --- Portfolio mode persistence ---

const loadPortfolioMode = (): 'full' | 'ada-only' => {
  if (props.adaOnly) return 'ada-only';
  try {
    const walletId = loggedWallet.value?.id;
    if (!walletId) return 'full';
    return (localStorage.getItem(`portfolioMode_${walletId}`) as 'full' | 'ada-only') || 'full';
  } catch {
    return 'full';
  }
};

const savePortfolioMode = (mode: 'full' | 'ada-only'): void => {
  try {
    const walletId = loggedWallet.value?.id;
    if (!walletId) return;
    localStorage.setItem(`portfolioMode_${walletId}`, mode);
  } catch {
    // Silently fail
  }
};

portfolioMode.value = loadPortfolioMode();

const setPortfolioMode = (mode: 'full' | 'ada-only') => {
  if (props.adaOnly) return; // locked to ADA-only on non-mainnet Cardano
  if (portfolioMode.value === mode) return;
  console.log(`📊 setPortfolioMode: ${portfolioMode.value} → ${mode}`);
  portfolioMode.value = mode;
  savePortfolioMode(mode);
  emit('mode-change', mode === 'ada-only');
};

// --- Timeframe persistence ---

const loadTimeframeSetting = (): string => {
  try {
    const walletId = loggedWallet.value?.id;
    if (!walletId) return 'WEEK';
    return localStorage.getItem(`portfolioTab_${walletId}`) || 'WEEK';
  } catch {
    return 'WEEK';
  }
};

const saveTimeframeSetting = (value: string): void => {
  try {
    const walletId = loggedWallet.value?.id;
    if (!walletId) return;
    localStorage.setItem(`portfolioTab_${walletId}`, value);
  } catch {
    // Silently fail
  }
};

selectedTimeframe.value = loadTimeframeSetting();

// --- Refresh ---

const handleRefresh = () => {
  isRefreshing.value = true;
  emit('refresh');
  setTimeout(() => {
    isRefreshing.value = false;
  }, 500);
};

// --- Computed properties ---

const shortenAddress = computed(() => {
  return loggedWallet.value?.baseAddress ? filters.shortenStringWithEllipsis(loggedWallet.value.baseAddress, 14) : '';
});

const hasAnyChartData = computed(() => {
  return (
    (props.chartData && props.chartData.length > 0) ||
    (props.chartDataUsd && props.chartDataUsd.length > 0) ||
    (props.chartDataEur && props.chartDataEur.length > 0)
  );
});

const firstAvailableCurrency = computed(() => {
  if (props.chartData && props.chartData.length > 0) return CurrencyType.ADA;
  if (props.chartDataUsd && props.chartDataUsd.length > 0) return CurrencyType.USD;
  if (props.chartDataEur && props.chartDataEur.length > 0) return CurrencyType.EUR;
  return null;
});

const globalLoading = computed(() => {
  // Spinner only while a fetch is in flight AND there's nothing to show yet.
  // Progressive mode used to treat "no data" alone as "loading", which never
  // resolved for wallets whose history query returns nothing (e.g. a freshly
  // imported wallet) — those must fall through to the empty state instead.
  return props.loading && !hasAnyChartData.value;
});

const showHistoryPending = computed(() => props.historyPending && !hasAnyChartData.value);

const isReadyToRender = computed(() => {
  return hasAnyChartData.value;
});

const nativeCurrencySymbol = computed(() => {
  return networks.resolveCurrencySymbol(loggedWallet.value?.chain, loggedWallet.value?.network);
});

const currentCurrencyConfig = computed(() => {
  const config = { ...currencyConfigs[selectedCurrency.value] };
  if (selectedCurrency.value === CurrencyType.ADA) {
    config.symbol = nativeCurrencySymbol.value;
    config.displayName = `${nativeCurrencySymbol.value} Balance`;
  }
  return config;
});

/** Raw backend snapshot series for the selected currency, before the live tail point. */
const rawChartData = computed<[number, number][]>(() => {
  // Data already reflects the current mode (adaOnly) — parent fetches the right data
  switch (selectedCurrency.value) {
    case CurrencyType.USD:
      return (props.chartDataUsd || []) as [number, number][];
    case CurrencyType.EUR:
      return (props.chartDataEur || []) as [number, number][];
    case CurrencyType.ADA:
    default:
      return (props.chartData || []) as [number, number][];
  }
});

/**
 * How stale the newest backend snapshot may be before we append a live tail point.
 * The snapshotter runs on an interval, so a wallet funded minutes ago has no
 * non-zero snapshot yet — that showed a flat zero line next to a non-zero portfolio
 * header, which reads as a broken chart (observed 2026-08-06: 2331 snapshots, all
 * zero, newest 28 minutes old, against a live balance of ~39 ADA).
 */
const LIVE_TAIL_STALE_MS = 5 * 60 * 1000;
/** Relative gap above which the live value is considered to disagree with the tail. */
const LIVE_TAIL_EPSILON = 0.001;

const activePortfolioValue = computed(() => {
  const isAdaOnly = portfolioMode.value === 'ada-only';
  switch (selectedCurrency.value) {
    case CurrencyType.USD:
      return isAdaOnly ? props.adaOnlyValueUsd : props.portfolioValueUsd;
    case CurrencyType.EUR:
      return isAdaOnly ? props.adaOnlyValueEur : props.portfolioValueEur;
    case CurrencyType.ADA:
    default:
      return isAdaOnly ? props.adaOnlyValueAda : props.portfolioValueAda;
  }
});

const activeChartData = computed<[number, number][]>(() => {
  const series = rawChartData.value;
  const live = activePortfolioValue.value;

  // Only extend a series that already has shape. A single synthetic point on an
  // otherwise empty series is not a chart, and `hasData` treats empty as "no data",
  // which is the correct empty state for a wallet with no history at all.
  if (!series.length || typeof live !== 'number' || !Number.isFinite(live)) return series;

  const [lastTs, lastValue] = series[series.length - 1];
  const now = Date.now();
  if (now - lastTs > LIVE_TAIL_STALE_MS) {
    return [...series, [now, live] as [number, number]];
  }
  // Snapshot is recent but disagrees with the live balance (a just-landed tx the
  // snapshotter hasn't picked up). Correct the tail in place rather than appending
  // a near-duplicate timestamp, which would draw a vertical spike.
  const denom = Math.max(Math.abs(lastValue), Math.abs(live), 1);
  if (Math.abs(live - lastValue) / denom > LIVE_TAIL_EPSILON) {
    return [...series.slice(0, -1), [lastTs, live] as [number, number]];
  }
  return series;
});

// Throttle the displayed portfolio value. Live prices update the underlying value
// every few ms, which made the odometer churn constantly. Refresh the shown figure
// at most once every 30s — but immediately on currency/mode switch or when first ready.
const displayedPortfolioValue = ref(0);
let portfolioValueTimer: ReturnType<typeof setInterval> | null = null;
function syncDisplayedValue() { displayedPortfolioValue.value = activePortfolioValue.value; }
watch([selectedCurrency, portfolioMode, isReadyToRender], () => syncDisplayedValue(), { immediate: true });
// The 30s throttle keeps the figure stable against small live-price drift, but it
// must NOT freeze a stale *initial* snapshot: market token prices arrive a beat
// after mount, correcting the total from an ADA-only partial (non-native holdings
// priced at 0 until `allTokens` loads) up to the full holdings value. That is a
// large one-off jump, not churn — converge on it immediately. Small drift (< 2%)
// still waits for the timer so the odometer doesn't churn.
watch(activePortfolioValue, (next) => {
  const shown = displayedPortfolioValue.value;
  if (shown <= 0 || Math.abs(next - shown) / Math.abs(shown) > 0.02) {
    syncDisplayedValue();
  }
});
onMounted(() => { portfolioValueTimer = setInterval(syncDisplayedValue, 30_000); });
onBeforeUnmount(() => { if (portfolioValueTimer) clearInterval(portfolioValueTimer); });

const availableCurrencies = computed(() => {
  if (props.adaOnly) return [CurrencyType.ADA];
  const currencies: CurrencyType[] = [];

  if ((props.chartData && props.chartData.length > 0) || props.portfolioValueAda > 0) {
    currencies.push(CurrencyType.ADA);
  }
  if ((props.chartDataUsd && props.chartDataUsd.length > 0) || props.portfolioValueUsd > 0) {
    currencies.push(CurrencyType.USD);
  }
  if ((props.chartDataEur && props.chartDataEur.length > 0) || props.portfolioValueEur > 0) {
    currencies.push(CurrencyType.EUR);
  }

  if (currencies.length === 0 && props.progressiveLoading) {
    currencies.push(CurrencyType.ADA);
  }

  return currencies;
});

// --- Currency toggle ---

const toggleCurrency = (): void => {
  const availableCurrs = availableCurrencies.value;
  if (availableCurrs.length === 0) return;

  const currentIndex = availableCurrs.indexOf(selectedCurrency.value);
  const nextIndex = (currentIndex + 1) % availableCurrs.length;
  selectedCurrency.value = availableCurrs[nextIndex];
};

const selectCurrency = (currency: CurrencyType): void => {
  selectedCurrency.value = currency;
};

const convertStringToCurrencyType = (currencyString: string): CurrencyType | null => {
  switch (currencyString) {
    case 'ADA': return CurrencyType.ADA;
    case 'USD': return CurrencyType.USD;
    case 'EUR': return CurrencyType.EUR;
    default: return null;
  }
};

// --- Formatting ---

const formatPnl = (value: number): string => {
  if (Math.abs(value) >= 1e6) return (value / 1e6).toFixed(1) + 'M';
  if (Math.abs(value) >= 1e3) return (value / 1e3).toFixed(1) + 'K';
  return value.toFixed(2);
};

// --- Data transformation ---

/**
 * Transform raw [timestamp_ms, value][] to lightweight-charts format,
 * filtered by the selected timeframe.
 */
const transformData = (rawData: [number, number][]): AreaData<Time>[] => {
  if (!rawData || rawData.length === 0) return [];

  const cutoff = timeframeCutoffs[selectedTimeframe.value];

  // Parse and sort all valid points
  const allPoints: { ts: number; val: number }[] = [];
  for (const point of rawData) {
    if (!Array.isArray(point) || point.length < 2) continue;
    const [ts, val] = point;
    if (typeof ts !== 'number' || typeof val !== 'number' || isNaN(ts) || isNaN(val)) continue;
    allPoints.push({ ts, val });
  }
  allPoints.sort((a, b) => a.ts - b.ts);
  if (allPoints.length === 0) return [];

  // Cutoff is relative to the newest data point, not today
  const newestTs = allPoints[allPoints.length - 1].ts;
  const cutoffTime = cutoff ? newestTs - cutoff : 0;

  // Deduplicate by second-level timestamp (keep last value per second)
  const timeMap = new Map<number, number>();

  if (cutoffTime > 0) {
    // Find the last data point before the cutoff as the window-start anchor
    let anchorVal: number | null = null;
    for (const p of allPoints) {
      if (p.ts < cutoffTime) {
        anchorVal = p.val;
      } else {
        break;
      }
    }

    // Place anchor at the window edge so the chart starts there
    if (anchorVal !== null) {
      timeMap.set(Math.floor(cutoffTime / 1000), anchorVal);
    }

    // Include all actual data points within the window
    for (const p of allPoints) {
      if (p.ts < cutoffTime) continue;
      timeMap.set(Math.floor(p.ts / 1000), p.val);
    }

  } else {
    // No cutoff (shouldn't happen with current tabs) — show all data
    for (const p of allPoints) {
      timeMap.set(Math.floor(p.ts / 1000), p.val);
    }
  }

  // Convert to sorted array
  const result: AreaData<Time>[] = [];
  const sortedTimes = Array.from(timeMap.keys()).sort((a, b) => a - b);
  for (const time of sortedTimes) {
    result.push({ time: time as Time, value: timeMap.get(time)! });
  }

  return result;
};

// Trend direction is compared by caller via first/last value directly

// --- Chart initialization and update ---

const initChart = () => {
  if (!chartContainerRef.value) return;

  // Destroy existing chart
  destroyChart();

  const containerWidth = chartContainerRef.value.clientWidth || chartContainerRef.value.offsetWidth;
  const containerHeight = chartContainerRef.value.clientHeight || chartContainerRef.value.offsetHeight;

  if (containerWidth === 0 || containerHeight === 0) {
    // Retry after layout reflow
    initRetryTimer = setTimeout(() => initChart(), 100);
    return;
  }

  try {
    chart = createChart(chartContainerRef.value, {
      width: containerWidth,
      height: containerHeight,
      layout: {
        attributionLogo: false,
        background: {
          type: 'solid' as const,
          color: 'transparent',
        } as SolidColor,
        textColor: chartTheme.value.text,
        fontFamily: 'Inter Variable, Inter, sans-serif',
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { visible: false },
      },
      rightPriceScale: {
        visible: true,
        borderVisible: false,
        scaleMargins: { top: 0.25, bottom: 0.25 },
        entireTextOnly: false,
        ticksVisible: true,
        textColor: chartTheme.value.scaleText,
        minimumWidth: 60,
      },
      timeScale: {
        visible: true,
        borderVisible: false,
        fixLeftEdge: true,
        fixRightEdge: true,
      },
      crosshair: {
        mode: 1, // CrosshairMode.Magnet — snaps to nearest point but follows mouse smoothly
        vertLine: {
          color: chartTheme.value.crosshair,
          width: 1,
          style: 2, // LineStyle.Dashed
          labelVisible: false,
        },
        horzLine: {
          color: chartTheme.value.crosshair,
          width: 1,
          style: 2,
          labelVisible: true,
          labelBackgroundColor: chartTheme.value.labelBackground,
        },
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
    });

    if (!chart) return;

    // Create area series with theme colors
    areaSeries = chart.addSeries(AreaSeries, {
      lineColor: chartTheme.value.line,
      lineWidth: 2,
      lineType: 2, // Curved (spline interpolation)
      topColor: chartTheme.value.topFill,
      bottomColor: chartTheme.value.bottomFill,
      crosshairMarkerVisible: true,
      crosshairMarkerRadius: 4,
      crosshairMarkerBorderColor: '#ffffff', // theme-invariant: white ring that sets the crosshair dot off the accent line
      crosshairMarkerBorderWidth: 2,
      crosshairMarkerBackgroundColor: chartTheme.value.line,
      priceLineVisible: false,
      lastValueVisible: false,
      priceFormat: {
        type: 'custom',
        formatter: priceFormatter,
        minMove: 1,
      },
    });

    // Set up resize observer. A narrower chart keeps its bar spacing and left edge,
    // so without a refit the newest points (the live balance tail among them) slide
    // out of view and the price axis rescales to the older data (issue 1584). Refit
    // on a width change only: a height change keeps the user's zoom.
    if ('ResizeObserver' in window) {
      let lastWidth = containerWidth;
      resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const { width, height } = entry.contentRect;
          if (width > 0 && height > 0 && chart) {
            chart.applyOptions({ width, height });
            if (width !== lastWidth) {
              lastWidth = width;
              chart.timeScale().fitContent();
            }
          }
        }
      });
      resizeObserver.observe(chartContainerRef.value);
    }

    // Subscribe to crosshair move for tooltip — direct DOM for instant tracking
    chart.subscribeCrosshairMove((param: MouseEventParams<Time>) => {
      const el = tooltipRef.value;
      if (!el) return;

      if (!param.time || !param.seriesData || param.seriesData.size === 0) {
        el.style.display = 'none';
        return;
      }

      const data = param.seriesData.get(areaSeries);
      if (!data || !('value' in data) || typeof data.value !== 'number') {
        el.style.display = 'none';
        return;
      }

      // Format date
      const timestamp = typeof param.time === 'number' ? param.time * 1000 : 0;
      if (timestamp > 0) {
        const date = new Date(timestamp);
        const dateStr = date.toLocaleDateString(undefined, {
          month: 'short', day: 'numeric', year: 'numeric',
        }) + ' ' + date.toLocaleTimeString(undefined, {
          hour: '2-digit', minute: '2-digit',
        });
        el.children[0].textContent = dateStr;
      }

      // Format value
      const val = data.value as number;
      const formattedVal = val >= 1000
        ? val.toLocaleString(undefined, { maximumFractionDigits: 0 })
        : val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      el.children[1].textContent = hideBalances.value
        ? '••••••'
        : currentCurrencyConfig.value.symbol + formattedVal;

      // Position via transform3d (GPU composited, no layout thrash)
      if (param.point && chartContainerRef.value) {
        const chartArea = chartContainerRef.value.closest('.chart-area') as HTMLElement;
        if (chartArea) {
          const areaRect = chartArea.getBoundingClientRect();
          const containerRect = chartContainerRef.value.getBoundingClientRect();
          const x = param.point.x + (containerRect.left - areaRect.left);
          const y = param.point.y + (containerRect.top - areaRect.top);
          const tooltipWidth = 160;
          const tx = x + 12 + tooltipWidth > areaRect.width ? x - tooltipWidth - 12 : x + 12;
          const ty = Math.max(0, y - 20);
          el.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
        }
      }

      el.style.display = '';
    });

    // Populate with data
    updateChartData();

  } catch (error) {
    console.error('PortfolioChart: Failed to initialize chart:', error);
  }
};

/**
 * The value of the newest point drawn: the live tail (activeChartData), which follows the
 * portfolio value. Null while nothing is drawn.
 */
let drawnTailValue: number | null = null;
/** A tail this far (relative) from the drawn one redraws the chart; smaller drift waits. */
const TAIL_REDRAW_RATIO = 0.02;

const updateChartData = () => {
  if (!areaSeries || !chart) return;

  // Cancel any running animation
  if (animationFrameId !== null) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
  }

  const rawData = activeChartData.value;
  const chartData = transformData(rawData);

  if (chartData.length === 0) {
    drawnTailValue = null;
    areaSeries.setData([]);
    return;
  }
  drawnTailValue = chartData[chartData.length - 1].value;

  // Use theme-appropriate chart color
  areaSeries.applyOptions({
    lineColor: chartTheme.value.line,
    topColor: chartTheme.value.topFill,
    bottomColor: chartTheme.value.bottomFill,
    crosshairMarkerBackgroundColor: chartTheme.value.line,
  });

  areaSeries.setData(chartData);
  chart.timeScale().fitContent();
  chart.priceScale('right').applyOptions({ autoScale: true });
};

const destroyChart = () => {
  if (animationFrameId !== null) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
  }
  if (tooltipRef.value) tooltipRef.value.style.display = 'none';
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  if (chart) {
    try {
      chart.remove();
    } catch (e) {
      // Silent fail
    }
    chart = null;
    areaSeries = null;
    drawnTailValue = null;
  }
};

// --- Timeframe handling ---

// Map UI timeframe values to API timeframe strings
const uiToApiTimeframe: Record<string, string> = {
  DAY: '24h',
  WEEK: '7d',
  MONTH: '30d',
  QUARTER: '90d',
  YEAR: '1y',
};

const handleTimeframeClick = (tabItem: TimeframeTab) => {
  const apiTimeframe = uiToApiTimeframe[tabItem.value] || '1y';
  console.log(`📊 handleTimeframeClick: ${tabItem.value} → ${apiTimeframe}`);
  selectedTimeframe.value = tabItem.value;
  saveTimeframeSetting(tabItem.value);
  emit('timeframe-change', apiTimeframe);
};

// --- Watchers ---

// Watch for chart data changes (progressive loading and standard)
watch(
  () => [props.chartData, props.chartDataUsd, props.chartDataEur],
  () => {
    console.log(`📊 Chart data watcher fired: chartData=${props.chartData?.length}, usd=${props.chartDataUsd?.length}, eur=${props.chartDataEur?.length}`);
    // Progressive loading: switch to the first loaded currency if current has no data
    if (props.progressiveLoading) {
      const firstLoadedString = props.firstLoadedCurrency;
      const firstLoaded = firstLoadedString ? convertStringToCurrencyType(firstLoadedString) : null;
      const currentData = activeChartData.value;

      if (firstLoaded && (!currentData || currentData.length === 0)) {
        selectCurrency(firstLoaded);
      }
    }

    if (hasAnyChartData.value) {
      if (chart && areaSeries) {
        try {
          updateChartData();
        } catch (error) {
          console.error('PortfolioChart: Failed to update chart data:', error);
        }
      } else {
        // Chart not initialized yet, try now
        nextTick(() => initChart());
      }
    }
  },
  { deep: true, immediate: true }
);

// Watch currency changes
watch(selectedCurrency, () => {
  try {
    updateChartData();
  } catch (error) {
    console.error('PortfolioChart: Failed to update chart on currency change:', error);
  }
});

// Watch timeframe changes — re-filter displayed data to match the selected window
watch(selectedTimeframe, () => {
  try {
    updateChartData();
  } catch (error) {
    console.error('PortfolioChart: Failed to update chart on timeframe change:', error);
  }
});

// The live tail follows the portfolio value, which jumps once when the token prices arrive:
// before them it is the ADA-only part. A history that arrived first was drawn ending on that
// part (a cliff at the right edge, the price axis stretched down to it) and stayed so until a
// timeframe or currency was picked. Redraw on a jump; small drift waits for the next redraw, so
// the chart is not re-fitted on every price poll.
watch(activeChartData, (series) => {
  if (!chart || !areaSeries || drawnTailValue === null || series.length === 0) return;
  const tail = series[series.length - 1][1];
  const scale = Math.max(Math.abs(drawnTailValue), Math.abs(tail), 1);
  if (Math.abs(tail - drawnTailValue) / scale <= TAIL_REDRAW_RATIO) return;
  try {
    updateChartData();
  } catch (error) {
    console.error('PortfolioChart: Failed to update chart on a new portfolio value:', error);
  }
});

// Watch wallet changes
watch(
  loggedWallet,
  (newWallet, oldWallet) => {
    if (newWallet?.baseAddress !== oldWallet?.baseAddress) {
      // Reload preferences for new wallet
      portfolioMode.value = loadPortfolioMode();
      selectedTimeframe.value = loadTimeframeSetting();

      if (hasAnyChartData.value) {
        nextTick(() => {
          try {
            if (chart) {
              updateChartData();
            } else {
              initChart();
            }
          } catch (error) {
            console.error('PortfolioChart: Failed to update chart on wallet change:', error);
          }
        });
      }
    }
  },
  { deep: false }
);

// Watch loading state (non-progressive mode)
watch(
  () => props.loading,
  (newVal, oldVal) => {
    if (props.progressiveLoading) return;

    if (oldVal && !newVal && hasAnyChartData.value) {
      nextTick(() => {
        try {
          if (!chart) {
            initChart();
          } else {
            updateChartData();
          }
        } catch (error) {
          console.error('PortfolioChart: Failed to update chart on loading change:', error);
        }
      });
    }
  }
);

// Watch isReadyToRender to initialize chart when component becomes visible
watch(isReadyToRender, (ready) => {
  if (ready && !chart) {
    nextTick(() => {
      // Small delay to ensure DOM is updated
      setTimeout(() => initChart(), 50);
    });
  }
});

// A theme flip (or chain switch) re-colors the drawn chart without a reload.
watch(chartTheme, (p) => {
  if (!chart || !areaSeries) return;
  chart.applyOptions({
    layout: { textColor: p.text },
    rightPriceScale: { textColor: p.scaleText },
    crosshair: {
      vertLine: { color: p.crosshair },
      horzLine: { color: p.crosshair, labelBackgroundColor: p.labelBackground },
    },
  });
  areaSeries.applyOptions({
    lineColor: p.line,
    topColor: p.topFill,
    bottomColor: p.bottomFill,
    crosshairMarkerBackgroundColor: p.line,
  });
});

// Watch hideBalances — re-apply price formatter and crosshair label visibility
watch(hideBalances, () => {
  if (areaSeries && chart) {
    areaSeries.applyOptions({
      priceFormat: {
        type: 'custom',
        formatter: priceFormatter,
        minMove: 1,
      },
    });
    // Also hide crosshair price label when balances hidden
    chart.applyOptions({
      crosshair: {
        horzLine: {
          labelVisible: !hideBalances.value,
        },
      },
    });
  }
});

// --- Lifecycle ---

onMounted(() => {
  // Restore persisted timeframe
  const savedTimeframe = loadTimeframeSetting();
  selectedTimeframe.value = savedTimeframe;

  // Progressive loading: initialize if data already available
  if (props.progressiveLoading && hasAnyChartData.value) {
    const firstLoadedString = props.firstLoadedCurrency;
    const firstLoaded = firstLoadedString
      ? convertStringToCurrencyType(firstLoadedString)
      : firstAvailableCurrency.value;

    if (firstLoaded) {
      selectCurrency(firstLoaded);
    }

    nextTick(() => {
      setTimeout(() => initChart(), 50);
    });
  } else if (!props.loading && hasAnyChartData.value) {
    nextTick(() => {
      setTimeout(() => initChart(), 100);
    });
  }
});

onBeforeUnmount(() => {
  if (initRetryTimer) { clearTimeout(initRetryTimer); initRetryTimer = null; }
  destroyChart();
});
</script>

<style scoped>
/* ── Split Layout ─────────────────────────────────────────────────────────────── */

.portfolio-split-root {
  display: flex;
  /* Match the dashboard's inter-card rhythm: the metrics panel, the chart and
     the recent-tx card are three separate bordered cards, so the metrics<->chart
     gap must equal the chart<->recent-tx gap (two pa-2 cols = 16px). */
  gap: var(--g-s-4);
  height: 100%;
}

/* ── Metrics Panel (Left 30%) ─────────────────────────────────────────────────── */

/* Surface comes from the shared .glass-panel material (this panel was the
   recipe's origin); only layout here. */
.portfolio-metrics-panel {
  flex: 0 0 30%;
  min-width: 0;
  padding: 6px 10px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.metrics-inner {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.metrics-header-row {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 2px;
}

/* Section label on the type-ramp label tier (11px, tracked caps, muted). */
.portfolio-label {
  font-size: 11px;
  font-weight: 550;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--g-text-3);
}

/* Hero balance: the display-tier number, tabular so digits align as the
   odometer ticks. Clamps down in the narrow metrics panel (28px floor) and
   reaches the 36px dashboard hero size on wide viewports. */
.portfolio-amount {
  font-size: clamp(28px, 2.5vw, 36px);
  font-weight: 620;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--g-text-1);
  display: inline-flex;
  align-items: baseline;
  gap: 0.1em;
  transition: opacity var(--g-dur-base) ease;
  margin-bottom: 4px;
}

.portfolio-amount.clickable {
  cursor: pointer;
}

.portfolio-amount.clickable:hover {
  opacity: 0.8;
}

.portfolio-amount-placeholder {
  opacity: 0.3;
}

.portfolio-amount-masked {
  font-size: inherit;
  letter-spacing: 2px;
  opacity: 0.5;
}

.portfolio-amount-visible {
  display: inline;
}

/* Balance fade transition */
.balance-fade-enter-active,
.balance-fade-leave-active {
  transition: opacity var(--g-dur-base) ease, filter var(--g-dur-base) ease;
}

.balance-fade-enter-from,
.balance-fade-leave-to {
  opacity: 0;
  filter: blur(4px);
}

.currency-symbol {
  font-weight: 600;
  margin-right: 0.1em;
  line-height: 1;
  display: inline-block;
}

.address-section {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 2px;
}

/* P&L items stacked vertically */
.pnl-column {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pnl-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.pnl-label {
  font-size: 11px;
  color: var(--g-text-a45);
  white-space: nowrap;
}

.pnl-value {
  font-family: 'Roboto Mono', monospace;
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}

.pnl-skeleton {
  display: inline-block;
  width: 60px;
  height: 14px;
  border-radius: 4px;
  background: linear-gradient(90deg, var(--g-tint-06) 25%, var(--g-tint-12) 50%, var(--g-tint-06) 75%);
  background-size: 200% 100%;
  animation: pnlShimmer 1.5s infinite;
}

@keyframes pnlShimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

.mode-segmented-toggle {
  display: flex;
  align-items: center;
  gap: 2px;
  background: var(--g-tint-06);
  border-radius: 8px;
  padding: 2px;
}

.mode-segment {
  border: none;
  background: transparent;
  color: var(--g-text-a50);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.02em;
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
  transition: color var(--g-dur-base) ease, background-color var(--g-dur-base) ease;
  line-height: 1.2;
  outline: none;
  white-space: nowrap;
}

.mode-segment:hover {
  color: var(--g-text-a80);
  background: var(--g-tint-06);
}

.mode-segment.active {
  color: var(--g-text-0);
  background: var(--g-tint-12);
}

/* ── Chart Panel (Right 70%) ──────────────────────────────────────────────────── */

/* Surface from the shared .glass-panel material; only layout here. */
.portfolio-chart-panel {
  flex: 1 1 0%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}

.chart-controls-bar {
  display: flex;
  align-items: center;
  padding: 6px 10px;
  gap: 6px;
  z-index: 10;
  flex-shrink: 0;
}

/* Timeframe Pills */
.timeframe-pills {
  display: flex;
  align-items: center;
  gap: 2px;
  background: var(--g-tint-06);
  border-radius: 8px;
  padding: 2px;
}

.timeframe-pill {
  border: none;
  background: transparent;
  color: var(--g-text-a50);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.02em;
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
  transition: color var(--g-dur-base) ease, background-color var(--g-dur-base) ease;
  line-height: 1.2;
  outline: none;
  white-space: nowrap;
}

.timeframe-pill:hover {
  color: var(--g-text-a80);
  background: var(--g-tint-06);
}

.timeframe-pill.active {
  color: var(--g-text-0);
  background: var(--g-tint-12);
}

/* Chart area fills remaining space */
.chart-area {
  flex: 1;
  position: relative;
  min-height: 80px;
}

.lw-chart-container {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  width: 100%;
  height: 100%;
  pointer-events: auto;
  animation: chartFadeIn 0.4s ease-out;
}

@keyframes chartFadeIn {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}

/* Loading State */
.loading-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  position: absolute;
  inset: 0;
}

.loading-text {
  font-size: 12px;
  font-weight: 500;
  color: var(--g-text-a50);
  animation: pulse 1.5s ease-in-out infinite;
}

@keyframes pulse {
  0%, 100% { opacity: 0.5; }
  50% { opacity: 1; }
}

.empty-state {
  display: flex;
  align-items: center;
  justify-content: center;
  position: absolute;
  inset: 0;
}

/* Crosshair Tooltip */
.chart-tooltip {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 20;
  background: var(--g-chart-tip);
  border: 1px solid var(--g-tint-08);
  border-radius: 8px;
  padding: 8px 12px;
  pointer-events: none;
  white-space: nowrap;
  backdrop-filter: blur(12px);
  box-shadow: 0 4px 12px var(--g-drop-30);
  will-change: transform;
}

.tooltip-date {
  font-size: 10px;
  color: var(--g-text-a45);
  margin-bottom: 3px;
  letter-spacing: 0.02em;
}

.tooltip-value {
  font-size: 14px;
  font-weight: 600;
  color: var(--g-text-0);
  font-variant-numeric: tabular-nums;
}

/* Refresh animation */
.rotating {
  animation: rotate 1s linear infinite;
}

@keyframes rotate {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

/* ── Responsive ───────────────────────────────────────────────────────────────── */

@media (max-width: 768px) {
  .portfolio-split-root {
    flex-direction: column;
    height: auto;
    min-height: auto;
  }

  .portfolio-metrics-panel {
    flex: none;
  }

  .portfolio-chart-panel {
    flex: none;
    height: 180px;
  }

  .portfolio-amount {
    font-size: 1.25rem;
  }
}

@media (max-width: 480px) {
  .portfolio-amount {
    font-size: 1.125rem;
  }

  .timeframe-pill {
    padding: 3px 7px;
    font-size: 9px;
  }
}
</style>
