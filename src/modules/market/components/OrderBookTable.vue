<template>
  <div class="order-book-container">
    <!-- Header: title + pool info + source toggle -->
    <div class="d-flex align-center justify-space-between mb-1">
      <span class="text-caption text--secondary">{{ $t('market.orderBook') }}</span>
      <v-btn-toggle :model-value="source" density="compact" mandatory class="ob-toggle" @update:model-value="onSource">
        <v-btn size="x-small" value="simulated">AMM</v-btn>
        <v-btn size="x-small" value="real">Orders</v-btn>
      </v-btn-toggle>
    </div>

    <!-- Pool info bar -->
    <div v-if="poolInfo" class="ob-pool-info mb-2">
      <span class="pool-name">{{ formatDexName(poolInfo.dex) }}</span>
      <span class="pool-price">{{ formatOBPrice(poolInfo.currentPrice) }} {{ currencySymbol }}</span>
      <span class="pool-tvl">TVL: {{ formatCompact(poolInfo.tvlAda) }} {{ currencySymbol }}</span>
    </div>

    <div v-if="loading" class="d-flex justify-center py-4">
      <v-progress-circular indeterminate size="24" color="primary" />
    </div>
    <div v-else-if="failed" class="text-center py-4 text-caption" style="color: var(--g-error)">{{ $t('market.failedToLoadOrderBook') }}</div>
    <div v-else-if="!orderBook" class="text-center py-4 text--secondary text-caption">
      <v-icon size="small" class="mb-1" style="opacity: 0.3">mdi-book-open-outline</v-icon>
      <div>{{ $t('market.noOrderBookData') }}</div>
    </div>

    <template v-else>
      <!-- Column headers -->
      <div class="ob-header t-label">
        <span>{{ $t('market.price') }} ({{ currencySymbol }})</span>
        <span class="text-right">{{ $t('market.size') }} ({{ currencySymbol }})</span>
        <span class="text-right">{{ $t('market.total') }} ({{ currencySymbol }})</span>
      </div>

      <!-- Asks (sell side) — highest ask at top, lowest ask near spread -->
      <div class="ob-asks">
        <div
          v-for="(a, i) in displayAsks"
          :key="'a' + i"
          class="ob-row ask-row"
        >
          <div class="ob-depth-bar ask-depth" :style="{ width: a.barPercent + '%' }"></div>
          <span class="ob-cell ob-price ask-price">{{ formatOBPrice(a.price) }}</span>
          <span class="ob-cell ob-size text-right">{{ formatSize(a.sizeAda) }}</span>
          <span class="ob-cell ob-total text-right">{{ formatSize(a.cumulative) }}</span>
        </div>
      </div>

      <!-- Spread -->
      <div class="ob-spread">
        {{ $t('market.spread') }}&nbsp;&nbsp;{{ formatOBPrice(spread) }} {{ currencySymbol }}&nbsp;&nbsp;({{ spreadPercent }}%)
      </div>

      <!-- Bids (buy side) — highest bid near spread, lowest bid at bottom -->
      <div class="ob-bids">
        <div
          v-for="(b, i) in displayBids"
          :key="'b' + i"
          class="ob-row bid-row"
        >
          <div class="ob-depth-bar bid-depth" :style="{ width: b.barPercent + '%' }"></div>
          <span class="ob-cell ob-price bid-price">{{ formatOBPrice(b.price) }}</span>
          <span class="ob-cell ob-size text-right">{{ formatSize(b.sizeAda) }}</span>
          <span class="ob-cell ob-total text-right">{{ formatSize(b.cumulative) }}</span>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { LiquidityPool, OrderBook } from '@/api/market-api';
import type { BookSource } from '@/modules/market/composables/useTokenOrderBook';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { formatCompact } from '@/shared/utils/format';

const { currencySymbol } = useNativeCurrency();

const LOVELACE = 1_000_000;
const MAX_ROWS = 15;

// The book is loaded once for the Depth tab (useTokenOrderBook) and shared with the depth chart,
// so both always show the same pool and source.
const props = defineProps<{
  orderBook: OrderBook | null;
  pool: LiquidityPool | null;
  source: BookSource;
  loading: boolean;
  failed: boolean;
}>();

const emit = defineEmits<{ (e: 'update:source', value: BookSource): void }>();

function onSource(value: unknown) {
  if (value === 'real' || value === 'simulated') emit('update:source', value);
}

interface DisplayLevel {
  price: number;
  sizeAda: number;
  cumulative: number;
  barPercent: number;
}

const poolInfo = computed(() => {
  const ob = props.orderBook;
  if (!ob) return null;
  return { dex: ob.dex || props.pool?.dex || '', currentPrice: ob.currentPrice, tvlAda: ob.tvlAda || props.pool?.tvlAda || 0 };
});

// Asks: sorted ascending, displayed with highest at top → lowest near spread
const displayAsks = computed<DisplayLevel[]>(() => {
  if (!props.orderBook?.asks?.length) return [];
  const sorted = [...props.orderBook.asks]
    .sort((a, b) => a.price - b.price)
    .slice(0, MAX_ROWS);

  // Build cumulative from inside out (lowest ask = smallest cumulative)
  let cum = 0;
  const levels = sorted.map(a => {
    cum += a.size;
    return { price: a.price, sizeAda: a.size / LOVELACE, cumulative: cum / LOVELACE };
  });

  const maxCum = levels.length ? levels[levels.length - 1].cumulative : 1;

  // Reverse so highest ask is at top, lowest (near spread) at bottom
  return levels.reverse().map(l => ({
    ...l,
    barPercent: Math.min((l.cumulative / maxCum) * 100, 100),
  }));
});

// Bids: sorted descending, highest bid (near spread) at top
const displayBids = computed<DisplayLevel[]>(() => {
  if (!props.orderBook?.bids?.length) return [];
  const sorted = [...props.orderBook.bids]
    .sort((a, b) => b.price - a.price)
    .slice(0, MAX_ROWS);

  // Build cumulative from inside out (highest bid = smallest cumulative)
  let cum = 0;
  const levels = sorted.map(b => {
    cum += b.size;
    return { price: b.price, sizeAda: b.size / LOVELACE, cumulative: cum / LOVELACE };
  });

  const maxCum = levels.length ? levels[levels.length - 1].cumulative : 1;

  return levels.map(l => ({
    ...l,
    barPercent: Math.min((l.cumulative / maxCum) * 100, 100),
  }));
});

const spread = computed(() => {
  if (!props.orderBook?.asks?.length || !props.orderBook?.bids?.length) return 0;
  const sortedAsks = [...props.orderBook.asks].sort((a, b) => a.price - b.price);
  const sortedBids = [...props.orderBook.bids].sort((a, b) => b.price - a.price);
  return Math.abs(sortedAsks[0].price - sortedBids[0].price);
});

const spreadPercent = computed(() => {
  if (!props.orderBook?.bids?.length) return '0.00';
  const sortedBids = [...props.orderBook.bids].sort((a, b) => b.price - a.price);
  if (sortedBids[0].price === 0) return '0.00';
  return ((spread.value / sortedBids[0].price) * 100).toFixed(2);
});

function formatOBPrice(price: number): string {
  if (price >= 1000) return price.toFixed(0);
  if (price >= 1) return price.toFixed(4);
  if (price >= 0.01) return price.toFixed(4);
  return price.toFixed(6);
}

function formatSize(val: number): string {
  if (val >= 1e6) return (val / 1e6).toFixed(2) + 'M';
  if (val >= 1e3) return (val / 1e3).toFixed(2) + 'K';
  if (val >= 1) return val.toFixed(2);
  return val.toFixed(2);
}

function formatDexName(dex: string): string {
  return dex.replace(/_/g, ' ').replace(/V(\d)/g, ' v$1').replace(/\b\w/g, l => l.toUpperCase());
}
</script>

<style scoped>
.order-book-container {
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
  padding: 12px;
}

.ob-toggle { background: var(--g-hairline-1) !important; }
.ob-toggle :deep(.v-btn) { font-size: 11px !important; text-transform: none !important; letter-spacing: 0; }

.ob-pool-info {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  padding: 4px 8px;
  background: var(--g-hairline-1);
  border-radius: 4px;
}
.pool-name { color: var(--g-text-2); font-weight: 500; }
.pool-price { color: var(--g-text-1); font-weight: 600; font-family: var(--g-font-mono); }
.pool-tvl { color: var(--g-text-3); margin-left: auto; font-size: 11px; }

/* Column headers */
.ob-header {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  padding: 4px 8px;
  border-bottom: 1px solid var(--g-hairline-1);
  margin-bottom: 1px;
}

/* Row layout */
.ob-row {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  padding: 0 8px;
  font-size: 11px;
  font-family: var(--g-font-mono);
  position: relative;
  line-height: 20px;
  cursor: default;
  transition: background 0.1s;
}
.ob-row:hover {
  background: var(--g-hairline-1);
}

/* Depth bar — fills from right, behind size+total columns */
.ob-depth-bar {
  position: absolute;
  top: 0;
  bottom: 0;
  right: 0;
  pointer-events: none;
  transition: width 0.3s ease;
}
.ask-depth {
  background: linear-gradient(to left, color-mix(in srgb, var(--g-error) 18%, transparent), color-mix(in srgb, var(--g-error) 4%, transparent));
}
.bid-depth {
  background: linear-gradient(to left, color-mix(in srgb, var(--g-success) 18%, transparent), color-mix(in srgb, var(--g-success) 4%, transparent));
}

/* Cell text */
.ob-cell {
  position: relative;
  z-index: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ask-price { color: var(--g-error); }
.bid-price { color: var(--g-success); }
.ob-size { color: var(--g-text-2); }
.ob-total { color: var(--g-text-3); }

/* Spread divider */
.ob-spread {
  text-align: center;
  padding: 4px 0;
  font-size: 11px;
  font-family: var(--g-font-mono);
  color: var(--g-text-3);
  border-top: 1px solid var(--g-hairline-1);
  border-bottom: 1px solid var(--g-hairline-1);
  margin: 2px 0;
}

.ob-asks, .ob-bids {
  display: flex;
  flex-direction: column;
}
</style>
