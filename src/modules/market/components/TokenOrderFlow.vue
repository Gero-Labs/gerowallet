<template>
  <!-- Until the flows route answers (and wherever it is not deployed) the drawer keeps today's bar. -->
  <BuySellVolume
    v-if="state !== 'ready'"
    :policy-id="policyId"
    :asset-name="assetName"
  />
  <div v-else class="token-flow" data-test="token-order-flow">
    <div class="d-flex align-center mb-2">
      <v-tooltip location="bottom" :open-delay="300" content-class="custom-tooltip">
        <template v-slot:activator="{ props: activatorProps }">
          <span class="text-caption text--secondary font-weight-medium" v-bind="activatorProps">
            {{ $t('tokenInsights.orderFlow') }}
          </span>
        </template>
        <span>{{ $t('tokenInsights.orderFlowTooltip') }}</span>
      </v-tooltip>
      <v-spacer />
      <div class="flow-windows" role="group" :aria-label="$t('tokenInsights.orderFlowWindow')">
        <button
          v-for="w in FLOW_WINDOWS"
          :key="w"
          type="button"
          class="flow-window"
          :class="{ active: flowWindow === w }"
          :aria-pressed="flowWindow === w"
          :data-test="`flow-window-${w}`"
          @click="setWindow(w)"
        >{{ $t(windowLabelKey(w)) }}</button>
      </div>
    </div>

    <div v-if="loading" class="d-flex justify-center py-3">
      <v-progress-circular indeterminate size="18" color="primary" />
    </div>

    <div v-else-if="failed" class="text-center py-3 text--secondary text-caption">
      {{ $t('market.na') }}
    </div>

    <div v-else-if="!flow || shares.totalAda === 0" class="text-center py-3 text--secondary text-caption" data-test="flow-empty">
      {{ $t('tokenInsights.noFlow') }}
    </div>

    <template v-else>
      <div class="volume-bar-container">
        <div class="volume-bar">
          <div class="buy-bar" :style="{ width: shares.buyPct + '%' }"></div>
          <div class="sell-bar" :style="{ width: shares.sellPct + '%' }"></div>
        </div>
        <div class="bar-labels">
          <span class="buy-label" data-test="flow-buy-pct">{{ shares.buyPct.toFixed(0) }}%</span>
          <span class="sell-label" data-test="flow-sell-pct">{{ shares.sellPct.toFixed(0) }}%</span>
        </div>
      </div>

      <div class="volume-stats">
        <div class="stat-item">
          <span class="stat-dot buy-dot"></span>
          <span class="stat-label">{{ $t('market.buy') }}</span>
          <span class="stat-value">{{ formatCompact(flow.buyVolumeAda) }} {{ currencySymbol }}</span>
          <span class="stat-count">({{ formatInt(flow.buys) }})</span>
        </div>
        <div class="stat-item">
          <span class="stat-dot sell-dot"></span>
          <span class="stat-label">{{ $t('market.sell') }}</span>
          <span class="stat-value">{{ formatCompact(flow.sellVolumeAda) }} {{ currencySymbol }}</span>
          <span class="stat-count">({{ formatInt(flow.sells) }})</span>
        </div>
      </div>

      <div class="flow-facts">
        <div class="flow-fact">
          <span class="stat-label">{{ $t('tokenInsights.netFlow') }}</span>
          <span class="stat-value">
            <span class="g-num" :class="shares.netPct >= 0 ? 'delta-up' : 'delta-down'" data-test="flow-net">
              {{ formatSignedChange(shares.netPct) }}
            </span>
            {{ formatCompact(Math.abs(flow.netFlowAda)) }} {{ currencySymbol }}
          </span>
        </div>
        <div class="flow-fact">
          <span class="stat-label">{{ $t('tokenInsights.buyers') }}</span>
          <span class="stat-value">{{ formatInt(flow.buyers) }}</span>
        </div>
        <div class="flow-fact">
          <span class="stat-label">{{ $t('tokenInsights.sellers') }}</span>
          <span class="stat-value">{{ formatInt(flow.sellers) }}</span>
        </div>
      </div>

      <div v-if="flow.bySize?.length" class="flow-sizes">
        <div class="flow-size-row flow-size-head">
          <span>{{ $t('common.labelParens', { label: $t('tokenInsights.tradeSize'), value: currencySymbol }) }}</span>
          <span class="text-right">{{ $t('market.buy') }}</span>
          <span class="text-right">{{ $t('market.sell') }}</span>
          <span class="text-right">{{ $t('perpetuals.trades') }}</span>
        </div>
        <div v-for="b in flow.bySize" :key="b.bucket" class="flow-size-row" data-test="flow-size-row">
          <span>{{ b.bucket }}</span>
          <span class="text-right">{{ formatCompact(b.buyVolumeAda) }}</span>
          <span class="text-right">{{ formatCompact(b.sellVolumeAda) }}</span>
          <span class="text-right">{{ formatInt(b.trades) }}</span>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { MarketWindow } from '@/api/market-terminal-api';
import BuySellVolume from './BuySellVolume.vue';
import { FLOW_WINDOWS, flowShares, useTokenFlows } from '@/modules/market/composables/useTokenFlows';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { formatCompact, formatInt, formatSignedChange } from '@/shared/utils/format';

const props = defineProps<{
  policyId: string;
  assetName: string;
}>();

const { currencySymbol } = useNativeCurrency();
const assetId = computed(() => props.policyId + props.assetName);
const { flowWindow, state, flow, loading, failed, setWindow } = useTokenFlows(assetId);

const shares = computed(() => flowShares(flow.value ?? { buyVolumeAda: 0, sellVolumeAda: 0, netFlowAda: 0 }));

function windowLabelKey(w: MarketWindow): string {
  return w === '24h' ? 'market.change24h' : w === '7d' ? 'market.change7d' : 'market.change30d';
}
</script>

<style scoped>
.token-flow {
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
  padding: 12px;
}

.flow-windows {
  display: flex;
  align-items: center;
  gap: 1px;
  background: var(--g-hairline-1);
  border-radius: 4px;
  padding: 1px;
}
.flow-window {
  font-size: 11px;
  font-weight: 500;
  padding: 2px 6px;
  border-radius: 4px;
  cursor: pointer;
  color: var(--g-text-3);
  background: transparent;
  border: none;
  transition: color 0.15s, background 0.15s;
}
.flow-window:hover { color: var(--g-text-2); }
.flow-window.active {
  color: var(--g-text-1);
  background: var(--g-hairline-2);
}

/* Bar and stats: the buy-vs-sell block's look, so the flow block reads as that block grown. */
.volume-bar-container { margin-bottom: 8px; }
.volume-bar {
  display: flex;
  height: 8px;
  border-radius: 4px;
  overflow: hidden;
  background: var(--g-hairline-1);
}
.buy-bar { background: var(--g-success); transition: width 0.4s ease; min-width: 2px; }
.sell-bar { background: var(--g-error); transition: width 0.4s ease; min-width: 2px; }
.bar-labels {
  display: flex;
  justify-content: space-between;
  margin-top: 4px;
  font-size: 11px;
  font-weight: 600;
  font-family: var(--g-font-mono);
}
.buy-label { color: var(--g-success); }
.sell-label { color: var(--g-error); }

.volume-stats,
.flow-facts {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}
.flow-facts {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--g-hairline-1);
}
.stat-item,
.flow-fact {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
}
.stat-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}
.buy-dot { background: var(--g-success); }
.sell-dot { background: var(--g-error); }
.stat-label { color: var(--g-text-3); font-size: 11px; }
.stat-value {
  color: var(--g-text-1);
  font-family: var(--g-font-mono);
  font-weight: 500;
}
.stat-count { color: var(--g-text-3); font-size: 11px; }

.flow-sizes {
  margin-top: 8px;
  font-size: 11px;
  font-family: var(--g-font-mono);
}
.flow-size-row {
  display: grid;
  grid-template-columns: 1.2fr 1fr 1fr 0.8fr;
  gap: 4px;
  padding: 2px 0;
  color: var(--g-text-2);
}
.flow-size-head {
  color: var(--g-text-3);
  font-family: var(--g-font-ui);
  border-bottom: 1px solid var(--g-hairline-1);
}
</style>
