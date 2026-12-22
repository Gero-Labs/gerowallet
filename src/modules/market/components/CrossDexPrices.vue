<template>
  <div class="cross-dex-container">
    <span class="text-caption text--secondary mb-2 d-block">{{ $t('market.crossDex') }}</span>
    <div v-if="loading" class="d-flex justify-center py-4">
      <v-progress-circular indeterminate size="24" color="primary" />
    </div>
    <div v-else-if="errorMsg" class="text-center py-4 text-caption" style="color: var(--g-error)">{{ errorMsg }}</div>
    <v-table v-else-if="prices.length" density="compact" class="transparent dex-table">
      <thead>
        <tr>
          <th style="font-size: 11px">DEX</th>
          <th class="text-right" style="font-size: 11px">{{ $t('common.labelParens', { label: $t('market.price'), value: currencyTicker }) }}</th>
          <th v-if="!showsPlainAda()" class="text-right" style="font-size: 11px">{{ $t('common.labelParens', { label: $t('market.price'), value: shownCurrency.toUpperCase() }) }}</th>
          <th class="text-right" style="font-size: 11px">TVL</th>
          <th class="text-right" style="font-size: 11px">{{ $t('market.volume24h') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(p, idx) in prices" :key="idx" :class="{ 'best-price': p.isBest }">
          <td style="font-size: 12px">
            {{ formatDexName(p.dex || 'Unknown') }}
            <v-chip v-if="p.isBest" size="x-small" color="primary" class="ml-1">{{ $t('market.bestPrice') }}</v-chip>
          </td>
          <td class="text-right" style="font-size: 12px">{{ formatPrice(p.priceAda) }}</td>
          <td v-if="!showsPlainAda()" class="text-right" style="font-size: 12px">{{ getCurrencySymbol() }}{{ formatPrice(p.priceUsd == null ? null : convertFiat(p.priceUsd)) }}</td>
          <td class="text-right" style="font-size: 12px">{{ formatCompact(p.liquidity || p.tvl || 0) }} {{ currencySymbol }}</td>
          <td class="text-right" style="font-size: 12px">{{ getCurrencySymbol() }}{{ formatCompact(convertFiat(p.volume24h || 0)) }}</td>
        </tr>
      </tbody>
    </v-table>
    <div v-else class="text-center py-4 text--secondary text-caption">{{ $t('market.na') }}</div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, onMounted } from 'vue';
import marketApi, { type TokenPriceResponse } from '@/api/market-api';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { showsPlainAda } from '@/shared/utils/adaDisplay';

const { t } = useTranslation();
const { currencySymbol, currencyTicker } = useNativeCurrency();
const { convertFiat, getCurrencySymbol, shownCurrency } = useCurrencyConverter();

const props = defineProps<{ assetId: string }>();

interface DexPrice extends TokenPriceResponse { isBest: boolean; }
const prices = ref<DexPrice[]>([]);
const loading = ref(false);
const errorMsg = ref('');

async function loadPrices() {
  if (!props.assetId || props.assetId === 'lovelace') { prices.value = []; return; }
  loading.value = true;
  errorMsg.value = '';
  try {
    const raw = await marketApi.getTokenPricesAcrossDexes(props.assetId);
    if (!raw?.length) { prices.value = []; return; }

    const bestPrice = Math.max(...raw.map(p => p.priceUsd ?? 0));
    prices.value = raw
      .sort((a, b) => (b.liquidity ?? b.tvl ?? 0) - (a.liquidity ?? a.tvl ?? 0))
      .map(p => ({ ...p, isBest: p.priceUsd === bestPrice }));
  } catch (err: unknown) {
    console.warn('CrossDexPrices: failed to load', err);
    errorMsg.value = t('market.failedToLoadDexPrices');
    prices.value = [];
  } finally {
    loading.value = false;
  }
}

function formatDexName(dex: string): string {
  return dex.replace(/_/g, ' ').replace(/V(\d)/g, ' v$1').replace(/\b\w/g, l => l.toUpperCase());
}

import { formatPriceRaw, formatCompact } from '@/modules/market/utils/formatters';

function formatPrice(price: number | null | undefined): string {
  if (price == null) return '-';
  return formatPriceRaw(price);
}

watch(() => props.assetId, () => loadPrices());
onMounted(() => loadPrices());
</script>

<style scoped>
.cross-dex-container {
  border: 1px solid var(--g-tint-06);
  border-radius: 8px;
  padding: 12px;
}
.dex-table :deep(td), .dex-table :deep(th) {
  border-bottom: 1px solid var(--g-tint-04) !important;
  padding: 6px 8px !important;
}
.dex-table :deep(tr:last-child td) { border-bottom: none !important; }
.best-price { background: rgba(38,250,176,0.04); }
</style>
