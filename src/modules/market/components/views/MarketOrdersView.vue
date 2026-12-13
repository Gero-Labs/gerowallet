<template>
  <!-- The route is not served here (not deployed or not granted): the view shows nothing. -->
  <div v-if="!unavailable" class="market-view">
    <div class="d-flex align-center px-3 py-1">
      <v-spacer />
      <v-btn
        v-if="swapEnabled"
        variant="text"
        size="x-small"
        color="primary"
        data-testid="orders-manage-link"
        @click="openSwapDialog()"
      >
        {{ $t('marketViews.orders.manage') }}
        <v-icon size="x-small" class="ml-1">mdi-arrow-right</v-icon>
      </v-btn>
    </div>

    <div v-if="failed && rows.length === 0" class="text-center py-6 market-view-muted" data-testid="orders-error">
      <v-icon size="large" class="mb-2">mdi-alert-circle-outline</v-icon>
      <div>{{ $t('marketViews.loadError') }}</div>
      <v-btn variant="text" size="small" color="primary" class="mt-1" @click="load()">{{ $t('common.retry') }}</v-btn>
    </div>

    <v-data-table-server
      v-else
      density="compact"
      class="transparent market-view-table"
      :headers="headers"
      :items="rows"
      item-value="key"
      :items-length="rows.length"
      :items-per-page="-1"
      hide-default-footer
      :loading="loading"
      :header-props="{ 'sort-icon': 'mdi-menu-up' }"
      @click:row="handleRowClick"
    >
      <template v-slot:body.append>
        <tr v-if="totalPages > 1" class="no-hover">
          <td :colspan="headers.length" class="text-center pa-0 ma-0">
            <v-pagination
              :model-value="page + 1"
              :length="totalPages"
              :total-visible="6"
              class="compact-pagination ma-0"
              @update:model-value="goToPage"
            />
          </td>
        </tr>
      </template>

      <template v-slot:no-data>
        <div class="text-center py-6 market-view-muted" data-testid="orders-empty">
          <v-icon size="large" class="mb-2">mdi-swap-horizontal</v-icon>
          <div>{{ $t('marketViews.orders.empty') }}</div>
        </div>
      </template>

      <template v-slot:[`item.pair`]="{ item }">
        <div class="d-flex align-center">
          <v-avatar size="22" class="mr-2">
            <img v-if="item.token.img" :src="item.token.img" :alt="item.token.ticker" />
            <v-icon v-else size="small">mdi-circle-outline</v-icon>
          </v-avatar>
          <span class="font-weight-bold market-view-cell-lg">{{ item.offer.ticker }}</span>
          <v-icon size="x-small" class="mx-1">mdi-arrow-right</v-icon>
          <span class="font-weight-bold market-view-cell-lg">{{ item.request.ticker }}</span>
        </div>
      </template>

      <template v-slot:[`item.executionType`]="{ item }">
        <span class="market-view-cell">{{ $t(`marketViews.orders.executionType.${item.executionType}`) }}</span>
      </template>

      <template v-slot:[`item.side`]="{ item }">
        <span class="market-view-cell" :class="item.side === 'BUY' ? 'delta-up' : 'delta-down'">
          {{ item.side === 'BUY' ? $t('market.buy') : $t('market.sell') }}
        </span>
      </template>

      <template v-slot:[`header.priceAda`]="{ column }">
        <v-tooltip location="top" :open-delay="300" content-class="custom-tooltip">
          <template v-slot:activator="{ props: activatorProps }">
            <span v-bind="activatorProps">{{ column.title }}</span>
          </template>
          {{ $t('marketViews.orders.priceHint') }}
        </v-tooltip>
      </template>
      <template v-slot:[`item.priceAda`]="{ item }">
        <span class="market-view-cell">{{ item.priceAda != null ? `${formatPriceRaw(item.priceAda)} ${nativeSymbol}` : '—' }}</span>
      </template>

      <template v-slot:[`item.offerAmount`]="{ item }">
        <span class="market-view-cell" data-testid="orders-gives">{{ amountText(item.offerAmount, item.offer.ticker) }}</span>
      </template>
      <template v-slot:[`item.requestAmount`]="{ item }">
        <span class="market-view-cell">{{ amountText(item.requestAmount, item.request.ticker) }}</span>
      </template>

      <template v-slot:[`item.dex`]="{ item }">
        <span class="market-view-cell">{{ dexLabel(item.dex) }}</span>
      </template>

      <template v-slot:[`item.placedAt`]="{ item }">
        <span class="market-view-cell" :title="new Date(item.placedAt).toLocaleString()">{{ formatRelativeTime(item.placedAt) }}</span>
      </template>

      <template v-slot:[`item.status`]="{ item }">
        <div class="d-flex align-center">
          <v-chip size="x-small" label class="market-view-chip" :class="{ 'market-view-chip-open': item.status === 'OPEN' }">
            {{ $t(`marketViews.orders.status.${item.status}`) }}
          </v-chip>
          <ExplorerLink type="tx" :id="item.txHash" x-small />
        </div>
      </template>
    </v-data-table-server>
  </div>
</template>

<script setup lang="ts">
import '@/shared/styles/compact-pagination.css';
import { computed } from 'vue';
import type { DataTableHeader } from 'vuetify';
import type { DexOrder } from '@/api/market-terminal-api';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useQuickActionDialogs } from '@/shared/composables/useQuickActionDialogs';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { formatPriceRaw } from '@/shared/utils/format';
import { formatRelativeTime } from '@/shared/utils/relativeTime';
import ExplorerLink from '@/shared/components/ExplorerLink.vue';
import {
  dexLabel, formatAmount, matchesSearch, useMarketViewTokens, wholeAmount, type TokenLabel,
} from '@/modules/market/composables/useMarketViewTokens';
import {
  offerUnit, orderKey, orderPriceAda, orderTokenUnit, requestUnit, useMarketViewOrders,
} from '@/modules/market/composables/useMarketViewOrders';

const props = withDefaults(defineProps<{
  /** The card's shared search box: filters by either side's ticker, name or unit. */
  searchTerm?: string;
}>(), { searchTerm: '' });

const emit = defineEmits<{
  (e: 'token-click', unit: string): void;
}>();

interface OrderRow {
  key: string;
  txHash: string;
  offer: TokenLabel;
  request: TokenLabel;
  /** The side a click opens and the avatar shows. */
  token: TokenLabel;
  tokenUnit: string;
  executionType: DexOrder['executionType'];
  side: DexOrder['orderType'];
  priceAda: number | null;
  offerAmount: number | null;
  requestAmount: number | null;
  dex: string;
  /** Milliseconds. */
  placedAt: number;
  status: DexOrder['status'];
}

const { t } = useTranslation();
// The Swap widget, opened as the header's Swap quick action opens it (QuickActionsBox hosts it).
const { openSwapDialog } = useQuickActionDialogs();
const { tokenLabel } = useMarketViewTokens();
const { currencySymbol: nativeSymbol } = useNativeCurrency();
const { orders, loading, failed, unavailable, page, totalPages, load } = useMarketViewOrders();

const hideBalances = computed(() => walletStore.config?.hideBalances || false);
const swapEnabled = computed(() => featureFlagsStore.isSwapEnabled());

const rows = computed<OrderRow[]>(() => orders.value
  .map((order) => {
    const offer = tokenLabel(offerUnit(order));
    const request = tokenLabel(requestUnit(order));
    const tokenUnit = orderTokenUnit(order);
    return {
      key: orderKey(order),
      txHash: order.txHash,
      offer,
      request,
      token: tokenUnit === request.unit ? request : offer,
      tokenUnit,
      executionType: order.executionType,
      side: order.orderType,
      priceAda: orderPriceAda(order, offer, request),
      offerAmount: wholeAmount(order.offerAmount, offer.decimals),
      requestAmount: wholeAmount(order.requestAmount, request.decimals),
      dex: order.dex,
      placedAt: (order.blockTime || 0) * 1000,
      status: order.status,
    };
  })
  .filter(row => matchesSearch(props.searchTerm,
    row.offer.ticker, row.offer.name, row.offer.unit, row.request.ticker, row.request.name, row.request.unit)));

const headers = computed<DataTableHeader[]>(() => [
  { title: t('marketViews.pair'), key: 'pair', sortable: false },
  { title: t('market.type'), key: 'executionType', sortable: false, width: '70px' },
  { title: t('marketViews.side'), key: 'side', sortable: false, width: '60px' },
  { title: t('market.price'), key: 'priceAda', sortable: false, width: '100px' },
  { title: t('marketViews.orders.gives'), key: 'offerAmount', sortable: false, width: '110px' },
  { title: t('marketViews.orders.gets'), key: 'requestAmount', sortable: false, width: '110px', headerProps: { class: 'hidden-sm-and-down' }, cellProps: { class: 'hidden-sm-and-down' } },
  { title: t('market.dex'), key: 'dex', sortable: false, width: '100px', headerProps: { class: 'hidden-md-and-down' }, cellProps: { class: 'hidden-md-and-down' } },
  { title: t('marketViews.orders.placed'), key: 'placedAt', sortable: false, width: '80px' },
  { title: t('common.status'), key: 'status', sortable: false, width: '110px' },
]);

/** Amounts are the wallet's own: masked like every balance when balances are hidden. */
function amountText(amount: number | null, ticker: string): string {
  if (hideBalances.value) return '••••••';
  return amount == null ? '—' : `${formatAmount(amount)} ${ticker}`;
}

function handleRowClick(_event: Event, { item }: { item: OrderRow }) {
  emit('token-click', item.tokenUnit);
}

function goToPage(pageNumber: number) {
  void load(pageNumber - 1);
}
</script>

<style scoped src="./marketViews.css"></style>
