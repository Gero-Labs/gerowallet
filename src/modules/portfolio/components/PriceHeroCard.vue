<template>
  <!-- A coin's price hero: name, live price and 24h delta over an accent area
       chart with range pills. Shared glass-panel material (user request
       2026-07-15), surface styling owned by liquid-glass.css. A plain div, not
       v-card, so no Vuetify cascade fight. Wrapped by AdaPriceHeroCard and
       BitcoinPriceChart, which supply the price and the candles. -->
  <div class="fill-height d-flex flex-column glass-panel ada-hero">
    <div class="ada-hero__header">
      <div>
        <span class="t-heading">{{ name }}</span>
        <span class="ada-hero__ticker g-mono">{{ ticker }}</span>
      </div>
      <div class="ada-hero__pricing g-num">
        <span class="ada-hero__price">{{ priceLabel }}</span>
        <span v-if="changeLabel" :class="['ada-hero__delta', deltaClass]">
          {{ changeLabel }}
        </span>
      </div>
    </div>

    <slot name="stats" />

    <div class="ada-hero__chart-wrap flex-grow-1" :style="chartMinHeight ? { minHeight: chartMinHeight } : undefined">
      <div ref="chartEl" class="ada-hero__chart"></div>
      <!-- Crosshair tooltip: direct DOM writes from subscribeCrosshairMove for
           zero-lag tracking (same pattern as PortfolioChart). -->
      <div ref="tooltipEl" class="ada-hero__tooltip" style="display: none;">
        <div class="ada-hero__tooltip-date g-mono"></div>
        <div class="ada-hero__tooltip-value g-num"></div>
      </div>
      <div v-if="noData" class="ada-hero__no-data t-caption">{{ $t('market.noChartData') }}</div>
    </div>

    <div class="ada-hero__ranges">
      <button
        v-for="r in PRICE_RANGES"
        :key="r.key"
        type="button"
        :class="['ada-hero__range', 'g-mono', { 'ada-hero__range--active': r.key === activeRange }]"
        @click="setRange(r.key)"
      >
        {{ r.label }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, toRefs, watch } from 'vue';
import { createChart, AreaSeries } from 'lightweight-charts';
import type { IChartApi, ISeriesApi, AreaData, Time, SolidColor, MouseEventParams } from 'lightweight-charts';
import { walletStore } from '@/stores/walletStore';
import { chartPaletteFor } from '@/config/themes';
import { resolvedTheme } from '@/shared/appearance/useAppearance';
import { formatPrice, formatSignedChange } from '@/shared/utils/format';
import { PRICE_RANGES, type PricePointsLoader, type PriceRangeKey } from './priceHero';

const props = withDefaults(defineProps<{
  name: string;
  ticker: string;
  price: number | null;
  /** 24h change in percent; null hides the delta. */
  change?: number | null;
  loadPoints: PricePointsLoader;
  /** Formats the header price and the tooltip value. */
  formatValue?: (value: number) => string;
  /** The price scale's label precision. */
  pricePrecision?: number;
  /** A floor for the chart when the card has no definite height to fill. */
  chartMinHeight?: string;
}>(), {
  change: null,
  formatValue: formatPrice,
  pricePrecision: 4,
  chartMinHeight: '',
});

const { loggedWallet } = toRefs(walletStore);

// ── Price header ──────────────────────────────────────────────────────────────

const priceLabel = computed(() => (props.price != null ? props.formatValue(props.price) : '—'));
const changeLabel = computed(() => (props.change != null ? formatSignedChange(props.change) : ''));
const deltaClass = computed(() => {
  if (!props.change) return '';
  return props.change > 0 ? 'delta-up' : 'delta-down';
});

// ── Range pills ───────────────────────────────────────────────────────────────
// Each loader returns its full lookback window; the card slices to the range.

const activeRange = ref<PriceRangeKey>('7d');
const noData = ref(false);

function setRange(key: PriceRangeKey) {
  if (key === activeRange.value) return;
  activeRange.value = key;
  loadRange();
}

// ── Chart ─────────────────────────────────────────────────────────────────────

const chartEl = ref<HTMLElement | null>(null);
const tooltipEl = ref<HTMLElement | null>(null);
let chart: IChartApi | null = null;
let series: ISeriesApi<'Area'> | null = null;
let resizeObserver: ResizeObserver | null = null;
let initRetryTimer: ReturnType<typeof setTimeout> | null = null;
let requestId = 0;
// Latest fetched series, buffered so data that arrives while initChart is
// still retrying (zero-size mount) isn't lost.
let lastPoints: AreaData<Time>[] | null = null;

// Follows the chain accent and the appearance (light draws ink, not white).
const chartTheme = computed(() => chartPaletteFor(loggedWallet.value?.chain, resolvedTheme.value));

// A theme flip or chain switch re-colors the drawn chart without a reload.
watch(chartTheme, (p) => {
  if (!chart || !series) return;
  chart.applyOptions({
    layout: { textColor: p.scaleText },
    rightPriceScale: { textColor: p.scaleText },
    crosshair: { vertLine: { color: p.crosshair }, horzLine: { color: p.crosshair } },
  });
  series.applyOptions({ lineColor: p.line, topColor: p.topFill, bottomColor: p.bottomFill });
});

function initChart() {
  if (!chartEl.value || chart) return;
  const width = chartEl.value.clientWidth;
  const height = chartEl.value.clientHeight;
  if (!width || !height) {
    // Mounted before layout settled — retry, same pattern as PortfolioChart.
    initRetryTimer = setTimeout(() => initChart(), 100);
    return;
  }

  chart = createChart(chartEl.value, {
    width,
    height,
    layout: {
      attributionLogo: false,
      background: { type: 'solid' as const, color: 'transparent' } as SolidColor,
      textColor: chartTheme.value.scaleText,
      fontFamily: 'Inter Variable, Inter, sans-serif',
    },
    grid: { vertLines: { visible: false }, horzLines: { visible: false } },
    rightPriceScale: {
      visible: true,
      borderVisible: false,
      scaleMargins: { top: 0.15, bottom: 0.05 },
      textColor: chartTheme.value.scaleText,
    },
    timeScale: { visible: false, fixLeftEdge: true, fixRightEdge: true },
    crosshair: {
      mode: 1,
      vertLine: { color: chartTheme.value.crosshair, width: 1, style: 2, labelVisible: false },
      horzLine: { color: chartTheme.value.crosshair, width: 1, style: 2, labelVisible: false },
    },
    handleScroll: false,
    handleScale: false,
  });

  series = chart.addSeries(AreaSeries, {
    lineColor: chartTheme.value.line,
    lineWidth: 2,
    lineType: 2,
    topColor: chartTheme.value.topFill,
    bottomColor: chartTheme.value.bottomFill,
    crosshairMarkerVisible: true,
    crosshairMarkerRadius: 4,
    priceLineVisible: false,
    lastValueVisible: false,
    priceFormat: { type: 'price', precision: props.pricePrecision, minMove: Math.pow(10, -props.pricePrecision) },
  });

  resizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const { width: w, height: h } = entry.contentRect;
      if (w > 0 && h > 0 && chart) chart.applyOptions({ width: w, height: h });
    }
  });
  resizeObserver.observe(chartEl.value);

  chart.subscribeCrosshairMove((param: MouseEventParams<Time>) => {
    const el = tooltipEl.value;
    if (!el || !series) return;

    if (!param.point || !param.time || !param.seriesData || param.seriesData.size === 0) {
      el.style.display = 'none';
      return;
    }

    const data = param.seriesData.get(series) as AreaData<Time> | undefined;
    if (!data || data.value === undefined) {
      el.style.display = 'none';
      return;
    }

    const timestamp = typeof param.time === 'number' ? param.time * 1000 : 0;
    if (timestamp > 0) {
      const date = new Date(timestamp);
      el.children[0].textContent = date.toLocaleDateString(undefined, {
        month: 'short', day: 'numeric', year: 'numeric',
      }) + ' ' + date.toLocaleTimeString(undefined, {
        hour: '2-digit', minute: '2-digit',
      });
    }
    el.children[1].textContent = props.formatValue(data.value as number);

    // Position via transform (GPU composited); flip sides near the right edge.
    const wrap = chartEl.value;
    if (wrap) {
      const tooltipWidth = 132;
      const tx = param.point.x + 14 + tooltipWidth > wrap.clientWidth
        ? param.point.x - tooltipWidth - 14
        : param.point.x + 14;
      const ty = Math.max(0, Math.min(param.point.y - 20, wrap.clientHeight - 44));
      el.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
      el.style.display = 'block';
    }
  });

  // Apply data that landed while init was still waiting on layout.
  if (lastPoints && series) {
    series.setData(lastPoints);
    chart.timeScale().fitContent();
  }
}

async function loadRange() {
  const range = PRICE_RANGES.find(r => r.key === activeRange.value);
  if (!range) return;
  const id = ++requestId;
  try {
    const candles = await props.loadPoints(range);
    if (id !== requestId) return; // stale response — a newer range is loading
    const cutoff = Math.floor(Date.now() / 1000) - range.windowSec;
    const points: AreaData<Time>[] = candles
      .filter(c => c.time >= cutoff && c.close != null)
      .map(c => ({ time: c.time as Time, value: c.close as number }));
    noData.value = points.length === 0;
    lastPoints = points;
    if (series) {
      series.setData(points);
      chart?.timeScale().fitContent();
    }
  } catch {
    if (id === requestId) noData.value = true;
  }
}

onMounted(() => {
  initChart();
  loadRange();
});

onBeforeUnmount(() => {
  if (initRetryTimer) clearTimeout(initRetryTimer);
  initRetryTimer = null;
  resizeObserver?.disconnect();
  resizeObserver = null;
  chart?.remove();
  chart = null;
  series = null;
});
</script>

<style scoped>
/* Surface (background/border/radius) comes from the shared .glass-panel
   material; only layout lives here. */
.ada-hero {
  padding: var(--g-s-3) var(--g-s-4);
}

.ada-hero__header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--g-s-3);
}

.ada-hero__ticker {
  font-size: 12px;
  color: var(--g-text-3);
  margin-left: 8px;
}

.ada-hero__pricing {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.ada-hero__price {
  font-size: 20px;
  font-weight: 600;
  color: var(--g-text-1);
}

.ada-hero__delta {
  font-size: 13px;
}

.ada-hero__chart-wrap {
  position: relative;
  min-height: 0;
  margin-top: var(--g-s-2);
}

.ada-hero__chart {
  position: absolute;
  inset: 0;
}

.ada-hero__no-data {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.ada-hero__tooltip {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 2;
  pointer-events: none;
  padding: 6px 10px;
  background: var(--g-overlay);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-control);
  white-space: nowrap;
}

.ada-hero__tooltip-date {
  font-size: 10px;
  color: var(--g-text-3);
}

.ada-hero__tooltip-value {
  font-size: 13px;
  font-weight: 600;
  color: var(--g-text-1);
}

.ada-hero__ranges {
  display: flex;
  gap: var(--g-s-1);
  margin-top: var(--g-s-2);
}

.ada-hero__range {
  appearance: none;
  background: none;
  border: none;
  font-family: var(--g-font-mono);
  font-size: 11px;
  padding: 2px 8px;
  border-radius: var(--g-r-chip);
  color: var(--g-text-3);
  cursor: pointer;
  transition: color var(--g-dur-fast) var(--g-ease), background var(--g-dur-fast) var(--g-ease);
}

.ada-hero__range:hover { color: var(--g-text-1); }

.ada-hero__range--active {
  color: var(--g-accent);
  background: color-mix(in srgb, var(--g-accent) 12%, transparent);
}
</style>
