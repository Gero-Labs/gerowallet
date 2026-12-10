<template>
  <!-- Nothing at all without positions, on a failed read, or off Cardano mainnet. -->
  <div v-if="rows.length > 0" class="market-view px-3 py-2" data-testid="liquidity-block">
    <div class="d-flex align-center mb-1">
      <span class="market-view-cell-lg font-weight-bold">{{ $t('marketViews.liquidity.title') }}</span>
      <v-spacer />
      <span class="market-view-cell" data-testid="liquidity-total">
        {{ $t('common.total') }}: {{ hideBalances ? MASK : `${formatCompact(totalAda)} ${nativeSymbol}` }}
      </span>
    </div>
    <div class="market-view-note mb-1">{{ $t('marketViews.liquidity.note') }}</div>

    <v-table density="compact" class="transparent market-view-table liquidity-table">
      <thead>
        <tr>
          <th>{{ $t('marketViews.pair') }}</th>
          <th class="hidden-sm-and-down">{{ $t('market.dex') }}</th>
          <th>{{ $t('marketViews.liquidity.share') }}</th>
          <th class="hidden-sm-and-down">{{ $t('marketViews.liquidity.pooled') }}</th>
          <th>{{ $t('market.value') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.key" data-testid="liquidity-row">
          <td>
            <span class="font-weight-bold market-view-cell-lg">{{ row.tokenAName }}</span>
            <span class="market-view-cell market-view-muted"> / {{ row.tokenBName }}</span>
          </td>
          <td class="hidden-sm-and-down"><span class="market-view-cell">{{ dexLabel(row.dex) }}</span></td>
          <td><span class="market-view-cell" data-testid="liquidity-share">{{ hideBalances ? MASK : `${row.shareLabel}%` }}</span></td>
          <td class="hidden-sm-and-down">
            <span class="market-view-cell" data-testid="liquidity-pooled">
              {{ hideBalances ? MASK : `${formatAmount(row.underlyingA)} ${row.tokenAName} + ${formatAmount(row.underlyingB)} ${row.tokenBName}` }}
            </span>
          </td>
          <td>
            <div v-if="row.valueAda != null && !hideBalances" class="d-flex flex-column">
              <span class="market-view-cell" data-testid="liquidity-value">{{ formatCompact(row.valueAda) }} {{ nativeSymbol }}</span>
              <span v-if="adaToFiat(row.valueAda)" class="market-view-note">{{ adaToFiat(row.valueAda) }}</span>
            </div>
            <span v-else class="market-view-cell" data-testid="liquidity-value">{{ hideBalances ? MASK : '—' }}</span>
          </td>
        </tr>
      </tbody>
    </v-table>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { walletStore } from '@/stores/walletStore';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { formatCompact } from '@/shared/utils/format';
import { dexLabel, formatAmount, useMarketViewTokens } from '@/modules/market/composables/useMarketViewTokens';
import { useMarketViewLiquidity } from '@/modules/market/composables/useMarketViewLiquidity';

const MASK = '••••••';

const { adaToFiat } = useMarketViewTokens();
const { currencySymbol: nativeSymbol } = useNativeCurrency();
const { rows, totalAda } = useMarketViewLiquidity();
const hideBalances = computed(() => walletStore.config?.hideBalances || false);
</script>

<style scoped src="./marketViews.css"></style>
<style scoped>
/* Read-only rows: nothing to click. */
.liquidity-table :deep(tbody tr) {
  cursor: default;
}
</style>
