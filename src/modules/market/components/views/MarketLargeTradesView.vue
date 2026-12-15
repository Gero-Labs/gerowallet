<template>
  <!-- The route is not served here (not deployed or not granted): the view shows nothing. -->
  <div v-if="!unavailable" class="market-view">
    <div class="d-flex align-center flex-wrap px-3 py-1" style="gap: var(--g-s-2);">
      <v-chip-group
        v-model="minAda"
        mandatory
        selected-class="text-primary"
        :aria-label="$t('marketViews.trades.minSize')"
      >
        <v-chip
          v-for="threshold in LARGE_TRADE_THRESHOLDS"
          :key="threshold"
          :value="threshold"
          size="small"
          variant="outlined"
          :data-testid="`trades-threshold-${threshold}`"
        >
          {{ $t('marketViews.trades.threshold', { amount: formatInt(threshold) }) }}
        </v-chip>
      </v-chip-group>
      <span class="market-view-note">{{ $t('marketViews.trades.note') }}</span>
    </div>

    <div v-if="failed && rows.length === 0" class="text-center py-6 market-view-muted" data-testid="trades-error">
      <v-icon size="large" class="mb-2">mdi-alert-circle-outline</v-icon>
      <div>{{ $t('marketViews.loadError') }}</div>
      <v-btn variant="text" size="small" color="primary" class="mt-1" @click="load()">{{ $t('common.retry') }}</v-btn>
    </div>

    <v-data-table-server
      v-else
      density="compact"
      class="transparent market-view-table"
      :headers="headers"
      :items="pageRows"
      item-value="key"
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
        <div class="text-center py-6 market-view-muted" data-testid="trades-empty">
          <v-icon size="large" class="mb-2">mdi-swap-horizontal</v-icon>
          <div>{{ $t('marketViews.trades.empty', { amount: formatInt(minAda) }) }}</div>
        </div>
      </template>

      <template v-slot:[`item.time`]="{ item }">
        <span class="market-view-cell" :title="new Date(item.time).toLocaleString()">{{ formatRelativeTime(item.time) }}</span>
      </template>

      <template v-slot:[`item.token`]="{ item }">
        <div class="d-flex align-center">
          <v-avatar size="22" class="mr-2">
            <img v-if="item.token.img" :src="item.token.img" :alt="item.token.ticker" />
            <v-icon v-else size="small">mdi-circle-outline</v-icon>
          </v-avatar>
          <span class="font-weight-bold market-view-cell-lg" :title="item.token.name">{{ item.token.ticker }}</span>
        </div>
      </template>

      <template v-slot:[`item.side`]="{ item }">
        <span class="market-view-cell" :class="item.side === 'BUY' ? 'delta-up' : 'delta-down'">
          {{ item.side === 'BUY' ? $t('market.buy') : $t('market.sell') }}
        </span>
      </template>

      <template v-slot:[`item.volumeAda`]="{ item }">
        <div class="d-flex flex-column">
          <span class="market-view-cell" data-testid="trades-value">{{ formatCompact(item.volumeAda) }} {{ nativeSymbol }}</span>
          <span v-if="adaToFiat(item.volumeAda)" class="market-view-note">{{ adaToFiat(item.volumeAda) }}</span>
        </div>
      </template>

      <template v-slot:[`item.dex`]="{ item }">
        <span class="market-view-cell">{{ dexLabel(item.dex) }}</span>
      </template>

      <template v-slot:[`item.trader`]="{ item }">
        <span v-if="item.trader" class="market-view-cell" :title="item.trader">{{ filters.truncate(item.trader) }}</span>
        <span v-else class="market-view-cell market-view-muted">—</span>
      </template>

      <template v-slot:[`item.txHash`]="{ item }">
        <ExplorerLink type="tx" :id="item.txHash" x-small />
      </template>
    </v-data-table-server>
  </div>
</template>

<script setup lang="ts">
import '@/shared/styles/compact-pagination.css';
import { computed, ref, watch } from 'vue';
import type { DataTableHeader } from 'vuetify';
import type { DexSwap } from '@/api/market-terminal-api';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { formatCompact, formatInt } from '@/shared/utils/format';
import { formatRelativeTime } from '@/shared/utils/relativeTime';
import filters from '@/shared/utils/filters';
import ExplorerLink from '@/shared/components/ExplorerLink.vue';
import { dexLabel, matchesSearch, useMarketViewTokens, type TokenLabel } from '@/modules/market/composables/useMarketViewTokens';
import {
  LARGE_TRADE_THRESHOLDS, LARGE_TRADES_REFRESH_MS, tradeKey, useMarketViewLargeTrades,
} from '@/modules/market/composables/useMarketViewLargeTrades';
import { useMarketViewPolling } from '@/modules/market/composables/useMarketViewPolling';

const props = withDefaults(defineProps<{
  /** The card's shared search box: filters by the token's ticker, name or unit. */
  searchTerm?: string;
}>(), { searchTerm: '' });

const emit = defineEmits<{
  (e: 'token-click', unit: string): void;
}>();

interface TradeRow {
  key: string;
  /** Milliseconds. */
  time: number;
  token: TokenLabel;
  side: DexSwap['type'];
  volumeAda: number;
  dex: string;
  /** The trader's stake address when the engine attributed the trade. */
  trader: string | null;
  txHash: string;
}

const PAGE_SIZE = 25;

const { t } = useTranslation();
const { tokenLabel, adaToFiat } = useMarketViewTokens();
const { currencySymbol: nativeSymbol } = useNativeCurrency();
const { minAda, trades, loading, failed, unavailable, load } = useMarketViewLargeTrades();
useMarketViewPolling(load, LARGE_TRADES_REFRESH_MS);

const currentPage = ref(1);

const rows = computed<TradeRow[]>(() => trades.value
  .map(trade => ({
    key: tradeKey(trade),
    time: (trade.blockTime || 0) * 1000,
    token: tokenLabel(trade.assetId),
    side: trade.type,
    volumeAda: trade.volumeAda ?? 0,
    dex: trade.dex,
    trader: trade.trader?.stakeAddress || null,
    txHash: trade.txHash,
  }))
  .filter(row => matchesSearch(props.searchTerm, row.token.ticker, row.token.name, row.token.unit)));
const totalPages = computed(() => Math.max(1, Math.ceil(rows.value.length / PAGE_SIZE)));
const pageRows = computed(() => rows.value.slice((currentPage.value - 1) * PAGE_SIZE, currentPage.value * PAGE_SIZE));

watch([() => props.searchTerm, minAda], () => { currentPage.value = 1; });

const headers = computed<DataTableHeader[]>(() => [
  { title: t('market.time'), key: 'time', sortable: false, width: '80px' },
  { title: t('market.token'), key: 'token', sortable: false },
  { title: t('marketViews.side'), key: 'side', sortable: false, width: '60px' },
  { title: t('market.value'), key: 'volumeAda', sortable: false, width: '110px' },
  { title: t('market.dex'), key: 'dex', sortable: false, width: '110px', headerProps: { class: 'hidden-sm-and-down' }, cellProps: { class: 'hidden-sm-and-down' } },
  { title: t('marketViews.trades.trader'), key: 'trader', sortable: false, width: '130px', headerProps: { class: 'hidden-md-and-down' }, cellProps: { class: 'hidden-md-and-down' } },
  { title: '', key: 'txHash', sortable: false, width: '36px' },
]);

function handleRowClick(_event: Event, { item }: { item: TradeRow }) {
  emit('token-click', item.token.unit);
}
</script>

<style scoped src="./marketViews.css"></style>
