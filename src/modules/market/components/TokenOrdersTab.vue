<template>
  <div class="token-orders" data-test="token-orders">
    <div class="d-flex align-center mb-2">
      <span class="text-caption text--secondary font-weight-medium">{{ $t('tokenInsights.yourOrders') }}</span>
      <v-spacer />
      <v-btn v-if="swapEnabled" size="x-small" variant="text" color="primary" data-test="token-orders-manage" @click="openSwapDialog()">
        {{ $t('marketViews.orders.manage') }}
        <v-icon size="x-small" class="ml-1">mdi-arrow-right</v-icon>
      </v-btn>
    </div>

    <div v-if="!rows.length" class="text-center py-4 text--secondary text-caption" data-test="token-orders-empty">
      {{ $t('tokenInsights.noOrders') }}
    </div>

    <div v-for="row in rows" :key="row.key" class="order-card" :class="{ 'order-open': row.open }" data-test="token-order-row">
      <div class="order-line">
        <span :class="row.side === 'BUY' ? 'delta-up' : 'delta-down'" class="order-side">
          {{ row.side === 'BUY' ? $t('market.buy') : $t('market.sell') }}
        </span>
        <span class="order-dim">{{ $t(row.typeKey) }}</span>
        <v-spacer />
        <span class="order-status" :class="{ 'order-status-open': row.open }">{{ $t(row.statusKey) }}</span>
      </div>
      <div class="order-line order-mono">
        <span>{{ row.offer }}</span>
        <v-icon size="x-small" class="order-dim">mdi-arrow-right</v-icon>
        <span>{{ row.request }}</span>
      </div>
      <div class="order-line order-dim">
        <span>{{ $t('market.price') }} <span class="order-mono">{{ row.price }}</span></span>
        <v-spacer />
        <span>{{ formatDexLabel(row.dex) }}</span>
        <span>·</span>
        <span>{{ row.when }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { DexOrder } from '@/api/market-terminal-api';
import { orderSideUnit } from '@/modules/market/composables/useTokenOrders';
import { formatDexLabel } from '@/modules/market/composables/useTokenInsightFormat';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useQuickActionDialogs } from '@/shared/composables/useQuickActionDialogs';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { formatPriceRaw, formatTokenQuantity } from '@/shared/utils/format';
import timeAgo from '@/plugins/time';

const props = defineProps<{
  orders: DexOrder[];
  /** The drawer's token (policy id + hex name), its ticker and decimals (null when unknown). */
  unit: string;
  ticker: string;
  decimals: number | null;
}>();

const { t } = useTranslation();
const { currencyTicker } = useNativeCurrency();

const LOVELACE_DECIMALS = 6;

const TYPE_KEYS: Record<DexOrder['executionType'], string> = {
  MARKET: 'perpetuals.orderTypeMarket',
  LIMIT: 'perpetuals.orderTypeLimit',
  STOP_LOSS: 'tokenInsights.executionStopLoss',
  OCO: 'tokenInsights.executionOco',
};

const STATUS_KEYS: Record<DexOrder['status'], string> = {
  OPEN: 'tokenInsights.statusOpen',
  FILLED: 'tokenInsights.statusFilled',
  CANCELLED: 'tokenInsights.statusCancelled',
  UNKNOWN: 'common.unknown',
};

interface Side { label: string; whole: number | null; isAda: boolean }

/** A raw order amount in whole units, labelled; whole is null when the asset's decimals are unknown. */
function sideOf(policyId: string, assetName: string, raw: number): Side {
  const unit = orderSideUnit(policyId, assetName);
  if (unit === 'lovelace') {
    const whole = raw / 10 ** LOVELACE_DECIMALS;
    return { whole, isAda: true, label: `${formatTokenQuantity(whole, LOVELACE_DECIMALS)} ${currencyTicker.value}` };
  }
  if (unit === props.unit && props.decimals != null) {
    const whole = raw / 10 ** props.decimals;
    return { whole, isAda: false, label: `${formatTokenQuantity(whole, props.decimals)} ${props.ticker}` };
  }
  // Another token (a token-to-token order), or this one with unknown decimals: raw units.
  const name = unit === props.unit ? props.ticker : t('tokenInsights.otherToken');
  return { whole: null, isAda: false, label: `${formatTokenQuantity(raw, 0)} ${name}` };
}

/**
 * ADA per whole token, worked out from the order's own amounts so its unit is known (the
 * engine's `price` field does not say which side it is quoted in). '—' for a token-to-token
 * order or unknown decimals.
 */
function priceOf(offer: Side, request: Side): string {
  const ada = offer.isAda ? offer : request.isAda ? request : null;
  const token = offer.isAda ? request : offer;
  if (!ada || token.isAda || token.whole == null || token.whole <= 0 || ada.whole == null) return '—';
  return `${formatPriceRaw(ada.whole / token.whole)} ${currencyTicker.value}`;
}

const rows = computed(() => props.orders.map(order => {
  const offer = sideOf(order.offerPolicyId, order.offerAssetName, order.offerAmount);
  const request = sideOf(order.requestPolicyId, order.requestAssetName, order.requestAmount);
  return {
    key: `${order.txHash}#${order.outputIndex}`,
    side: order.orderType,
    typeKey: TYPE_KEYS[order.executionType] ?? 'common.unknown',
    statusKey: STATUS_KEYS[order.status] ?? 'common.unknown',
    open: order.status === 'OPEN',
    offer: offer.label,
    request: request.label,
    price: priceOf(offer, request),
    dex: order.dex,
    when: order.blockTime ? timeAgo.format(new Date(order.blockTime * 1000)) : '—',
  };
}));

/**
 * Orders are managed (and cancelled) where they are made: the Swap widget, opened as the header's
 * Swap quick action opens it (QuickActionsBox hosts the dialog on every dashboard page).
 */
const { openSwapDialog } = useQuickActionDialogs();
const swapEnabled = computed(() => featureFlagsStore.isSwapEnabled());
</script>

<style scoped>
.token-orders {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.order-card {
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
  padding: 8px 10px;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.order-card.order-open { border-color: var(--g-hairline-2); }
.order-line {
  display: flex;
  align-items: center;
  gap: 6px;
}
.order-side { font-weight: 600; }
.order-dim { color: var(--g-text-3); font-size: 11px; }
.order-mono { font-family: var(--g-font-mono); color: var(--g-text-2); }
.order-status { color: var(--g-text-3); font-size: 11px; }
.order-status-open { color: var(--g-text-1); font-weight: 600; }
</style>
