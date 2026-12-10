<template>
  <div class="token-depth">
    <!-- One pool for both the depth chart and the table: the token's pools by TVL. -->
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
    <DepthChart
      :order-book="orderBook"
      :source="source"
      :loading="loading"
      style="max-height: 200px"
      @update:source="setSource"
    />
    <OrderBookTable
      :order-book="orderBook"
      :pool="selectedPool"
      :source="source"
      :loading="loading"
      :failed="failed"
      @update:source="setSource"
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
  title: `${formatDexLabel(pool.dex)} · ${t('market.tvl')} ${pool.tvlAda ? formatCompact(pool.tvlAda) : '—'} ${currencySymbol.value}`,
})));

function onPool(value: unknown) {
  if (typeof value === 'string') selectPool(value);
}
</script>

<style scoped>
.token-depth {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
</style>
