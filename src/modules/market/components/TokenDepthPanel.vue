<template>
  <div class="token-depth">
    <!-- One pool and one source for both the depth chart and the table. The pool picker shows
         for a token with two or more pools; the AMM / Orders toggle whenever there is a pool. -->
    <div v-if="pools.length > 0" class="token-depth-controls" data-test="token-depth-controls">
      <v-select
        v-if="pools.length > 1"
        :model-value="selectedPoolId"
        :items="poolItems"
        item-title="title"
        item-value="value"
        :label="$t('swap.pool')"
        density="compact"
        variant="outlined"
        hide-details
        attach
        class="token-depth-pool"
        data-test="token-depth-pool"
        @update:model-value="onPool"
      />
      <v-spacer v-else />
      <v-btn-toggle
        :model-value="source"
        density="compact"
        mandatory
        class="token-depth-source"
        data-test="token-depth-source"
        @update:model-value="onSource"
      >
        <v-btn size="x-small" value="simulated" data-test="token-depth-source-amm">{{ $t('marketViews.depth.sourceAmm') }}</v-btn>
        <v-btn size="x-small" value="real" data-test="token-depth-source-orders">{{ $t('marketViews.depth.sourceOrders') }}</v-btn>
      </v-btn-toggle>
    </div>
    <DepthChart
      :order-book="orderBook"
      :loading="loading"
      style="max-height: 200px"
    />
    <OrderBookTable
      :order-book="orderBook"
      :pool="selectedPool"
      :loading="loading"
      :failed="failed"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, toRef } from 'vue';
import DepthChart from './DepthChart.vue';
import OrderBookTable from './OrderBookTable.vue';
import { useTokenOrderBook } from '@/modules/market/composables/useTokenOrderBook';
import { formatDexLabel } from '@/modules/market/composables/useTokenInsightFormat';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { formatCompact } from '@/shared/utils/format';
import { useTranslation } from '@/shared/composables/useTranslation';

const props = defineProps<{
  policyId: string;
  assetName: string;
}>();

const { t } = useTranslation();
const { currencySymbol } = useNativeCurrency();
const { pools, selectedPoolId, selectedPool, source, orderBook, loading, failed, selectPool, setSource } =
  useTokenOrderBook(toRef(props, 'policyId'), toRef(props, 'assetName'));

const poolItems = computed(() => pools.value.map(pool => ({
  value: pool.poolId,
  title: t('market.poolTvl', {
    dex: formatDexLabel(pool.dex),
    amount: pool.tvlAda ? formatCompact(pool.tvlAda) : '—',
    symbol: currencySymbol.value,
  }),
})));

function onPool(value: unknown) {
  if (typeof value === 'string') selectPool(value);
}

function onSource(value: unknown) {
  if (value === 'real' || value === 'simulated') setSource(value);
}
</script>

<style scoped>
.token-depth {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.token-depth-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}
.token-depth-pool {
  flex: 1 1 auto;
  min-width: 0;
}
.token-depth-source {
  flex-shrink: 0;
  background: var(--g-hairline-1);
}
.token-depth-source :deep(.v-btn) {
  font-size: 11px;
  text-transform: none;
  letter-spacing: 0;
}
</style>
