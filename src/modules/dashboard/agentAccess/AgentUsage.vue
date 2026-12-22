<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  AreaSeries,
  ColorType,
  createChart,
  type AutoscaleInfo,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import { resolvedTheme } from '@/shared/appearance/useAppearance';
import { chartPaletteFor } from '@/config/themes';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import {
  summarize,
  periods,
  retention,
  type Period,
  type Assistant,
  type LogItem,
  type Result,
  type Filters,
} from './agentUsage';

const { t } = useTranslation();
const locale = computed(() => getLocaleCode(i18n.locale));
const props = defineProps<{ log: LogItem[]; apps: Assistant[]; now: number; hidden: boolean }>();
const emit = defineEmits<{ inspect: [filters: Filters] }>();
const period = defineModel<Period>('period', { required: true });
const app = defineModel<string>('app', { required: true });
const byTool = ref(false);
const selectedApp = computed(() => props.apps.find(a => a.id === app.value));
const stats = computed(() => summarize(props.log, period.value, props.now));
function inspect(result: Result | '' = '', tool = '') {
  emit('inspect', { app: app.value, result, tool, period: period.value });
}
const metrics = computed(
  () =>
    [
      {
        name: t('agentWallet.successRate'),
        value:
          stats.value.success === null
            ? '—'
            : stats.value.success.toLocaleString(locale.value, { style: 'percent', maximumFractionDigits: 1 }),
        filter: 'success',
        icon: 'mdi-check-circle-outline',
        color: 'var(--g-success)',
      },
      {
        name: t('agentWallet.blockedCalls'),
        value: stats.value.blocked,
        filter: 'blocked',
        icon: 'mdi-shield-lock-outline',
        color: 'var(--g-warning)',
      },
      {
        name: t('agentWallet.errors'),
        value: stats.value.errors,
        filter: 'error',
        icon: 'mdi-alert-circle-outline',
        color: 'var(--g-text-2)',
      },
    ] as const
);
const host = ref<HTMLDivElement>();
let chart: IChartApi | undefined;
let series: ISeriesApi<'Area'> | undefined;
const tip = ref('');
const theme = computed(() => chartPaletteFor('cardano', resolvedTheme.value));
const seriesOptions = () => ({
  lineColor: theme.value.line,
  topColor: theme.value.topFill,
  bottomColor: theme.value.bottomFill,
});
const stamp = (time: number) =>
  new Date(time * 1000).toLocaleString(locale.value, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
function update() {
  if (!chart || !series) return;
  const bins = stats.value.bins;
  const daily = stats.value.span >= 86400000;
  tip.value = '';
  chart.applyOptions({
    timeScale: {
      timeVisible: !daily,
      secondsVisible: false,
      tickMarkFormatter: (time: UTCTimestamp) => {
        const date = new Date(time * 1000);
        return period.value === '24H'
          ? date.toLocaleTimeString(locale.value, { hour: 'numeric' })
          : date.toLocaleDateString(locale.value, { month: 'short', day: 'numeric' });
      },
    },
    layout: { textColor: theme.value.text },
    rightPriceScale: { textColor: theme.value.scaleText },
  });
  series.applyOptions(seriesOptions());
  series.setData(bins.map(bin => ({ time: Math.floor(bin.at / 1000) as UTCTimestamp, value: bin.calls })));
  chart.timeScale().fitContent();
}
onMounted(() => {
  if (!host.value) return;
  const color = theme.value;
  chart = createChart(host.value, {
    autoSize: true,
    handleScale: false,
    handleScroll: false,
    layout: {
      attributionLogo: false,
      background: { type: ColorType.Solid, color: 'transparent' },
      textColor: color.text,
      fontFamily: 'Inter Variable, Inter, sans-serif',
      fontSize: 11,
    },
    grid: { vertLines: { visible: false }, horzLines: { visible: false } },
    rightPriceScale: {
      visible: true,
      borderVisible: false,
      scaleMargins: { top: 0.15, bottom: 0.09 },
      minimumWidth: 38,
      ticksVisible: true,
    },
    timeScale: {
      visible: true,
      borderVisible: false,
      fixLeftEdge: true,
      fixRightEdge: true,
      barSpacing: 6,
      minBarSpacing: 1,
    },
    crosshair: {
      mode: 1,
      vertLine: { color: color.crosshair, style: 2, labelVisible: false },
      horzLine: { visible: false, labelVisible: false },
    },
    localization: { locale: locale.value, timeFormatter: (time: number) => stamp(time) },
  });
  series = chart.addSeries(AreaSeries, {
    ...seriesOptions(),
    lineWidth: 2,
    priceLineVisible: false,
    lastValueVisible: false,
    priceFormat: { type: 'price', precision: 0, minMove: 1 },
    autoscaleInfoProvider: (base: () => AutoscaleInfo | null) => {
      const info = base();
      if (info?.priceRange) info.priceRange.minValue = 0;
      return info;
    },
  });
  chart.subscribeCrosshairMove(e => {
    const data = series && e.seriesData.get(series);
    tip.value =
      e.time && data && 'value' in data
        ? stamp(+e.time) + ' · ' + t('agentWallet.callCount', { count: data.value })
        : '';
  });
  update();
});
// Polls update relative times, but leave the pointer and chart alone if the buckets did not change.
const seriesKey = computed(() =>
  [period.value, app.value, Math.floor(props.now / 60000), ...stats.value.bins.map(b => b.calls)].join(':')
);
watch([seriesKey, theme, byTool, locale, () => props.hidden], update, { flush: 'post' });
onBeforeUnmount(() => chart?.remove());
</script>
<template>
  <div class="portfolio-split-root usage">
    <section class="glass-panel portfolio-metrics-panel">
      <div class="metrics-inner">
        <div class="metrics-header-row">
          <h2 class="t-label">{{ t('agentWallet.calls') }}</h2>
          <InfoTooltip open-on-tap :label="t('agentWallet.calls')" :text="t('agentWallet.retention', retention)" />
        </div>
        <button class="portfolio-amount clickable" @click="inspect()" :aria-label="t('agentWallet.calls')">
          <span>{{ hidden ? '••••' : stats.calls.toLocaleString(locale) }}</span>
        </button>
        <span class="t-caption mb-3 text-truncate"
          >{{ t('agentWallet.period.' + period) }}{{ selectedApp ? ' · ' + selectedApp.label : '' }}</span
        >
        <v-divider />
        <div class="d-flex flex-column pt-2">
          <button v-for="m in metrics" :key="m.name" class="stat" @click="inspect(m.filter)">
            <v-icon :color="m.color" size="16">{{ m.icon }}</v-icon>
            <span class="t-body-sm">{{ m.name }}</span
            ><v-spacer /><strong class="g-num">{{ hidden ? '•••' : m.value }}</strong>
          </button>
        </div>
      </div>
    </section>
    <section class="glass-panel portfolio-chart-panel" :aria-label="t('agentWallet.calls')">
      <div class="chart-controls-bar">
        <div class="timeframe-pills" role="group" :aria-label="t('agentWallet.period')">
          <button
            v-for="r in periods"
            :key="r"
            class="timeframe-pill"
            :class="{ active: r === period }"
            :aria-pressed="r === period"
            @click="period = r"
          >
            {{ r }}
          </button>
        </div>
        <v-spacer />
        <v-menu>
          <template #activator="{ props: trigger }">
            <v-btn variant="text" v-bind="trigger" size="small" class="app-filter" :aria-label="t('agentWallet.app')"
              ><span class="text-truncate">{{ selectedApp?.label || t('agentWallet.allApps') }}</span
              ><v-icon end size="16">mdi-chevron-down</v-icon></v-btn
            >
          </template>
          <v-list class="glass-popover" density="compact">
            <v-list-item :active="!app" @click="app = ''">{{ t('agentWallet.allApps') }}</v-list-item>
            <v-list-item v-for="a in apps" :key="a.id" :active="a.id === app" @click="app = a.id">{{
              a.label
            }}</v-list-item>
          </v-list>
        </v-menu>
        <v-divider vertical inset />
        <v-btn size="small" variant="text" @click="byTool = !byTool" :aria-pressed="byTool">
          <v-icon start size="16">{{ byTool ? 'mdi-chart-line' : 'mdi-chart-bar' }}</v-icon
          >{{ t(byTool ? 'agentWallet.overTime' : 'agentWallet.byTool') }}
        </v-btn>
      </div>
      <div class="chart-area" v-show="!byTool && !hidden && stats.calls">
        <div ref="host" class="chart-canvas"></div>
        <span v-if="tip" role="status" class="t-caption graph-tip">{{ tip }}</span>
      </div>
      <div v-if="hidden || !stats.calls" class="d-flex flex-grow-1 align-center justify-center flex-column ga-2">
        <v-icon color="var(--g-text-3)">{{ hidden ? 'mdi-eye-off-outline' : 'mdi-chart-line' }}</v-icon>
        <span class="t-body-sm">{{ t(hidden ? 'agentWallet.hidden' : 'agentWallet.empty') }}</span>
      </div>
      <div v-else-if="byTool" class="tools">
        <button v-for="[name, count] in stats.tools" :key="name" class="tool-row" @click="inspect('', name)">
          <span class="t-body-sm g-mono text-truncate">{{ name }}</span>
          <v-progress-linear
            :model-value="(100 * count) / stats.tools[0][1]"
            color="var(--g-accent)"
            height="5"
            rounded
          />
          <span class="t-body-sm g-num text-right">{{ count }}</span>
        </button>
      </div>
    </section>
  </div>
</template>
<style scoped>
.portfolio-split-root {
  display: flex;
  gap: var(--g-s-4);
}
.portfolio-metrics-panel {
  flex: 0 0 30%;
  min-width: 0;
  padding: var(--g-s-4);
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
  padding: var(--g-s-3) var(--g-s-4) 0;
  flex-wrap: wrap;
  gap: 6px;
  z-index: 10;
  flex-shrink: 0;
}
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
  transition:
    color var(--g-dur-base) ease,
    background-color var(--g-dur-base) ease;
  line-height: 1.2;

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
.chart-area {
  flex: 1;
  position: relative;
  min-height: 170px;
  margin: var(--g-s-2) var(--g-s-3) var(--g-s-2) var(--g-s-2);
}

.portfolio-amount {
  align-self: flex-start;
  line-height: 1.1;
  margin: var(--g-s-1) 0;
}
.stat {
  display: flex;
  gap: var(--g-s-2);
  align-items: center;
  min-height: 32px;
  border-radius: var(--g-r-control);
}
.stat:hover,
.tool-row:hover {
  background: var(--g-hairline-1);
}
.stat strong {
  font-size: 14px;
  color: var(--g-text-1);
  font-weight: 550;
}
.chart-canvas {
  position: absolute;
  inset: 0;
}
.graph-tip {
  position: absolute;
  top: 0;
  left: var(--g-s-2);
  z-index: 1;
  pointer-events: none;
  color: var(--g-text-1);
  background: var(--g-overlay);
  padding: var(--g-s-1) var(--g-s-2);
  border-radius: var(--g-r-control);
}
.tools {
  max-height: 220px;
  overflow-y: auto;
  padding: var(--g-s-2) var(--g-s-4) var(--g-s-3);
}
.tool-row {
  display: grid;
  grid-template-columns: 160px 1fr 32px;
  text-align: left;
  align-items: center;
  gap: var(--g-s-3);
  width: 100%;
  min-height: 30px;
}
.app-filter span {
  max-width: 144px;
}
@media (max-width: 768px) {
  .usage {
    flex-direction: column;
  }
  .usage .portfolio-chart-panel {
    flex: 1 0 auto;
    min-height: 238px;
  }
  .usage .portfolio-metrics-panel {
    flex: 1 0 auto;
  }
  .usage .chart-controls-bar {
    padding: var(--g-s-2) var(--g-s-2) 0;
    gap: var(--g-s-1);
  }
  .app-filter span {
    max-width: 78px;
  }
  .tool-row {
    grid-template-columns: 142px 1fr 26px;
    gap: var(--g-s-1);
  }
  .usage .timeframe-pill {
    padding: 6px 8px;
  }
}
</style>
