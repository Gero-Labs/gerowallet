<template>
  <!-- The route is not served here (not deployed or not granted): the view shows nothing. -->
  <div v-if="!unavailable" class="market-view">
    <div class="d-flex align-center flex-wrap px-3 py-1" style="gap: var(--g-s-2);">
      <v-chip-group
        v-model="windowChoice"
        mandatory
        selected-class="text-primary"
        :aria-label="$t('marketViews.pools.window')"
      >
        <v-chip
          v-for="win in POOL_WINDOWS"
          :key="win"
          :value="win"
          size="small"
          variant="outlined"
          :data-testid="`pools-window-${win}`"
        >
          {{ $t(windowLabelKey[win]) }}
        </v-chip>
      </v-chip-group>
      <span class="market-view-note" data-testid="pools-attribution-note">{{ $t('marketViews.pools.attributionNote') }}</span>
    </div>

    <div v-if="failed && rows.length === 0" class="text-center py-6 market-view-muted" data-testid="pools-error">
      <v-icon size="large" class="mb-2">mdi-alert-circle-outline</v-icon>
      <div>{{ $t('marketViews.loadError') }}</div>
      <v-btn variant="text" size="small" color="primary" class="mt-1" @click="load(true)">{{ $t('common.retry') }}</v-btn>
    </div>

    <v-data-table-server
      v-else
      density="compact"
      class="transparent market-view-table"
      :headers="headers"
      :items="pageRows"
      item-value="key"
      v-model:sort-by="tableSort"
      :items-length="rows.length"
      :items-per-page="-1"
      hide-default-footer
      :loading="loading"
      :header-props="{ 'sort-icon': 'mdi-menu-up' }"
      @click:row="handleRowClick"
    >
      <template v-slot:body.append>
        <tr v-if="rows.length > PAGE_SIZE" class="no-hover">
          <td :colspan="headers.length" class="text-center pa-0 ma-0">
            <v-pagination v-model="currentPage" :length="totalPages" :total-visible="6" class="compact-pagination ma-0" />
          </td>
        </tr>
      </template>

      <template v-slot:no-data>
        <div class="text-center py-6 market-view-muted" data-testid="pools-empty">
          <v-icon size="large" class="mb-2">mdi-water-outline</v-icon>
          <div>{{ $t('marketViews.pools.empty') }}</div>
        </div>
      </template>

      <template v-slot:[`item.rank`]="{ index }">
        <span class="market-view-cell market-view-muted">{{ (currentPage - 1) * PAGE_SIZE + index + 1 }}</span>
      </template>

      <template v-slot:[`item.pairLabel`]="{ item }">
        <div class="d-flex align-center">
          <v-avatar size="22" class="mr-2">
            <img v-if="item.token.img" :src="item.token.img" :alt="item.token.ticker" />
            <v-icon v-else size="small">mdi-circle-outline</v-icon>
          </v-avatar>
          <span class="font-weight-bold market-view-cell-lg" :title="item.token.name">{{ item.token.ticker }}</span>
          <span class="market-view-cell market-view-muted ml-1">/ {{ item.other.ticker }}</span>
        </div>
      </template>

      <template v-slot:[`item.dex`]="{ item }">
        <span class="market-view-cell">{{ dexLabel(item.dex) }}</span>
      </template>

      <template v-slot:[`item.tvlAda`]="{ item }">
        <span class="market-view-cell" :title="adaToFiat(item.tvlAda) || ''">{{ adaText(item.tvlAda) }}</span>
      </template>
      <template v-slot:[`item.volumeAda`]="{ item }">
        <span class="market-view-cell" :title="adaToFiat(item.volumeAda) || ''">{{ adaText(item.volumeAda) }}</span>
      </template>
      <template v-slot:[`item.trades`]="{ item }">
        <span class="market-view-cell">{{ formatInt(item.trades) }}</span>
      </template>
      <template v-slot:[`item.feesAda`]="{ item }">
        <span class="market-view-cell" :title="adaToFiat(item.feesAda) || ''">{{ adaText(item.feesAda) }}</span>
      </template>

      <template v-slot:[`header.feeAprPct`]="{ column }">
        <v-tooltip location="top" :open-delay="300" content-class="custom-tooltip">
          <template v-slot:activator="{ props: activatorProps }">
            <span v-bind="activatorProps">{{ column.title }}</span>
          </template>
          {{ $t('marketViews.pools.feeAprHint') }}
        </v-tooltip>
      </template>
      <template v-slot:[`item.feeAprPct`]="{ item }">
        <span class="market-view-cell">{{ item.feeAprPct != null ? `${formatPercent(item.feeAprPct)}%` : '—' }}</span>
      </template>
    </v-data-table-server>
  </div>
</template>

<script setup lang="ts">
import '@/shared/styles/compact-pagination.css';
import { computed, ref, watch } from 'vue';
import type { DataTableHeader, DataTableSortItem } from 'vuetify';
import type { MarketWindow } from '@/api/market-terminal-api';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { formatCompact, formatInt } from '@/shared/utils/format';
import { dexLabel, matchesSearch, sortRows, useMarketViewTokens } from '@/modules/market/composables/useMarketViewTokens';
import { POOL_WINDOWS, toPoolRows, useMarketViewPools, type PoolRow } from '@/modules/market/composables/useMarketViewPools';

const props = withDefaults(defineProps<{
  /** The card's shared search box: filters by either token's ticker, name or unit, or the DEX. */
  searchTerm?: string;
}>(), { searchTerm: '' });

const emit = defineEmits<{
  (e: 'token-click', unit: string): void;
}>();

const PAGE_SIZE = 25;
const windowLabelKey: Record<MarketWindow, string> = {
  '24h': 'market.change24h',
  '7d': 'market.change7d',
  '30d': 'market.change30d',
};

const { t } = useTranslation();
const { tokenLabel, adaToFiat } = useMarketViewTokens();
const { currencySymbol: nativeSymbol } = useNativeCurrency();
const { windowChoice, pools, loading, failed, unavailable, load } = useMarketViewPools();

const sortBy = ref<keyof PoolRow | ''>('volumeAda');
const sortDesc = ref(true);
const currentPage = ref(1);
const tableSort = computed<DataTableSortItem[]>({
  get: (): DataTableSortItem[] => (sortBy.value ? [{ key: sortBy.value, order: sortDesc.value ? 'desc' : 'asc' }] : []),
  set: (value) => {
    sortBy.value = (value[0]?.key as keyof PoolRow | undefined) || '';
    sortDesc.value = value[0]?.order === 'desc';
    currentPage.value = 1;
  },
});

const rows = computed(() => sortRows(
  toPoolRows(pools.value, tokenLabel).filter(row => matchesSearch(props.searchTerm,
    row.token.ticker, row.token.name, row.token.unit, row.other.ticker, row.other.name, row.dex)),
  sortBy.value,
  sortDesc.value,
));
const totalPages = computed(() => Math.max(1, Math.ceil(rows.value.length / PAGE_SIZE)));
const pageRows = computed(() => rows.value.slice((currentPage.value - 1) * PAGE_SIZE, currentPage.value * PAGE_SIZE));

watch([() => props.searchTerm, windowChoice], () => { currentPage.value = 1; });

const headers = computed<DataTableHeader[]>(() => [
  { title: t('market.rank'), key: 'rank', sortable: false, width: '40px' },
  { title: t('marketViews.pair'), key: 'pairLabel', sortable: true },
  { title: t('market.dex'), key: 'dex', sortable: true, width: '110px' },
  { title: t('market.tvl'), key: 'tvlAda', sortable: true, width: '90px' },
  { title: t('portfolio.volume'), key: 'volumeAda', sortable: true, width: '90px' },
  { title: t('marketViews.pools.trades'), key: 'trades', sortable: true, width: '70px', headerProps: { class: 'hidden-sm-and-down' }, cellProps: { class: 'hidden-sm-and-down' } },
  { title: t('marketViews.pools.fees'), key: 'feesAda', sortable: true, width: '90px', headerProps: { class: 'hidden-md-and-down' }, cellProps: { class: 'hidden-md-and-down' } },
  { title: t('marketViews.pools.feeApr'), key: 'feeAprPct', sortable: true, width: '80px' },
]);

function adaText(ada: number | null): string {
  return ada == null ? '—' : `${formatCompact(ada)} ${nativeSymbol.value}`;
}

/** feeAprPct is already a percent: shown with at most two decimals in the user's language. */
function formatPercent(percent: number): string {
  return percent.toLocaleString(getLocaleCode(i18n.locale), { maximumFractionDigits: 2 });
}

function handleRowClick(_event: Event, { item }: { item: PoolRow }) {
  emit('token-click', item.tokenUnit);
}
</script>

<style scoped src="./marketViews.css"></style>
