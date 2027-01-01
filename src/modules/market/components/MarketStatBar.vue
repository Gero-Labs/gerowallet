<template>
  <v-card flat class="glass-panel stat-bar mb-2" v-if="hottest.length && gainers.length && losers.length">
    <div class="stat-grid">
      <!-- Hottest column -->
      <div class="stat-col">
        <div class="stat-header" @click="expanded = !expanded">
          <v-icon size="x-small" color="orange" class="mr-1">mdi-fire</v-icon>
          <span class="stat-label">{{ $t('market.hottest') }}</span>
          <span class="stat-ticker stat-ticker--link ml-1" @click.stop="$emit('token-click', hottest[0].unit)">{{ hottest[0].ticker }}</span>
          <span class="stat-value ml-1">{{ getCurrencySymbol() }}{{ formatCompact(convertFiat(hottest[0].volume24h)) }}</span>
        </div>
        <template v-if="expanded">
          <div
            v-for="(tok, i) in hottest.slice(1)"
            :key="'hot-' + tok.unit"
            class="stat-expand-row"
            @click="$emit('token-click', tok.unit)"
          >
            <span class="rank">{{ i + 2 }}</span>
            <span class="ticker">{{ tok.ticker }}</span>
            <span class="val ml-auto">{{ getCurrencySymbol() }}{{ formatCompact(convertFiat(tok.volume24h)) }}</span>
          </div>
        </template>
      </div>

      <span class="stat-divider" />

      <!-- Top Gainer column -->
      <div class="stat-col">
        <div class="stat-header" @click="expanded = !expanded">
          <v-icon size="x-small" color="success" class="mr-1">mdi-trending-up</v-icon>
          <span class="stat-label">{{ $t('market.topGainer') }}</span>
          <span class="stat-ticker stat-ticker--link ml-1" @click.stop="$emit('token-click', gainers[0].unit)">{{ gainers[0].ticker }}</span>
          <span class="stat-value ml-1 g-num delta-up">{{ formatSignedChange(gainers[0].change24h) }}</span>
        </div>
        <template v-if="expanded">
          <div
            v-for="(tok, i) in gainers.slice(1)"
            :key="'gain-' + tok.unit"
            class="stat-expand-row"
            @click="$emit('token-click', tok.unit)"
          >
            <span class="rank">{{ i + 2 }}</span>
            <span class="ticker">{{ tok.ticker }}</span>
            <span class="val ml-auto g-num delta-up">{{ formatSignedChange(tok.change24h) }}</span>
          </div>
        </template>
      </div>

      <span class="stat-divider" />

      <!-- Top Loser column -->
      <div class="stat-col">
        <div class="stat-header" @click="expanded = !expanded">
          <v-icon size="x-small" color="error" class="mr-1">mdi-trending-down</v-icon>
          <span class="stat-label">{{ $t('market.topLoser') }}</span>
          <span class="stat-ticker stat-ticker--link ml-1" @click.stop="$emit('token-click', losers[0].unit)">{{ losers[0].ticker }}</span>
          <span class="stat-value ml-1 g-num delta-down">{{ formatSignedChange(losers[0].change24h) }}</span>
        </div>
        <template v-if="expanded">
          <div
            v-for="(tok, i) in losers.slice(1)"
            :key="'lose-' + tok.unit"
            class="stat-expand-row"
            @click="$emit('token-click', tok.unit)"
          >
            <span class="rank">{{ i + 2 }}</span>
            <span class="ticker">{{ tok.ticker }}</span>
            <span class="val ml-auto g-num delta-down">{{ formatSignedChange(tok.change24h) }}</span>
          </div>
        </template>
      </div>

      <span class="stat-divider" />

      <!-- Total Volume -->
      <div class="stat-col stat-col--fixed">
        <div class="stat-header" @click="expanded = !expanded">
          <v-icon size="x-small" color="primary" class="mr-1">mdi-chart-bar</v-icon>
          <span class="stat-label">{{ $t('market.totalVolume') }}</span>
          <span class="stat-value ml-1">{{ getCurrencySymbol() }}{{ formatCompact(convertFiat(totalVolume)) }}</span>
        </div>
      </div>

      <!-- Net inflow (24h order flow): only once the flows route answers. Real buttons for the
           token links (the chevron expands the list, as for every column). -->
      <template v-if="inflowPicks.length">
        <span class="stat-divider" />
        <div class="stat-col" data-testid="stat-net-inflow">
          <div class="stat-header stat-header--static">
            <v-icon size="x-small" color="success" class="mr-1">mdi-arrow-collapse-down</v-icon>
            <span class="stat-label">{{ $t('market.netInflow') }}</span>
            <button type="button" class="stat-button stat-ticker stat-ticker--link ml-1" @click="$emit('token-click', inflowPicks[0].unit)">{{ inflowPicks[0].ticker }}</button>
            <span class="stat-value ml-1 g-num delta-up">{{ formatSignedAda(inflowPicks[0].netFlowAda) }}</span>
          </div>
          <template v-if="expanded">
            <button
              v-for="(pick, i) in inflowPicks.slice(1)"
              :key="'inflow-' + pick.unit"
              type="button"
              class="stat-button stat-expand-row"
              @click="$emit('token-click', pick.unit)"
            >
              <span class="rank">{{ i + 2 }}</span>
              <span class="ticker">{{ pick.ticker }}</span>
              <span class="val ml-auto g-num delta-up">{{ formatSignedAda(pick.netFlowAda) }}</span>
            </button>
          </template>
        </div>
      </template>

      <!-- Largest trade of the last 7 days: only once the trades route answers -->
      <template v-if="largestTradePick">
        <span class="stat-divider" />
        <div class="stat-col stat-col--fixed" data-testid="stat-largest-trade">
          <div class="stat-header stat-header--static">
            <v-icon size="x-small" color="primary" class="mr-1">mdi-swap-horizontal</v-icon>
            <span class="stat-label">{{ $t('market.largestTrade') }}</span>
            <button type="button" class="stat-button stat-ticker stat-ticker--link ml-1" @click="$emit('token-click', largestTradePick.unit)">{{ largestTradePick.ticker }}</button>
            <span class="stat-value ml-1 g-num">{{ formatCompact(largestTradePick.volumeAda) }} {{ nativeSymbol }}</span>
          </div>
        </div>
      </template>

      <!-- Expand toggle -->
      <v-btn icon variant="text" size="x-small" @click="expanded = !expanded" class="expand-btn">
        <v-icon size="x-small">{{ expanded ? 'mdi-chevron-up' : 'mdi-chevron-down' }}</v-icon>
      </v-btn>
    </div>
  </v-card>
</template>

<script setup lang="ts">
import { ref, computed, unref } from 'vue';
import type { MarketToken } from '@/modules/market/composables/useMarketData';
import { useMarketTableData } from '@/modules/market/composables/useMarketTableData';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { firstKnown, signedAdaText } from '@/modules/market/utils/marketTableMetrics';

const props = defineProps<{
  tokens: MarketToken[];
}>();

defineEmits<{
  (e: 'token-click', unit: string): void;
}>();

const expanded = ref(false);

const hottest = computed(() => {
  return [...props.tokens].sort((a, b) => b.volume24h - a.volume24h).slice(0, 5);
});

const gainers = computed(() => {
  return [...props.tokens].sort((a, b) => b.change24h - a.change24h).slice(0, 5);
});

const losers = computed(() => {
  return [...props.tokens].sort((a, b) => a.change24h - b.change24h).slice(0, 5);
});

const totalVolume = computed(() => {
  return props.tokens.reduce((sum, t) => sum + t.volume24h, 0);
});

// Market-terminal extras. Only tokens of the market list are picked: they have a ticker and open
// the drawer. Each column stays hidden until its route answers with data.
const { inflows, largeTrades } = useMarketTableData();
const { currencySymbol: nativeSymbol } = useNativeCurrency();
const { convertFiat, getCurrencySymbol } = useCurrencyConverter();

const tickerByUnit = computed(() => new Map(props.tokens.map(tok => [tok.unit, tok.ticker || tok.name])));

const inflowPicks = computed(() => {
  const known = tickerByUnit.value;
  return inflows.value
    .filter(flow => !!flow.assetId && known.has(flow.assetId))
    .slice(0, 5)
    .map(flow => ({ unit: flow.assetId as string, ticker: known.get(flow.assetId as string) ?? '', netFlowAda: flow.netFlowAda }));
});

const largestTradePick = computed(() => {
  const known = tickerByUnit.value;
  const trade = firstKnown(largeTrades.value, new Set(known.keys()));
  if (!trade) return null;
  return { unit: trade.assetId, ticker: known.get(trade.assetId) ?? '', volumeAda: trade.volumeAda as number };
});

const formatSignedAda = (value: number): string => signedAdaText(value, unref(nativeSymbol));

import { formatCompact, formatSignedChange } from '@/modules/market/utils/formatters';
</script>

<style scoped>
/* Surface (background/border/radius) comes from the shared .glass-panel
   material; only layout below. */

/* Native buttons for the newer columns' links: no browser chrome, so they look like the text
   links beside them. Declared first so .stat-ticker / .stat-expand-row below win on equal terms. */
.stat-button {
  background: none;
  border: none;
  padding: 0;
  /* Block margins only: a horizontal reset here outranks Vuetify's ml-1 and glued the ticker
     to its label ("NET INFLOWSNEK"). */
  margin-block: 0;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

button.stat-expand-row {
  width: 100%;
}

.stat-header.stat-header--static {
  cursor: default;
}

/* Six columns no longer fit beside each other at every dashboard width: a column keeps its
   content width and the row wraps, instead of the columns running into each other. */
.stat-grid {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  padding: 0 12px;
  min-height: 40px;
}

.stat-col {
  flex: 1 0 auto;
  padding: 0 4px;
}

.stat-col--fixed {
  flex: 0 0 auto;
}

.stat-header {
  display: flex;
  align-items: center;
  white-space: nowrap;
  cursor: pointer;
  height: 40px;
}

.stat-label {
  font-size: 11px;
  opacity: 0.6;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.stat-ticker {
  font-size: 12px;
  font-weight: 600;
}

.stat-ticker--link {
  cursor: pointer;
  border-bottom: 1px dotted var(--g-tint-25);
}

.stat-ticker--link:hover {
  color: var(--g-link-hover);
  border-bottom-color: var(--g-link-hover);
}

.stat-value {
  font-size: 12px;
  font-weight: 500;
}

.stat-divider {
  width: 1px;
  align-self: stretch;
  background: var(--g-tint-08);
  margin: 8px 8px;
  flex-shrink: 0;
}

.stat-expand-row {
  display: flex;
  align-items: center;
  padding: 2px 4px;
  cursor: pointer;
  border-radius: 4px;
  font-size: 12px;
}

.stat-expand-row:hover {
  background: var(--g-tint-04);
}

.stat-expand-row:last-child {
  margin-bottom: 8px;
}

.stat-expand-row .rank {
  width: 14px;
  font-size: 10px;
  opacity: 0.35;
  flex-shrink: 0;
}

.stat-expand-row .ticker {
  font-weight: 600;
  margin-left: 2px;
}

.stat-expand-row .val {
  font-size: 12px;
  font-weight: 500;
}

.expand-btn {
  opacity: 0.4;
  flex-shrink: 0;
  align-self: center;
  margin-top: 8px;
}

.expand-btn:hover {
  opacity: 1;
}
</style>
