<template>
  <!-- The Solana hero: the same `.portfolio-split-root` shape as Cardano's PortfolioChart
       and MidnightPortfolioChart, a metrics panel (30%) beside a chart (70%). The chart is
       SOL's price: a Solana wallet's history carries no balance changes to draw. -->
  <div class="portfolio-split-root" data-test="sol-balance">
    <div class="portfolio-metrics-panel glass-panel">
      <div class="portfolio-label t-label">{{ $t('dashboard.portfolio') }}</div>

      <div class="portfolio-amount">
        <span v-if="hideBalances" class="portfolio-amount-masked">••••••</span>
        <v-skeleton-loader v-else-if="lamports === null" type="heading" width="150" />
        <!-- SOL and every priced token, in the wallet's currency (Mainnet: useSolanaTokenInfo) -->
        <span v-else-if="totalUsd !== null" class="g-num" data-test="sol-balance-fiat">{{ formatValue(totalUsd) }}</span>
        <span v-else class="g-num" data-test="sol-balance-value">
          {{ formatSol(lamports) }} <span class="currency-symbol">{{ ticker }}</span>
        </span>
      </div>

      <div v-if="address" class="address-section">
        <CopyButton :title="shortAddress" :value="address" x-small />
      </div>

      <v-divider class="my-1 metrics-divider" />

      <div class="pnl-column">
        <div class="pnl-item">
          <span class="pnl-label">{{ ticker }}</span>
          <span class="pnl-value" data-test="sol-balance-sol">
            {{ hideBalances ? '••••' : lamports === null ? '—' : `${formatSol(lamports)} ${ticker}` }}
          </span>
        </div>
        <div class="pnl-item">
          <span class="pnl-label">{{ $t('solana.tokens') }}</span>
          <span class="pnl-value">{{ tokenCount }}</span>
        </div>
        <div class="pnl-item">
          <span class="pnl-label">{{ $t('assets.collectibles') }}</span>
          <span class="pnl-value">{{ nftCount }}</span>
        </div>
      </div>

      <span v-if="!isMainnet" class="t-caption devnet-note">{{ $t('solana.devnetNotice') }}</span>
    </div>

    <div class="portfolio-chart-panel">
      <SolanaPriceChart />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import CopyButton from '@/shared/components/CopyButton.vue';
import SolanaPriceChart from './SolanaPriceChart.vue';
import { walletStore } from '@/stores/walletStore';
import { Network } from '@/models/types';
import networks from '@/utils/networks';
import { formatSol, parseRawAmount } from '@/chains/solana/solanaAmount';
import { useSolanaTokenInfo } from '@/shared/composables/useSolanaTokenInfo';
import { useSolanaNfts } from '@/shared/composables/useSolanaNfts';

const networkName = computed(() => walletStore.loggedWallet?.network ?? '');
const isMainnet = computed(() => networkName.value === Network.MAINNET);
const ticker = computed(() => networks.resolveCurrencyTicker(walletStore.loggedWallet?.chain, networkName.value));
const address = computed(() => walletStore.loggedWallet?.publicKey ?? '');
const shortAddress = computed(() => (address.value.length > 16 ? `${address.value.slice(0, 8)}…${address.value.slice(-6)}` : address.value));
const hideBalances = computed(() => walletStore.config?.hideBalances || false);

/** null until Gero Sync has reported: never shown as 0. */
const lamports = computed<bigint | null>(() => {
  const raw = walletStore.solana?.lamports;
  return raw == null ? null : parseRawAmount(raw);
});

const { holdings, totalUsd, formatValue } = useSolanaTokenInfo();
const tokenCount = computed(() => holdings.value.length);
const { count: nftCount } = useSolanaNfts();
</script>

<style scoped>
/* Layout grammar of PortfolioChart.vue / MidnightPortfolioChart.vue. */
.portfolio-split-root {
  display: flex;
  gap: 6px;
  height: 100%;
}

/* Surface from the shared .glass-panel material; only layout here. */
.portfolio-metrics-panel {
  flex: 0 0 30%;
  min-width: 0;
  padding: 6px 10px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.portfolio-label {
  color: var(--g-text-3);
  margin-bottom: 2px;
}

.portfolio-amount {
  font-size: 1.4rem;
  font-weight: 600;
  color: var(--g-text-1);
  display: inline-flex;
  align-items: baseline;
  gap: 0.1em;
  margin-bottom: 4px;
}

.portfolio-amount-masked {
  letter-spacing: 2px;
  opacity: 0.5;
}

.currency-symbol {
  font-weight: 600;
  margin-left: 0.2em;
  font-size: 0.9em;
  color: var(--g-text-2);
}

.address-section {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 2px;
}

.metrics-divider {
  opacity: 0.15;
}

.pnl-column {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pnl-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.pnl-label {
  font-size: 11px;
  color: var(--g-text-3);
  white-space: nowrap;
}

.pnl-value {
  font-family: var(--g-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.devnet-note {
  margin-top: auto;
}

.portfolio-chart-panel {
  flex: 1 1 70%;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
</style>
