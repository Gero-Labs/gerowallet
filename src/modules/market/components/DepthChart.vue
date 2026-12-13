<template>
  <div class="depth-chart-container">
    <!-- The AMM / Orders source toggle lives in TokenDepthPanel, above the chart. -->
    <div class="mb-2">
      <span class="text-caption text--secondary">{{ $t('market.depthChart') }}</span>
    </div>
    <div v-if="loading" class="d-flex justify-center py-6">
      <v-progress-circular indeterminate size="24" color="primary" />
    </div>
    <div v-else-if="!orderBook" class="text-center py-6 text--secondary text-caption">
      <v-icon size="small" class="mb-1" style="opacity: 0.3">mdi-chart-areaspline</v-icon>
      <div>{{ $t('market.noDepthData') }}</div>
    </div>
    <div v-else ref="chartEl" class="depth-area" style="height: 180px"></div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, onBeforeUnmount, nextTick } from 'vue';
import { createChart, AreaSeries, type IChartApi, type ISeriesApi, type SolidColor, type UTCTimestamp } from 'lightweight-charts';
import type { OrderBook } from '@/api/market-api';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { depthSeriesColors } from '@/modules/market/utils/depthChartColors';
import { formatCompact } from '@/shared/utils/format';
import { resolvedTheme } from '@/shared/appearance/useAppearance';

const { currencySymbol } = useNativeCurrency();

const LOVELACE = 1_000_000;

// The book (pool and source) is loaded once for the Depth tab (useTokenOrderBook) and shared
// with the table; TokenDepthPanel holds the one source toggle.
const props = defineProps<{
  orderBook: OrderBook | null;
  loading: boolean;
}>();

const chartEl = ref<HTMLElement>();
let chart: IChartApi | null = null;
let bidSeries: ISeriesApi<'Area'> | null = null;
let askSeries: ISeriesApi<'Area'> | null = null;

function removeChart() {
  if (chart) { try { chart.remove(); } catch { /* already gone */ } chart = null; }
  bidSeries = null;
  askSeries = null;
}

async function onBook(book: OrderBook | null) {
  if (!book) { removeChart(); return; }
  await nextTick();
  // Double-RAF ensures the DOM is fully laid out after v-if tab switch
  requestAnimationFrame(() => {
    requestAnimationFrame(() => renderChart());
  });
}

// Axis text, grid and scale border: the dark values the chart always had, the
// same light values as the shared TradingViewChart.
function chartChrome() {
  const dark = resolvedTheme.value === 'dark';
  return {
    layout: { textColor: dark ? '#D1D4DC' : '#3C4955' },
    grid: { horzLines: { color: dark ? 'rgba(197,203,206,0.07)' : 'rgba(197, 203, 206, 0.5)' } },
    rightPriceScale: { borderColor: dark ? 'rgba(197,203,206,0.2)' : 'rgba(197, 203, 206, 0.8)' },
  };
}

function renderChart() {
  if (!chartEl.value || !props.orderBook) return;

  const width = chartEl.value.clientWidth;
  if (width <= 0) return;

  removeChart();

  const ob = props.orderBook;

  // Bids: sort ascending by price (left = lowest bid, right = market price)
  // Cumulate from outside in: lowest price has the largest cumulative depth
  const bids = [...ob.bids].sort((a, b) => a.price - b.price);
  const asks = [...ob.asks].sort((a, b) => a.price - b.price);

  // lightweight-charts "time" axis needs unique integers.
  // Prices can be tiny (e.g. 0.003224 for GERO) — Math.round would collapse them all to 0.
  // Find scale factor that maps the smallest price difference to at least 1.
  const allPrices = [...bids.map(b => b.price), ...asks.map(a => a.price)].sort((a, b) => a - b);
  let minGap = Infinity;
  for (let i = 1; i < allPrices.length; i++) {
    const gap = allPrices[i] - allPrices[i - 1];
    if (gap > 0 && gap < minGap) minGap = gap;
  }
  // Scale so the smallest gap maps to 1; fallback for single-level books
  const priceScale = minGap > 0 && isFinite(minGap) ? Math.ceil(1 / minGap) : 1;

  // Build cumulative bid depth (from outside in)
  // At the lowest bid price, cumulative = total of all bids
  // At the highest bid price (near market), cumulative = just that level
  const totalBidSize = bids.reduce((s, b) => s + b.size, 0);
  let runningBid = totalBidSize;
  const bidData = bids.map(b => {
    const val = runningBid / LOVELACE; // Convert lovelace → ADA
    runningBid -= b.size;
    return { time: Math.round(b.price * priceScale) as UTCTimestamp, value: val };
  });

  // Build cumulative ask depth (from inside out)
  // At the lowest ask price (near market), cumulative = just that level
  // At the highest ask price, cumulative = total of all asks
  let cumAsk = 0;
  const askData = asks.map(a => {
    cumAsk += a.size;
    return { time: Math.round(a.price * priceScale) as UTCTimestamp, value: cumAsk / LOVELACE };
  });

  chart = createChart(chartEl.value, {
    width,
    height: 180,
    layout: {
      attributionLogo: false,
      background: { type: 'solid', color: 'transparent' } as SolidColor,
      textColor: chartChrome().layout.textColor,
    },
    grid: { vertLines: { visible: false }, horzLines: chartChrome().grid.horzLines },
    rightPriceScale: chartChrome().rightPriceScale,
    timeScale: { visible: false },
    crosshair: { mode: 0 },
    localization: {
      priceFormatter: (price: number) => formatCompact(price) + ' ' + currencySymbol.value,
    },
  });

  // Bids and asks in the theme's tokens (the dark values are the colours this chart always drew).
  const colors = depthSeriesColors();
  bidSeries = chart.addSeries(AreaSeries, {
    ...colors.bid,
    lineWidth: 2,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
  });

  askSeries = chart.addSeries(AreaSeries, {
    ...colors.ask,
    lineWidth: 2,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
  });

  if (bidData.length) bidSeries.setData(bidData);
  if (askData.length) askSeries.setData(askData);
  chart.timeScale().fitContent();
}

watch(() => props.orderBook, book => { void onBook(book); }, { immediate: true });
// A theme flip re-colours the drawn chart in place: axes and grid, then both series.
watch(resolvedTheme, () => {
  if (!chart) return;
  chart.applyOptions(chartChrome());
  const colors = depthSeriesColors();
  bidSeries?.applyOptions(colors.bid);
  askSeries?.applyOptions(colors.ask);
});

// Re-render chart when container becomes visible / resizes (tab switch)
let resizeObserver: ResizeObserver | null = null;

watch(chartEl, (el) => {
  if (resizeObserver) resizeObserver.disconnect();
  if (el) {
    resizeObserver = new ResizeObserver(() => {
      if (el.clientWidth > 0 && props.orderBook && !chart) {
        renderChart();
      }
    });
    resizeObserver.observe(el);
  }
});

onBeforeUnmount(() => {
  removeChart();
  if (resizeObserver) resizeObserver.disconnect();
});
</script>

<style scoped>
.depth-chart-container {
  border: 1px solid var(--g-tint-06);
  border-radius: 8px;
  padding: 12px;
}
.depth-area { border-radius: 6px; overflow: hidden; }
</style>
