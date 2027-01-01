<template>
  <v-card
    flat
    class="token-detail-panel"
    :class="{ 'token-detail-panel--resizing': resizing }"
    :style="resizable ? panelStyle : undefined"
  >
    <!-- Drag (or arrow keys) to widen the drawer; double-click or Home restores the default. -->
    <div
      v-if="resizable"
      class="token-detail-resize"
      role="separator"
      aria-orientation="vertical"
      :aria-label="t('market.resizePanel')"
      :aria-valuenow="width === null ? undefined : Math.round(width)"
      :aria-valuemin="PANEL_MIN_WIDTH"
      :aria-valuemax="handleMaxWidth()"
      tabindex="0"
      @pointerdown="startResize"
      @pointermove="moveResize"
      @pointerup="endResize"
      @pointercancel="endResize"
      @lostpointercapture="endResize"
      @dblclick="resetWidth()"
      @keydown="resizeByKey"
    ></div>
    <!-- Header -->
    <div class="d-flex align-center pa-4 pb-2">
      <v-avatar size="36" class="mr-3">
        <img v-if="token.img && !imgFailed" :src="token.img" :alt="token.ticker" @error="imgFailed = true" />
        <img v-else-if="chainLogo" :src="chainLogo" :alt="token.ticker" style="opacity: 0.5" />
        <v-icon v-else>mdi-circle-outline</v-icon>
      </v-avatar>
      <div class="flex-grow-1">
        <div class="d-flex align-center">
          <span class="text-h6 font-weight-bold mr-2">{{ token.ticker }}</span>
          <v-icon v-if="token.verified" size="small" color="primary" class="mr-1">mdi-check-decagram</v-icon>
          <v-tooltip location="top" v-if="isCip113BadgeRow(token)"  :open-delay="300" content-class="custom-tooltip">
            <template v-slot:activator="{ props: activatorProps }">
              <v-chip
                size="x-small" label
                class="mr-1 flex-shrink-0"
                style="height: 16px; font-size: 10px; padding: 0 5px; color: var(--g-warning); background: var(--g-warning-fill); border: 1px solid var(--g-warning-line);"
                v-bind="activatorProps"

              >
                {{ $t('programmableTokens.badge') }}
              </v-chip>
            </template>
            {{ $t(programmableTooltipKey(token.unit)) }}
          </v-tooltip>
          <TokenSunsetBadge :sunset="token.sunset" />
        </div>
        <span class="text--secondary text-caption">{{ token.name }}</span>
      </div>
      <v-btn icon variant="text" size="small" @click="toggleWatch(token.unit)" class="mr-1">
        <v-icon :color="isWatched(token.unit) ? 'amber' : ''">
          {{ isWatched(token.unit) ? 'mdi-star' : 'mdi-star-outline' }}
        </v-icon>
      </v-btn>
      <v-btn v-if="tokenExplorerUrl" icon variant="text" size="small" @click="openExplorer" class="mr-1">
        <v-icon size="small">mdi-open-in-new</v-icon>
      </v-btn>
      <v-btn icon variant="text" size="small" @click="$emit('close')">
        <v-icon>mdi-close</v-icon>
      </v-btn>
    </div>

    <!-- The issuer is winding this token down (issue 1780). -->
    <TokenSunsetNotice :sunset="token.sunset" class="mx-4 mb-2" />

    <!-- Part (or all) of this holding is staked in a dApp: what can be sent, what the dApp holds,
         and where to unstake it. -->
    <DappStakedBreakdown
      v-if="stakedBreakdown"
      :available="stakedBreakdown.available"
      :parts="stakedBreakdown.parts"
      :ticker="token.ticker"
      :hide-amounts="!!walletStore.config?.hideBalances"
      :ada="token.unit === 'lovelace'"
      class="mx-4 mb-2"
    />

    <!-- Two-column layout -->
    <div class="panel-columns">
      <!-- ═══ LEFT COLUMN: Chart + Recent Trades ═══ -->
      <div class="left-col">
        <!-- DUST generation line: NIGHT (cNIGHT) only, until dismissed. -->
        <DustGenerationLine
          v-if="showDustLine"
          variant="drawer"
          class="mb-3"
          @setup="$emit('dust-setup')"
          @dismiss="dismissDustLine"
        />

        <!-- DUST registration confirmation: persistent (survives promo dismissal),
             shows the on-chain registration tx once submitted/confirmed. -->
        <div v-if="showDustRegInfo" class="dust-reg-info">
          <span class="dust-reg-chip">{{ $t('midnight.dustRegistrationChip') }}</span>
          <span class="dust-reg-status" :class="{ 'is-live': dustRegConfirmed }">
            {{ dustRegConfirmed ? $t('midnight.dustLineGenerating') : $t('midnight.dustRegistrationPending') }}
          </span>
          <a
            class="dust-reg-tx"
            :href="dustRegTxUrl"
            target="_blank"
            rel="noopener noreferrer"
            :title="dustRegTxHash"
          >
            {{ shortTx(dustRegTxHash) }}
            <v-icon size="x-small">mdi-open-in-new</v-icon>
          </a>
        </div>

        <!-- Price + Currency Toggle -->
        <div class="pb-3">
          <div class="d-flex align-center" style="gap: 8px">
            <span class="text-h5 font-weight-bold">{{ displayPrice }}</span>
            <span
              class="g-num"
              :class="token.change24h >= 0 ? 'delta-up' : 'delta-down'"
              style="font-size: 13px; font-weight: 550;"
            >
              {{ formatSignedChange(token.change24h) }}
            </span>
          </div>
          <div class="text--secondary text-caption mt-1">{{ secondaryPrice }}</div>

          <!-- Currency toggle pills -->
          <div class="currency-pills mt-2">
            <span
              v-for="c in currencyOptions"
              :key="c"
              class="currency-pill"
              :class="{ active: selectedCurrency === c }"
              @click="selectedCurrency = c"
            >{{ c === 'NATIVE' ? nativeTicker : c === 'FIAT' ? fiat.code.toUpperCase() : c }}</span>
          </div>
        </div>

        <!-- Chart Section -->
        <div class="pb-2 chart-shell">
          <!-- Timeframe + Indicators bar -->
          <div class="d-flex align-center mb-1" style="gap: 6px">
            <div class="timeframe-bar">
              <span
                v-for="tf in timeframeOptions"
                :key="tf.value"
                class="tf-btn"
                :class="{ active: selectedTimeframe === tf.value }"
                @click="selectedTimeframe = tf.value"
              >{{ tf.label }}</span>
            </div>

            <v-spacer />

            <!-- TA Indicator toggles -->
            <div class="d-flex align-center" style="gap: 2px">
              <v-tooltip location="bottom"  :open-delay="300" content-class="custom-tooltip" v-for="ind in indicatorOptions" :key="ind.value">
                <template v-slot:activator="{ props: activatorProps }">
                  <span
                    v-bind="activatorProps"

                    class="ind-btn"
                    :class="{ active: activeIndicators.includes(ind.value) }"
                    @click="toggleIndicator(ind.value)"
                  >{{ ind.label }}</span>
                </template>
                <span>{{ $t(ind.tooltipKey) }}</span>
              </v-tooltip>
            </div>
          </div>

          <div v-if="!candlesLoading && convertedCandles.length === 0" class="chart-no-data d-flex align-center justify-center" :style="{ height: chartHeight }">
            <div class="text-center">
              <v-icon color="var(--g-icon-faint)" size="32" class="mb-2">mdi-chart-line-variant</v-icon>
              <div class="text--secondary text-caption">{{ $t('market.noChartData') }}</div>
            </div>
          </div>
          <template v-else>
            <div v-if="staleDataWarning" class="stale-warning">
              <v-icon size="x-small" color="warning" class="mr-1">mdi-alert-outline</v-icon>
              {{ staleDataWarning }}
            </div>
            <TechnicalAnalysisChart
              :key="selectedCurrency"
              :candles="convertedCandles"
              :height="chartHeight"
              :indicators="activeIndicators"
            />
          </template>
        </div>

        <!-- Order flow where the flows route answers, else the buy-vs-sell bar (Cardano DEX data only) -->
        <div class="pt-2">
          <TokenOrderFlow
            v-if="tokenPolicyId && tokenAssetName"
            :policy-id="tokenPolicyId"
            :asset-name="tokenAssetName"
          />
        </div>

        <!-- Recent Trades (Cardano DEX data only) -->
        <div class="pt-2">
          <RecentTrades
            v-if="tokenPolicyId && tokenAssetName"
            :policy-id="tokenPolicyId"
            :asset-name="tokenAssetName"
          />
        </div>
      </div>

      <!-- ═══ RIGHT COLUMN: Swap/Depth tabs + Token Info ═══ -->
      <div class="right-col">
        <!-- Right column tabs -->
        <v-tabs v-model="rightTab" density="compact" bg-color="transparent" height="28" class="detail-sub-tabs mb-3" @update:model-value="onRightTabChosen">
          <!-- Shown for a programmable token too: rightTab defaults here, and this is
               where the reason the widget is suppressed gets explained. -->
          <v-tab value="swap">{{ $t('market.swap') }}</v-tab>
          <v-tab value="depth">{{ $t('market.depth') }}</v-tab>
          <v-tab v-if="token.unit !== 'lovelace'" value="markets">{{ $t('market.markets') }}</v-tab>
          <!-- Shown only when the token's metadata or price row has something to add. -->
          <v-tab v-if="aboutTabShown" value="about">{{ $t('tokenInsights.aboutTab') }}</v-tab>
          <!-- Shown only once their routes answer (not deployed yet = never shown). -->
          <v-tab v-if="holdersTabShown" value="holders">{{ $t('market.holders') }}</v-tab>
          <v-tab v-if="ordersTabShown" value="orders">{{ $t('tokenInsights.ordersTab') }}</v-tab>
        </v-tabs>

        <!-- Swap tab -->
        <transition name="tab-fade" mode="out-in">
        <div v-if="rightTab === 'swap'" key="swap">
          <!-- GeroSwapEmbed (Cardano DEX only). Never for a CIP-113 token: moving one
               needs the transfer-logic script and directory proofs, which ordinary DEX
               routing cannot supply, so the swap could only fail. -->
          <div v-if="token.unit !== 'lovelace' && !isProgrammableRow(token)" class="swap-shell">
            <!-- Once a token is wound down it can only be sold (issue 1780): the swap opens
                 with it as the token to send, not to receive. The panel's own notice is above
                 every tab, so the swap leaves its copy out. -->
            <GeroSwapEmbed
              :token-in="tokenWoundDown ? token.unit : undefined"
              :token-out="tokenWoundDown ? 'lovelace' : token.unit"
              context="dialog"
              hide-sunset-notice
              @swap-submitted="onSwapComplete"
            />
          </div>
          <div v-else-if="isProgrammableRow(token)" class="text-center py-4 text--secondary text-caption">
            {{ $t(lockedRowMessageKey(token)) }}
            <!-- Gero's own Send (CIP-113): the one way to move these tokens from the wallet. -->
            <div v-if="canSendProgrammable(token)" class="mt-3">
              <v-btn class="geroButton" size="small" data-testid="token-detail-programmable-send" @click="showProgrammableSend = true">
                {{ $t('common.send') }}
              </v-btn>
            </div>
          </div>
          <div v-else class="text-center py-4 text--secondary text-caption">
            {{ $t('market.na') }}
          </div>

          <!-- Token Info (compact grid) -->
          <div class="token-info-grid mt-4">
            <div class="info-item" v-for="stat in compactStats" :key="stat.label">
              <span class="info-label">{{ stat.label }}</span>
              <span class="info-value" :class="{ 'info-value--extreme': stat.extreme }" :title="stat.hint">
                {{ stat.value }}
              </span>
            </div>
          </div>

          <!-- Policy ID row -->
          <div v-if="tokenPolicyId" class="policy-row mt-2">
            <!-- Locked / open only when the price feed said so (policyLockKnown); otherwise
                 no claim either way. -->
            <div class="d-flex align-center" style="gap: 4px" data-testid="policy-lock">
              <v-icon v-if="token.policyLockKnown" size="x-small" :color="token.policyLocked ? 'success' : 'error'">
                {{ token.policyLocked ? 'mdi-lock' : 'mdi-lock-open-variant' }}
              </v-icon>
              <span class="info-label">{{ $t('market.policy') }}</span>
              <span
                v-if="token.policyLockKnown"
                class="text-caption"
                :style="{ color: token.policyLocked ? 'var(--g-success)' : 'var(--g-error)' }"
              >
                {{ token.policyLocked ? $t('market.locked') : $t('market.open') }}
              </span>
            </div>
            <div class="policy-id text-caption text--secondary mt-1" :title="tokenPolicyId" @click="copyPolicyId">
              {{ tokenPolicyId }}
              <v-icon size="x-small" class="ml-1" style="opacity: 0.4">mdi-content-copy</v-icon>
            </div>
          </div>

          <!-- P&L Section (if user holds this token) -->
          <div v-if="tokenPnl" class="pnl-section mt-3">
            <span class="t-label d-block mb-2">{{ $t('market.pnl') }}</span>
            <v-table density="compact" class="transparent stats-table">
              <tbody>
                <tr>
                  <td class="pnl-cell-label">{{ $t('market.avgCostBasis') }}</td>
                  <td class="text-right pnl-cell-value g-num" style="color: var(--g-text-1)">{{ formatPnlValue(tokenPnl.avgCostBasisAda) }}</td>
                </tr>
                <tr>
                  <td class="pnl-cell-label">{{ $t('market.unrealizedPnlDetail') }}</td>
                  <td class="text-right pnl-cell-value g-num" :style="{ color: tokenPnl.unrealizedPnlAda >= 0 ? 'var(--g-success)' : 'var(--g-error)' }">
                    {{ formatPnlSigned(tokenPnl.unrealizedPnlAda) }}
                  </td>
                </tr>
                <tr>
                  <td class="pnl-cell-label">{{ $t('market.realizedPnlDetail') }}</td>
                  <td class="text-right pnl-cell-value g-num" :style="{ color: tokenPnl.realizedPnlAda >= 0 ? 'var(--g-success)' : 'var(--g-error)' }">
                    {{ formatPnlSigned(tokenPnl.realizedPnlAda) }}
                  </td>
                </tr>
                <tr>
                  <td class="pnl-cell-label pnl-cell-total">{{ $t('market.totalPnlDetail') }}</td>
                  <td class="text-right pnl-cell-value pnl-cell-total g-num" :style="{ color: totalPnl >= 0 ? 'var(--g-success)' : 'var(--g-error)' }">
                    {{ formatPnlSigned(totalPnl) }}
                  </td>
                </tr>
              </tbody>
            </v-table>
          </div>
        </div>

        <!-- Depth tab (Cardano DEX data only) -->
        <div v-else-if="rightTab === 'depth'" key="depth">
          <TokenDepthPanel
            v-if="tokenPolicyId && tokenAssetName"
            :policy-id="tokenPolicyId"
            :asset-name="tokenAssetName"
          />
        </div>

        <!-- Markets tab (cross-DEX price comparison) -->
        <div v-else-if="rightTab === 'markets'" key="markets">
          <CrossDexPrices :asset-id="token.unit" />
        </div>

        <!-- About tab: category, description, links, supply (issuer metadata is untrusted), news -->
        <div v-else-if="rightTab === 'about' && aboutTabShown" key="about">
          <TokenAboutTab
            :profile="tokenProfile"
            :withheld="tokenProfileWithheld"
            :news="tokenNews"
            :format-usd="formatUsdInCurrency"
          />
        </div>

        <!-- Holders tab: most active traders and top holders -->
        <div v-else-if="rightTab === 'holders'" key="holders">
          <TokenHoldersTab
            :traders="topTraders"
            :traders-state="tradersState"
            :holders="topHolders"
            :holders-state="holdersState"
          />
        </div>

        <!-- Orders tab: the wallet's own DEX orders for this token, read-only -->
        <div v-else-if="rightTab === 'orders'" key="orders">
          <TokenOrdersTab
            :orders="ownOrders"
            :unit="token.unit"
            :ticker="token.ticker"
            :decimals="token.decimalsUnknown ? null : token.decimals"
          />
        </div>
        </transition>
      </div>
    </div>
    <ProgrammableSendDialog
      :is-open="showProgrammableSend"
      :unit="token.unit"
      :ticker="token.ticker"
      :name="token.name"
      :decimals="token.decimalsUnknown ? 0 : token.decimals"
      @close="showProgrammableSend = false"
    />
  </v-card>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount, type Ref } from 'vue';
import type { Time } from 'lightweight-charts';
import { programmableTooltipKey, isProgrammableRow, isCip113BadgeRow, lockedRowMessageKey, canSendProgrammable } from '@/shared/utils/programmableTokenDisplay';
import ProgrammableSendDialog from './ProgrammableSendDialog.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useWatchlist } from '@/modules/market/composables/useWatchlist';
import { useMarketData, type MarketToken, type CandlestickDataPoint } from '@/modules/market/composables/useMarketData';
import TechnicalAnalysisChart from './TechnicalAnalysisChart.vue';
import TokenDepthPanel from './TokenDepthPanel.vue';
import TokenHoldersTab from './TokenHoldersTab.vue';
import TokenOrdersTab from './TokenOrdersTab.vue';
import GeroSwapEmbed from '@/modules/swap/components/GeroSwapEmbed.vue';
import TokenSunsetBadge from '@/shared/components/TokenSunsetBadge.vue';
import TokenSunsetNotice from '@/shared/components/TokenSunsetNotice.vue';
import DappStakedBreakdown from '@/shared/components/DappStakedBreakdown.vue';
import { isWoundDown } from '@/shared/utils/tokenSunset';
import RecentTrades from './RecentTrades.vue';
import TokenOrderFlow from './TokenOrderFlow.vue';
import CrossDexPrices from './CrossDexPrices.vue';
import { useWalletPnl } from '@/modules/market/composables/useWalletPnl';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { showsPlainAda } from '@/shared/utils/adaDisplay';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { walletStore } from '@/stores/walletStore';
import { Blockchain } from '@/models/types';
import snackbar from '@/plugins/snackbar';
import networks from '@/utils/networks';
import DustGenerationLine from '@/modules/dashboard/components/DustGenerationLine.vue';
import { CNIGHT_ASSETS, isDustLineDismissed, dismissDustLineFor, useCnightDustRegistration } from '@/shared/composables/useCnightDustRegistration';
import { getDustPending } from '@/shared/composables/useDustPending';
import { useExplorer } from '@/shared/composables/useExplorer';
import { PANEL_MIN_WIDTH, maxPanelWidth, useResizablePanel } from '@/modules/market/composables/useResizablePanel';
import { useSheetVisibility } from '@/shared/composables/useSheetVisibility';
import { FOUR_HOUR_TIMEFRAME, TOKEN_CHART_TIMEFRAMES, loadFourHourCandles, scaleCandles } from '@/modules/market/composables/useTokenCandles';
import { useTokenHolders } from '@/modules/market/composables/useTokenHolders';
import { useTokenOrders } from '@/modules/market/composables/useTokenOrders';
import { useTokenProfile } from '@/modules/market/composables/useTokenProfile';
import { useTokenNews } from '@/modules/market/composables/useTokenNews';
import TokenAboutTab from './TokenAboutTab.vue';
import { trackUsage } from '@/services/usageCounters/trackUsage';

const chainLogo = computed(() =>
  networks.resolveCurrencyImage(walletStore.loggedWallet?.chain, walletStore.loggedWallet?.network) || ''
);

const props = defineProps<{
  token: MarketToken;
  /** Drawer mode (Portfolio page): show the drag handle on the left edge. */
  resizable?: boolean;
}>();

/** Buying this token is over (issue 1780): the swap tab sells it for ADA instead. */
const tokenWoundDown = computed(() => isWoundDown(props.token.sunset));

const { width, resizing, panelStyle, startResize, moveResize, endResize, resetWidth, resizeByKey } = useResizablePanel();

// The companion's floating button sits over the panel's bottom-right corner (the swap card and
// the stats under it), so while the panel is open it fades out as it does for a sheet. Both hosts
// mount the panel only while it is shown.
const { markSheetOpened, markSheetClosed } = useSheetVisibility();
markSheetOpened();
onBeforeUnmount(markSheetClosed);
// Called from the template, so every re-render (each drag step or key press) re-reads the window.
function handleMaxWidth(): number {
  return maxPanelWidth(window.innerWidth);
}

defineEmits<{
  (e: 'close'): void;
  (e: 'dust-setup'): void;
}>();

// A logo URL that resolves but fails to load (dead IPFS CID, gateway 504, an image too large for
// the renderer) would otherwise sit here as a broken-image glyph — the chain-logo branch below
// only covers a token with NO logo at all. Falling through to it on error keeps the header intact.
// Reset per token, or the next token selected inherits this one's failure.
const imgFailed = ref(false);
watch(() => props.token?.img, () => { imgFailed.value = false; });

/**
 * A holdings row staked in a dApp (a token's, or ADA's), split for the breakdown: its available
 * part (`availableBalance`, the only part a Send can spend) and each dApp's part.
 */
const stakedBreakdown = computed<{ available: number; parts: { dappName: string; balance: number }[] } | null>(() => {
  const tok = props.token;
  if (!tok.stakedInDapps?.length) return null;
  return { available: tok.availableBalance ?? 0, parts: tok.stakedInDapps };
});

// Gero's own Send of a CIP-113 token; closes when another token is selected.
const showProgrammableSend = ref(false);
watch(() => props.token?.unit, () => { showProgrammableSend.value = false; });

/** Whether this drawer's token is the current network's cNIGHT/NIGHT on a
 *  Cardano wallet — the only token that can generate DUST. */
const isNightToken = computed(() => {
  if (walletStore.loggedWallet?.chain !== Blockchain.CARDANO) return false;
  const asset = CNIGHT_ASSETS[walletStore.loggedWallet?.network ?? ''];
  return !!asset && props.token.unit === asset.policyId + asset.assetNameHex;
});

// The dismissable promo/status strip. Dismissal hides it outright and is PER
// WALLET (stake address); the registration confirmation below (tx id + chip) is
// separate and persistent. localStorage isn't reactive — read on mount.
const dustLineDismissed = ref(false);
onMounted(() => { dustLineDismissed.value = isDustLineDismissed(walletStore.loggedWallet?.stakeAddress); });
const showDustLine = computed(() => isNightToken.value && !dustLineDismissed.value);

// Persistent DUST-registration confirmation: once a registration is submitted
// (local guard) or confirmed (indexer), surface its tx id + status regardless
// of whether the promo strip was dismissed.
const { registrationStatus: dustRegStatus, status: dustStatusDto, refreshStatus: refreshDustStatus } =
  useCnightDustRegistration();
onMounted(() => { if (isNightToken.value) void refreshDustStatus(); });
const dustRegTxHash = computed(() => {
  const stake = walletStore.loggedWallet?.stakeAddress ?? '';
  return dustStatusDto.value?.registrationUtxoTxHash || getDustPending(stake)?.txHash || '';
});
const showDustRegInfo = computed(() => isNightToken.value && !!dustRegTxHash.value);
const dustRegConfirmed = computed(() => dustRegStatus.value === 'Registered');
const { explorerUrl } = useExplorer();
const dustRegTxUrl = computed(() => explorerUrl('tx', dustRegTxHash.value, { chain: Blockchain.CARDANO }));
function shortTx(h: string): string {
  return h.length > 18 ? `${h.slice(0, 10)}…${h.slice(-6)}` : h;
}

function dismissDustLine() {
  dustLineDismissed.value = true;
  dismissDustLineFor(walletStore.loggedWallet?.stakeAddress);
}

const { t } = useTranslation();
const { isWatched, toggleWatchlist } = useWatchlist();
const { getTokenCandles } = useMarketData();
const { getTokenPnl } = useWalletPnl();
const { secondFiat, shownCurrency, adaUsdPrice, loadExchangeRate } = useCurrencyConverter();
void loadExchangeRate();
const { currencySymbol: nativeSymbol, currencyTicker: nativeTicker } = useNativeCurrency();

/**
 * FIAT is the currency chosen in the settings, or EUR when that is USD or ADA (secondFiat). It is
 * offered once its rate is known.
 */
type Currency = 'NATIVE' | 'USD' | 'FIAT';
const isAda = computed(() => props.token.unit === 'lovelace' || props.token.ticker === 'ADA');
const currencyOptions = computed<Currency[]>(() => [
  ...(isAda.value ? [] : ['NATIVE'] as const),
  'USD',
  ...(secondFiat.value ? ['FIAT'] as const : []),
]);
/** The setting picks the pill the drawer opens on; ADA itself is not priced in ADA. */
const preferredCurrency = computed<Currency>(() => {
  if (shownCurrency.value === 'ada') return isAda.value ? 'USD' : 'NATIVE';
  return shownCurrency.value === 'usd' ? 'USD' : 'FIAT';
});
const selectedCurrency = ref<Currency>(preferredCurrency.value);
watch(preferredCurrency, (preferred) => { selectedCurrency.value = preferred; });

// Currency conversion helpers
/** The FIAT pill's currency; plain USD should its rate be missing, so the symbol always fits the figure. */
const fiat = computed(() => secondFiat.value ?? { code: 'usd' as const, symbol: '$', rate: 1 });

/** Convert a USD value to the selected currency; null when no ADA price is known to do it with. */
function convertUsd(usdValue: number): number | null {
  switch (selectedCurrency.value) {
    case 'NATIVE': return adaUsdPrice.value > 0 ? usdValue / adaUsdPrice.value : null;
    case 'FIAT': return usdValue * fiat.value.rate;
    case 'USD':
    default: return usdValue;
  }
}

const currencySymbol = computed(() => {
  switch (selectedCurrency.value) {
    case 'NATIVE': return nativeSymbol.value;
    case 'FIAT': return fiat.value.symbol;
    case 'USD':
    default: return '$';
  }
});

// Display prices based on selected currency
const displayPrice = computed(() => {
  const tok = props.token;
  switch (selectedCurrency.value) {
    case 'NATIVE': return formatPrice(tok.priceAda, nativeSymbol.value);
    case 'FIAT': return formatPrice(tok.price * fiat.value.rate, currencySymbol.value);
    case 'USD':
    default: return formatPrice(tok.price, '$');
  }
});

const secondaryPrice = computed(() => {
  const tok = props.token;
  switch (selectedCurrency.value) {
    case 'NATIVE': return showsPlainAda() ? '' : '$' + formatPriceRaw(tok.price);
    case 'USD':
    case 'FIAT': return formatPriceRaw(tok.priceAda) + ' ' + nativeSymbol.value;
    default: return '';
  }
});

const selectedTimeframe = ref('1h');
const rightTab = ref('swap');
// Swap is the default tab, so only the user choosing it counts as opening the swap.
function onRightTabChosen(tab: unknown) {
  if (tab === 'swap') trackUsage({ type: 'feature_open', subject: 'swap' });
}

const tokenPnl = computed(() => getTokenPnl(props.token.unit));
const totalPnl = computed(() => {
  const p = tokenPnl.value;
  return p ? p.realizedPnlAda + p.unrealizedPnlAda : 0;
});

const tokenPolicyId = computed(() => {
  if (props.token.unit === 'lovelace') return '';
  return props.token.unit.substring(0, 56);
});
const tokenAssetName = computed(() => {
  if (props.token.unit === 'lovelace') return '';
  return props.token.unit.substring(56);
});
const activeIndicators = ref<string[]>(['vol']);

const timeframeOptions = TOKEN_CHART_TIMEFRAMES;

// Holders and Orders tabs (Cardano DEX data only): each shows once its route answers.
const {
  traders: topTraders, tradersState, holders: topHolders, holdersState, tabVisible: holdersTabVisible,
} = useTokenHolders(tokenPolicyId, tokenAssetName);
const ownOrdersUnit = computed(() => (tokenPolicyId.value && tokenAssetName.value ? props.token.unit : ''));
const { orders: ownOrders, tabVisible: ordersTabVisible, reload: reloadOwnOrders } = useTokenOrders(ownOrdersUnit);
const holdersTabShown = computed(() => !!tokenPolicyId.value && holdersTabVisible.value);
const ordersTabShown = computed(() => !!tokenPolicyId.value && ordersTabVisible.value);
// About tab: nothing is fetched for ADA (no unit) or off a Cardano wallet.
const {
  profile: tokenProfile, withheld: tokenProfileWithheld, tabVisible: profileTabVisible, settled: profileSettled,
} = useTokenProfile(computed(() => props.token.unit), computed(() => !!props.token.verified));
// News from the project's own channels (mainnet only) also opens the tab, once it has a headline.
// It is asked for only when it would be seen or would decide something: a request can make the
// backend read the project's X account, which is billed per post. So: when About is open, or when
// the profile is known and has nothing to show, since news is then all that can give the token an
// About tab. Opening a token's panel alone asks for nothing.
const newsWanted = computed(() => rightTab.value === 'about' || (profileSettled.value && !profileTabVisible.value));
const { items: tokenNews, hasNews: tokenHasNews } = useTokenNews(computed(() => props.token.unit), newsWanted);
const aboutTabShown = computed(() => profileTabVisible.value || tokenHasNews.value);
// A tab that goes away while open (its token changed under it) falls back to Swap.
watch([holdersTabShown, ordersTabShown, aboutTabShown], ([holders, orders, about]) => {
  if ((rightTab.value === 'holders' && !holders) || (rightTab.value === 'orders' && !orders)
    || (rightTab.value === 'about' && !about)) rightTab.value = 'swap';
});
// Orders change as the user trades: read them again each time the tab is opened.
watch(rightTab, tab => { if (tab === 'orders') void reloadOwnOrders(); });

function toggleIndicator(value: string) {
  const idx = activeIndicators.value.indexOf(value);
  if (idx >= 0) {
    activeIndicators.value.splice(idx, 1);
  } else {
    activeIndicators.value.push(value);
  }
}

const indicatorOptions = computed(() => [
  { value: 'vol', label: t('market.volumeIndicator'), tooltipKey: 'market.volumeTooltip' },
  { value: 'sma', label: 'SMA', tooltipKey: 'market.smaTooltip' },
  { value: 'ema', label: 'EMA', tooltipKey: 'market.emaTooltip' },
  { value: 'rsi', label: 'RSI', tooltipKey: 'market.rsiTooltip' },
  { value: 'macd', label: 'MACD', tooltipKey: 'market.macdTooltip' },
  { value: 'bb', label: 'BB', tooltipKey: 'market.bbTooltip' },
]);

const chartHeight = computed(() => {
  let height = 200;
  if (activeIndicators.value.includes('rsi')) height += 60;
  if (activeIndicators.value.includes('macd')) height += 60;
  return height + 'px';
});

const candles: Ref<CandlestickDataPoint[]> = ref([]);
const candlesLoading = ref(true);

/** The backend answers candles in ADA, USD or EUR. Another fiat is the USD ones at today's rate. */
const candleCurrency = computed(() => {
  if (selectedCurrency.value === 'NATIVE') return 'ada';
  if (selectedCurrency.value === 'FIAT' && fiat.value.code === 'eur') return 'eur';
  return 'usd';
});

const convertedCandles = computed(() => {
  const rate = selectedCurrency.value === 'FIAT' && candleCurrency.value === 'usd' ? fiat.value.rate : 1;
  return scaleCandles(candles.value, rate).map(candle => ({ ...candle, time: candle.time as Time }));
});

const staleDataWarning = computed(() => {
  if (!candles.value.length) return '';
  const lastCandle = candles.value[candles.value.length - 1];
  const lastTime = typeof lastCandle.time === 'number' ? lastCandle.time * 1000 : new Date(lastCandle.time as string).getTime();
  const daysSince = (Date.now() - lastTime) / 86400000;
  if (daysSince > 7) {
    return `Chart data last updated ${Math.floor(daysSince)} days ago`;
  }
  return '';
});

let candleRequestId = 0;
async function loadCandles() {
  const requestId = ++candleRequestId;
  candlesLoading.value = true;

  try {
    const unit = props.token.unit === 'lovelace' ? 'lovelace' : props.token.unit;
    const currency = candleCurrency.value;
    const result = selectedTimeframe.value === FOUR_HOUR_TIMEFRAME
      ? await loadFourHourCandles(unit, currency)
      : await getTokenCandles(unit, selectedTimeframe.value, currency);
    if (requestId === candleRequestId) {
      candles.value = result;
    }
  } finally {
    if (requestId === candleRequestId) {
      candlesLoading.value = false;
    }
  }
}

// Load candles on setup
loadCandles();

// Compact stats for the right column grid (removed liquidity, kept essentials)
interface CompactStat {
  label: string;
  value: string;
  /** RSI at an extreme: emphasised as the market table does (marketTableMetrics.rsiZone). */
  extreme?: boolean;
  hint?: string;
}

/** The 1h RSI tile, only when the RSI route stamped a figure on the token. */
function rsiStat(tok: MarketToken): CompactStat[] {
  const rsi = tok.rsi1h;
  if (typeof rsi !== 'number' || !Number.isFinite(rsi)) return [];
  const zone = rsiZone(rsi);
  return [{
    label: t('market.rsi'),
    value: rsi.toFixed(0),
    extreme: zone !== null,
    hint: zone === 'overbought' ? t('market.rsiOverbought') : zone === 'oversold' ? t('market.rsiOversold') : t('market.rsiTooltip'),
  }];
}

const compactStats = computed<CompactStat[]>(() => {
  const tok = props.token;
  return [
    { label: t('market.marketCap'), value: tok.mcap != null ? formatUsdInCurrency(tok.mcap) : t('market.na') },
    { label: t('market.volume24h'), value: formatUsdInCurrency(tok.volume24h) },
    { label: t('market.tvl'), value: tok.tvl ? formatUsdInCurrency(tok.tvl) : t('market.na') },
    {
      label: t('market.verified'),
      value: tok.verified ? '✓' : t('market.no'),
    },
    ...(tok.unit === 'lovelace' ? [] : [{ label: t('tokenInsights.organicVolume'), value: organicVolumeShare(tok) }]),
    ...rsiStat(tok),
  ];
});

/** A USD amount in the selected currency, as the stats tiles show it (the About tab's FDV). */
function formatUsdInCurrency(usd: number): string {
  const amount = convertUsd(usd);
  return amount == null ? t('market.na') : currencySymbol.value + formatCompact(amount);
}

/** Share of the 24h volume that is organic (arbitrage left out); N/A without a volume. */
function organicVolumeShare(tok: MarketToken): string {
  const share = organicShareOf(tok.organicVolume24h, tok.volume24h);
  return share == null ? t('market.na') : formatPercentOfFraction(share) + '%';
}

function toggleWatch(unit: string) {
  toggleWatchlist(unit);
}

function onSwapComplete() {
  // Could refresh token data or recent trades here
}

function copyPolicyId() {
  if (tokenPolicyId.value) {
    navigator.clipboard.writeText(tokenPolicyId.value)
      .then(() => snackbar.fireSuccess(t('market.policyIdCopied')))
      .catch(() => snackbar.setError(t('market.copyFailed')));
  }
}

/** Convert a native-token value to the selected currency; null when no ADA price is known. */
function convertAda(adaValue: number): number | null {
  if (selectedCurrency.value === 'NATIVE') return adaValue;
  if (!adaUsdPrice.value) return null;
  return adaValue * adaUsdPrice.value * (selectedCurrency.value === 'FIAT' ? fiat.value.rate : 1);
}

function formatPnlValue(adaValue: number | null): string {
  if (adaValue == null) return '—';
  const converted = convertAda(adaValue);
  if (converted == null) return '—';
  const decimals = converted < 1 ? 6 : 2;
  return currencySymbol.value + converted.toFixed(decimals);
}

function formatPnlSigned(adaValue: number): string {
  const converted = convertAda(adaValue);
  if (converted == null) return '—';
  const sign = converted >= 0 ? '+' : '';
  return sign + currencySymbol.value + converted.toFixed(2);
}

import { formatPriceRaw, formatPrice, formatCompact, formatSignedChange } from '@/modules/market/utils/formatters';
import { formatPercentOfFraction } from '@/shared/utils/format';
import { organicShareOf, rsiZone } from '@/modules/market/utils/marketTableMetrics';

// Market tokens are Cardano-native. ADA itself has no fingerprint, so it gets
// no link.
const tokenExplorerUrl = computed(() =>
  explorerUrl('asset', props.token.fingerprint, { chain: Blockchain.CARDANO }),
);

function openExplorer() {
  if (tokenExplorerUrl.value) window.open(tokenExplorerUrl.value, '_blank', 'noopener,noreferrer');
}

// Reset timeframe and reload candles when token changes
watch(() => props.token, () => {
  selectedTimeframe.value = '1h';
  rightTab.value = 'swap';
  loadCandles();
});

// The EUR history fallback inside getTokenCandles uses the current rate. Other fiat
// charts can reuse their USD candles when the rate changes.
const eurHistoryRate = computed(() =>
  candleCurrency.value === 'eur' && selectedTimeframe.value !== FOUR_HOUR_TIMEFRAME ? fiat.value.rate : null,
);
watch([selectedTimeframe, candleCurrency, eurHistoryRate], ([, currency], [, previousCurrency]) => {
  if (currency !== previousCurrency) candles.value = [];
  loadCandles();
});
</script>

<style scoped lang="scss">
.token-detail-panel {
  // This fixed drawer covers page content and needs an opaque backing.
  @include g-flat-panels;
  @include g-glass-panel(true);
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  /* Vuetify reserves space only for a persistent drawer. */
  width: calc(0.7 * (100vw - var(--v-layout-left, 0px)));
  z-index: var(--g-z-sticky);
  /* Darker surface so the chart / swap / info cards read as RAISED above the
     drawer frame (they were all the same overlay tone = flat). */
  border-left: 1px solid var(--g-hairline-2) !important;
  border-radius: 0 var(--g-r-card) var(--g-r-card) 0;
  overflow: hidden;
  box-shadow: var(--g-shadow-sheet);
  animation: panelSlideIn 0.35s cubic-bezier(0.16, 1, 0.3, 1) both;
}

/* ═══ Resize handle (left edge) ═══ */
.token-detail-resize {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 10px;
  z-index: 1;
  cursor: col-resize;
  touch-action: none;

  /* Grip: always faintly visible so the edge reads as draggable. */
  &::before {
    content: '';
    position: absolute;
    top: 50%;
    left: 3px;
    width: 4px;
    height: 40px;
    transform: translateY(-50%);
    border-radius: var(--g-r-pill);
    background: var(--g-hairline-3);
    transition: background var(--g-dur-fast) ease;
  }

  /* Edge line: lights up on hover, focus and while dragging. */
  &::after {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 2px;
    background: var(--g-accent);
    opacity: 0;
    transition: opacity var(--g-dur-fast) ease;
  }

  &:hover::before,
  &:focus-visible::before {
    background: var(--g-accent);
  }

  &:hover::after,
  &:focus-visible::after {
    opacity: 0.6;
  }
}

.token-detail-panel--resizing {
  user-select: none;
  cursor: col-resize;

  .token-detail-resize::before {
    background: var(--g-accent);
  }

  .token-detail-resize::after {
    opacity: 1;
  }
}

/* Raised card wrappers give the chart and the swap widget depth against the
   darker drawer frame. */
.chart-shell,
.swap-shell {
  @include g-glass-tier(false);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-in, var(--g-r-card));
  padding: 10px;
}

.chart-shell {
  margin-top: 4px;
}

@keyframes panelSlideIn {
  from {
    transform: translateX(40px);
    opacity: 0.6;
  }
  to {
    transform: translateX(0);
    opacity: 1;
  }
}

/* ═══ Two-column layout ═══ */
.panel-columns {
  display: flex;
  height: calc(100% - 60px);
  overflow: hidden;
}

.left-col {
  flex: 6;
  overflow-y: auto;
  padding: 0 16px 16px;
  border-right: 1px solid var(--g-hairline-1);
  scroll-behavior: smooth;
}

/* Persistent DUST registration confirmation row (gold, matches the DUST line). */
.dust-reg-info {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  font-size: 12px;
}

.dust-reg-chip {
  padding: 1px 7px;
  border-radius: var(--g-r-chip);
  background: rgba(232, 199, 137, 0.14);
  color: var(--g-dust-text);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

.dust-reg-status {
  color: var(--g-text-2);
}

.dust-reg-status.is-live {
  color: var(--g-dust-text);
}

.dust-reg-tx {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-family: var(--g-font-mono);
  color: var(--g-text-3);
  text-decoration: none;
}

.dust-reg-tx:hover {
  color: var(--g-accent);
}

.right-col {
  flex: 4;
  overflow-y: auto;
  padding: 0 16px 16px;
  scroll-behavior: smooth;
}

/* ═══ Chart controls ═══ */
.timeframe-bar {
  display: flex;
  align-items: center;
  gap: 1px;
  background: var(--g-hairline-1);
  border-radius: 4px;
  padding: 1px;
}

.tf-btn {
  font-size: 11px;
  font-weight: 500;
  padding: 2px 6px;
  border-radius: 4px;
  cursor: pointer;
  color: var(--g-text-3);
  user-select: none;
  transition: color 0.15s, background 0.15s;
}

.tf-btn:hover {
  color: var(--g-text-2);
}

.tf-btn.active {
  color: var(--g-text-1);
  background: var(--g-hairline-2);
}

.ind-btn {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 5px;
  border-radius: 4px;
  cursor: pointer;
  color: var(--g-text-3);
  user-select: none;
  transition: color 0.15s, background 0.15s;
}

.ind-btn:hover {
  color: var(--g-text-2);
}

.ind-btn.active {
  color: var(--g-info);
  background: var(--g-hairline-2);
}

/* ═══ Token info grid ═══ */
.token-info-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}

.info-item {
  @include g-glass-tier(false);
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 9px;
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-in, var(--g-r-control));
  transition: border-color var(--g-dur-fast) ease, background-color var(--g-dur-fast) ease;
}

.info-item:hover {
  @include g-glass-tier-hover(false);
  border-color: var(--g-hairline-2);
}

/* Label is the quiet tier; the value is the bright answer. The tone gap is the
   hierarchy - without it the tile reads as one flat block of mid-grey. */
.info-label {
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.02em;
  color: var(--g-text-3);
}

.info-value {
  font-size: 13px;
  font-weight: 600;
  color: var(--g-text-1);
  font-variant-numeric: tabular-nums;
}

/* RSI at or below 30 / at or above 70: the market table's emphasis. */
.info-value--extreme {
  color: var(--g-warning);
}

/* ═══ Policy row ═══ */
.policy-row {
  padding: 6px 8px;
  background: var(--g-hairline-1);
  border-radius: var(--g-r-in, var(--g-r-control));
}

.policy-id {
  font-size: 11px;
  font-family: var(--g-font-mono);
  word-break: break-all;
  cursor: pointer;
  opacity: 0.6;
  transition: opacity 0.15s;
}

.policy-id:hover {
  opacity: 1;
}

/* ═══ P&L / Stats ═══ */
.pnl-section {
  border-top: 1px solid var(--g-hairline-1);
  padding-top: 12px;
}

/* Label muted, value bright/tabular - the same tone hierarchy as the info grid.
   Scoped under .stats-table td so they beat Vuetify's cell padding on
   specificity alone (no override flag needed). */
.stats-table td.pnl-cell-label {
  width: 40%;
  font-size: 12px;
  padding: 5px 8px;
  color: var(--g-text-3);
}
.stats-table td.pnl-cell-value {
  font-size: 13px;
  font-weight: 600;
  padding: 5px 8px;
}
.stats-table td.pnl-cell-total {
  font-weight: 700;
  color: var(--g-text-1);
}

.stats-table :deep(td) {
  border-bottom: 1px solid var(--g-hairline-1) !important;
}

.stats-table :deep(tr:last-child td) {
  border-bottom: none !important;
}

/* ═══ Tab transitions ═══ */
.tab-fade-enter-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.tab-fade-leave-active {
  transition: opacity 0.12s ease, transform 0.12s ease;
}
.tab-fade-enter-from {
  opacity: 0;
  transform: translateY(6px);
}
.tab-fade-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

/* ═══ Stagger fade-in for info grid items ═══ */
.token-info-grid .info-item {
  animation: infoFadeIn 0.25s ease both;
}
.token-info-grid .info-item:nth-child(1) { animation-delay: 0.03s; }
.token-info-grid .info-item:nth-child(2) { animation-delay: 0.06s; }
.token-info-grid .info-item:nth-child(3) { animation-delay: 0.09s; }
.token-info-grid .info-item:nth-child(4) { animation-delay: 0.12s; }
.token-info-grid .info-item:nth-child(5) { animation-delay: 0.15s; }
.token-info-grid .info-item:nth-child(6) { animation-delay: 0.18s; }

@keyframes infoFadeIn {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: translateY(0); }
}

/* ═══ Tabs ═══ */
.detail-sub-tabs :deep(.v-tab) {
  text-transform: none !important;
  font-size: 12px;
  min-width: unset;
  padding: 0 10px;
  letter-spacing: 0;
  transition: color 0.15s ease;
}

/* ═══ Currency pills ═══ */
.currency-pills {
  display: flex;
  align-items: center;
  gap: 2px;
  background: var(--g-hairline-1);
  border-radius: var(--g-r-in, var(--g-r-control));
  padding: 2px;
  width: fit-content;
}

.currency-pill {
  font-size: 11px;
  font-weight: 600;
  padding: 3px 10px;
  border-radius: 4px;
  cursor: pointer;
  color: var(--g-text-3);
  user-select: none;
  transition: color 0.15s, background 0.15s;
}

.currency-pill:hover {
  color: var(--g-text-2);
}

.currency-pill.active {
  color: var(--g-text-1);
  background: var(--g-hairline-2);
}

.chart-no-data {
  @include g-glass-tier(false);
  border-radius: var(--g-r-in, var(--g-r-control));
  border: 1px solid var(--g-hairline-1);
}
</style>
