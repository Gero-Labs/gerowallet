<template>
  <!-- The card's Liquidity view. Its chip is offered only on Cardano mainnet and only when the
       wallet has a position worth listing (LIQUIDITY_DUST_MIN_ADA); without rows it shows nothing. -->
  <div v-if="rows.length > 0" class="market-view" data-testid="liquidity-view">
    <div class="d-flex align-center px-3 py-1">
      <span class="market-view-note">{{ $t('marketViews.liquidity.note') }}</span>
      <v-spacer />
      <span class="market-view-cell ml-2" data-testid="liquidity-total">
        {{ $t('common.labelValue', { label: $t('common.total'), value: hideBalances ? MASK : `${formatCompact(totalAda)} ${nativeSymbol}` }) }}
      </span>
    </div>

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
        <tr v-for="row in shownRows" :key="row.key" data-testid="liquidity-row">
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
        <tr v-if="shownRows.length === 0" class="no-hover">
          <td colspan="5" class="text-center py-4 market-view-muted" data-testid="liquidity-no-match">{{ $t('common.noResults') }}</td>
        </tr>
      </tbody>
    </v-table>

    <!-- Positions below the dust threshold are left out: one quiet line says how many. -->
    <div v-if="hiddenCount > 0" class="market-view-note px-3 py-1" data-testid="liquidity-dust-note">
      {{ dustNote }}
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { walletStore } from '@/stores/walletStore';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { formatCompact } from '@/shared/utils/format';
import { dexLabel, formatAmount, matchesSearch, useMarketViewTokens } from '@/modules/market/composables/useMarketViewTokens';
import { LIQUIDITY_DUST_MIN_ADA, useMarketViewLiquidity } from '@/modules/market/composables/useMarketViewLiquidity';

const props = withDefaults(defineProps<{
  /** The card's shared search box: filters by either token's name or the DEX. */
  searchTerm?: string;
}>(), { searchTerm: '' });

const MASK = '••••••';

const { tc } = useTranslation();
const { adaToFiat } = useMarketViewTokens();
const { currencySymbol: nativeSymbol } = useNativeCurrency();
const { rows, hiddenCount, totalAda } = useMarketViewLiquidity();
const hideBalances = computed(() => walletStore.config?.hideBalances || false);

const dustNote = computed(() => tc('marketViews.liquidity.dustHidden', hiddenCount.value, {
  count: hiddenCount.value,
  min: LIQUIDITY_DUST_MIN_ADA,
  symbol: nativeSymbol.value,
}));

const shownRows = computed(() => rows.value.filter(row =>
  matchesSearch(props.searchTerm, row.tokenAName, row.tokenBName, row.dex, dexLabel(row.dex))));
</script>

<style scoped src="./marketViews.css"></style>
<style scoped>
/* Read-only rows: nothing to click. */
.liquidity-table :deep(tbody tr) {
  cursor: default;
}
</style>
