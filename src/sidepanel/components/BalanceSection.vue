<template>
  <div class="balance-section">
    <div class="balance-label t-label grey--text">
      {{ $t('miniGero.portfolioValue') }}
    </div>
    <!-- While Midnight data is rebuilt the balance is the last one the wallet knew: greyed (.g-stale). -->
    <div class="balance-row" :class="{ 'g-stale': midnightStale }">
      <transition name="balance-fade" mode="out-in">
        <span v-if="hideBalances" key="masked" class="balance-amount text-h5 white--text font-weight-bold" style="opacity: 0.5">{{ getCurrencySymbol() }}•••</span>
        <v-skeleton-loader v-else-if="isMidnight && midnightLoading" key="loading" type="heading" width="140" />
        <span v-else key="visible" class="balance-amount balance-amount--value text-h5 font-weight-bold">{{ formattedBalance }}</span>
      </transition>
    </div>
    <div class="balance-sub text-caption" :class="changeColor">
      <template v-if="isMidnight">
        <span v-if="!midnightLoading">
          {{ hideBalances ? '••••••' : formattedDustBalance }} {{ dustTicker }}
        </span>
        <span v-if="nightChange24h !== null" class="ml-2">
          <v-icon size="x-small" :color="nightChange24h >= 0 ? 'success' : 'error'">
            {{ nightChange24h >= 0 ? 'mdi-arrow-up' : 'mdi-arrow-down' }}
          </v-icon>
          {{ Math.abs(nightChange24h).toFixed(2) }}%
        </span>
      </template>
      <template v-else>
        <span v-if="isBitcoin">
          {{ hideBalances ? '••••••' : formatBtc(bitcoinSats) }} {{ currencyTicker }}
        </span>
        <span v-else-if="adaBalance !== null && !showsPlainAda()">
          {{ hideBalances ? '••••••' : formattedAdaBalance }} {{ currencyTicker }}
        </span>
        <span v-if="priceChange !== null" class="ml-2">
          <v-icon size="x-small" :color="priceChange >= 0 ? 'success' : 'error'">
            {{ priceChange >= 0 ? 'mdi-arrow-up' : 'mdi-arrow-down' }}
          </v-icon>
          {{ Math.abs(priceChange).toFixed(2) }}%
        </span>
      </template>
    </div>
    <!-- Unconfirmed coins are in the balance: they are the user's, only not spendable yet. -->
    <div v-if="unconfirmedSats > 0n" class="balance-breakdown t-caption g-num">
      {{ hideBalances ? '••••••' : $t('bitcoin.unconfirmedSpendLater', { amount: `${formatBtc(unconfirmedSats)} ${currencyTicker}` }) }}
    </div>
    <!-- While Midnight data is rebuilt: the block the last-known balance is from. -->
    <div v-if="midnightStale && snapshotHeight > 0" class="balance-refresh-caption t-caption g-num" data-test="midnight-refresh-caption">
      {{ $t('midnight.dataPaused.caption', { block: snapshotHeightLabel, age: snapshotAge }) }}
    </div>
    <div v-if="isMidnight && showNightBreakdown" class="balance-breakdown t-caption g-num">
      {{ hideBalances ? '••••••' : nightBreakdownText }}
    </div>
    <!-- The private-note scan runs in the background; once a dApp prompt or
         the dashboard has started it, this is where mini-Gero shows it moving. -->
    <div v-if="isMidnight && privateScanning" class="private-scan t-caption g-num" role="status">
      <div class="private-scan-bar"><div class="private-scan-fill" :style="{ width: `${privateScanPercent}%` }"></div></div>
      <span>{{ $t('midnight.privateBalances.miniScanning', { percent: privateScanPercent }) }}</span>
    </div>
    <v-btn
      v-if="showBuySell"
      rounded
      size="small"
      class="buy-sell-btn mt-3 geroButton"
      @click="$emit('buy-sell')"
    >
      <v-icon size="small" start>mdi-swap-horizontal</v-icon>
      {{ $t('miniGero.buySell', { ticker: currencyTicker }) }}
    </v-btn>
  </div>
</template>

<script setup lang="ts">
import { computed, watch } from 'vue';
import { walletStore } from '@/stores/walletStore';
import { priceStore } from '@/stores/priceStore';
import { useMarketData } from '@/modules/market/composables/useMarketData';
import { useHoldingsValuation } from '@/shared/composables/useHoldingsValuation';
import { useMidnightLoading } from '@/shared/composables/useMidnightLoading';
import { useMidnightRefresh } from '@/shared/composables/useMidnightRefresh';
import { useMidnightDataFreshness } from '@/shared/composables/useMidnightDataFreshness';
import { useNightFiat } from '@/shared/composables/useNightFiat';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { showsPlainAda } from '@/shared/utils/adaDisplay';
import { formatBtc, formatMoney } from '@/shared/utils/format';
import { privateSyncPercent } from '@/chains/midnight/midnightPrivateSyncProgress';
import { useTranslation } from '@/shared/composables/useTranslation';
import { midnightStore } from '@/stores/midnightStore';
import { Blockchain, Network } from '@/models/types';
import { MIDNIGHT_DECIMALS } from '@/chains/midnight/midnightTypes';
import { useBitcoinHolding } from '../composables/useBitcoinHolding';
import { useChainContext } from '../composables/useChainContext';

defineEmits<{
  (e: 'buy-sell'): void;
}>();

const { t } = useTranslation();
const { networkInfo } = useChainContext();
const { convertFiat, getCurrencySymbol } = useCurrencyConverter();
const currencyTicker = computed(() => networkInfo.value?.currencyTicker || 'ADA');
const showBuySell = computed(() => !!networkInfo.value?.buySupport);
const hideBalances = computed(() => walletStore.config?.hideBalances || false);
const { adaData } = useMarketData();

// Portfolio value comes from the SAME composable the dashboard uses —
// mini-Gero must mirror the dashboard's numbers exactly (house rule). The
// old local re-implementation here lacked the token-registry price fallback and
// drifted from the dashboard whenever a token was only priced there.
const { totals, adaBalance, nativePriceUsd } = useHoldingsValuation();

// Bitcoin's coins and price are not in the valuation above, which reads Cardano UTxOs.
const { isBitcoin, sats: bitcoinSats, unconfirmedSats, priceUsd: btcPriceUsd, change24h: btcChange24h, valueUsd: bitcoinValueUsd } = useBitcoinHolding();

const priceChange = computed<number | null>(() => {
  if (isBitcoin.value) return btcChange24h.value;
  return adaData.value?.priceChange24h ?? priceStore.adaUsd?.priceChangePercentage ?? null;
});

// ── Midnight branch — mirror the dashboard's Midnight data, not Cardano's ────
const isMidnight = computed(() => walletStore.loggedWallet?.chain === Blockchain.MIDNIGHT);
const isMidnightMainnet = computed(() => isMidnight.value && walletStore.loggedWallet?.network === Network.MAINNET);
const midnightLoading = useMidnightLoading();
// Midnight data is being rebuilt: the balance is the last one the wallet knew, greyed, with its block.
const { refreshing: midnightRefreshing, snapshotTip } = useMidnightRefresh();
const midnightStale = computed(() => isMidnight.value && midnightRefreshing.value);
const {
  height: snapshotHeight, heightLabel: snapshotHeightLabel, ageLabel: snapshotAge,
} = useMidnightDataFreshness(() => snapshotTip.value);
const nightFiat = useNightFiat();
// Only mainnet NIGHT has a market; kick a cached fetch when relevant.
watch(isMidnightMainnet, (on) => { if (on) void nightFiat.refresh(); }, { immediate: true });

const NIGHT_DIVISOR = 10n ** BigInt(MIDNIGHT_DECIMALS.NIGHT);
const DUST_DIVISOR = 10n ** BigInt(MIDNIGHT_DECIMALS.DUST);

const totalNight = computed(() =>
  (midnightStore.balances.nightUnshielded ?? 0n) + (midnightStore.balances.nightShielded ?? 0n));

const nightTicker = computed(() => (isMidnightMainnet.value ? 'NIGHT' : 'tNIGHT'));
const dustTicker = computed(() => (isMidnightMainnet.value ? 'DUST' : 'tDUST'));

const nightChange24h = computed(() =>
  (isMidnightMainnet.value && nightFiat.hasPrice.value) ? nightFiat.change24h.value : null);

function formatUnits(value: bigint, divisor: bigint, digits: number): string {
  const whole = value / divisor;
  const fracRaw = (value % divisor).toString().padStart(divisor.toString().length - 1, '0');
  return `${whole.toLocaleString('en-US')}.${fracRaw.slice(0, digits)}`;
}

const formattedDustBalance = computed(() => formatUnits(midnightStore.balances.dust ?? 0n, DUST_DIVISOR, 4));

// Public/private breakdown caption - mirrors the dashboard's
// MidnightHoldingsTable visibility rule (viewing key present or already
// holding shielded NIGHT) so mini-Gero never shows a meaningless "Private 0".
const showNightBreakdown = computed(() =>
  midnightStore.shieldedSyncAvailable || (midnightStore.balances.nightShielded ?? 0n) > 0n);

const nightBreakdownText = computed(() => {
  const pub = formatUnits(midnightStore.balances.nightUnshielded ?? 0n, NIGHT_DIVISOR, 2);
  const priv = formatUnits(midnightStore.balances.nightShielded ?? 0n, NIGHT_DIVISOR, 2);
  return t('midnight.common.publicPrivateAmounts', { public: pub, private: priv });
});

// The private-note scan (started by a dApp prompt or the dashboard) is the
// only thing that can change the "Private" figure above, so its progress
// belongs right under it.
const privateScanning = computed(() => midnightStore.privateSyncStatus === 'syncing');
const privateScanPercent = computed(() => privateSyncPercent(midnightStore.privateSyncProgress));

const formattedBalance = computed(() => {
  if (isMidnight.value) {
    const night = formatUnits(totalNight.value, NIGHT_DIVISOR, 2);
    if (isMidnightMainnet.value && nightFiat.hasPrice.value && nightFiat.usd.value) {
      const usdVal = Number(totalNight.value) / Number(NIGHT_DIVISOR) * nightFiat.usd.value;
      return formatMoney(convertFiat(usdVal), getCurrencySymbol());
    }
    return `${night} ${nightTicker.value}`;
  }
  if (isBitcoin.value) {
    if (!btcPriceUsd.value && bitcoinSats.value > 0n) return '—';
    return formatMoney(convertFiat(bitcoinValueUsd.value), getCurrencySymbol(), { floor: bitcoinSats.value > 0n });
  }
  // Plain ADA needs no price, and the total in ADA is the valuation's own.
  if (showsPlainAda()) return formatMoney(totals.value.ada, '₳', { floor: totals.value.ada > 0 });
  const val = totals.value.usd;
  if (!nativePriceUsd.value && totals.value.ada > 0) return '—';
  return formatMoney(convertFiat(val), getCurrencySymbol(), { floor: val !== 0 });
});

const formattedAdaBalance = computed(() => {
  const val = totals.value.ada;
  if (val === 0) return '0';
  return val.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: val < 1 ? 6 : 2,
  });
});

const changeColor = computed(() => {
  const change = isMidnight.value ? nightChange24h.value : priceChange.value;
  if (change === null || change === 0) return 'grey--text';
  return change > 0 ? 'green-change' : 'red-change';
});
</script>

<style scoped>
/* A token, so .g-stale greys it while Midnight data is rebuilt. */
.balance-amount--value {
  color: var(--g-text-1);
}

.balance-refresh-caption {
  margin-top: var(--g-s-1);
  color: var(--g-text-3);
}

.balance-section {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 20px 16px 12px;
}

.balance-row {
  margin-top: 4px;
}

.balance-amount {
  letter-spacing: -0.5px;
}

.balance-sub {
  display: flex;
  align-items: center;
  margin-top: 2px;
  font-size: 12px !important;
}

.balance-breakdown {
  margin-top: var(--g-s-1);
}

.private-scan {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: var(--g-s-1);
  width: 100%;
  max-width: 220px;
  margin-top: var(--g-s-2);
  color: var(--g-text-3);
  text-align: center;
}

.private-scan-bar {
  height: 3px;
  border-radius: var(--g-r-pill);
  background: var(--g-hairline-2);
  overflow: hidden;
}

.private-scan-fill {
  height: 100%;
  background: var(--g-accent);
  transition: width var(--g-dur-base) var(--g-ease);
}

.green-change {
  color: var(--g-success) !important;
}

.red-change {
  color: var(--g-error) !important;
}

.buy-sell-btn {
  text-transform: none;
  font-weight: 600;
  letter-spacing: 0;
  font-size: 13px;
  padding: 0 20px !important;
}

.balance-fade-enter-active,
.balance-fade-leave-active {
  transition: opacity 0.22s ease, filter 0.22s ease;
}

.balance-fade-enter-from,
.balance-fade-leave-to {
  opacity: 0;
  filter: blur(4px);
}
</style>
