<template>
  <div class="home-page">
    <!-- Fresh mainnet wallet: market-first empty state, mirroring the
         dashboard's PortfolioPage empty mode with the exact same components.
         Buy/Receive/Swap wire to the sidepanel's native sheets; perps routes
         to the mini perps page. -->
    <template v-if="isEmptyMainnet">
      <div class="empty-stack">
        <div class="empty-stack__chart">
          <AdaPriceHeroCard />
        </div>
        <FundingCard @buy="showBuySell = true" @receive="showReceive = true" />
        <!-- No Gero Card in the panel, and cashback opens in the full wallet —
             the panel's router carries neither path. -->
        <PerkTeasers
          :exclude="['card']"
          :external="['cashback']"
          @swap="showSwap = true"
          @perps="router.push('/perps')"
        />
      </div>
    </template>

    <!-- Solana: its own home from Gero Sync (SOL, Send/Receive, SPL tokens) -->
    <SolanaHome v-else-if="isSolana" @action="handleAction" />

    <template v-else>
      <!-- Midnight: the notices above the balance, at most two by precedence
           (MidnightNoticeSlot.vue). Renders nothing otherwise. -->
      <MidnightNoticeSlot v-if="isMidnight" layout="panel" class="home-upgrade-banner" @send-again="showMidnightSend = true" />

      <BitcoinMaintenanceNotice class="ma-3" />

      <!-- Funds still being confirmed are in the balance (issue 1515). A dot in a corner of the
           balance says so, with the words in its tooltip; it moves nothing. -->
      <div class="home-balance">
        <BalanceSection @buy-sell="handleBuySell" />
        <ConfirmingFundsDot explains class="home-balance__status" />
      </div>
      <!-- Funds left out because their own transaction contradicts what was reported: rare. -->
      <RefusedFundsNote class="mb-3" />

      <QuickActions
        :disabled-ids="midnightSendPaused ? ['send'] : []"
        :described-by="midnightSendPaused ? 'home-send-paused' : undefined"
        @action="handleAction"
      />
      <p v-if="midnightSendPaused" id="home-send-paused" class="home-send-paused t-caption" data-testid="home-send-paused">
        {{ midnightSendHeldText }}
      </p>

      <!-- Midnight: a connected site's transaction in flight (Prove → Fund → Submit) -->
      <MiniSiteActivity v-if="isMidnight" />
      <!-- Midnight: compact DUST battery replaces the (Cardano-centric) carousel -->
      <MiniDustGauge v-if="isMidnight" :class="{ 'g-stale': midnightRefreshing }" />
      <MiniProofServerWidget v-if="isMidnight" />
      <!-- Cashback: only where the dashboard opens its page, so not on Bitcoin -->
      <FeaturedCarousel v-if="showCashback" />

      <div class="section-header">
        <span class="text-subtitle-2 white--text font-weight-bold">
          {{ $t('miniGero.tokens') }}
        </span>
        <span v-if="tokenCount > 0" class="text-caption grey--text">
          {{ tokenCount }}
        </span>
      </div>

      <TokenList :class="{ 'g-stale': isMidnight && midnightRefreshing }" @select="handleTokenSelect" />
    </template>

    <!-- Flow sheets -->
    <SendSheet v-model="showSend" />
    <MidnightSendSheet v-model="showMidnightSend" />
    <BitcoinSendSheet v-if="isBitcoin" v-model="showBitcoinSend" />
    <SolanaSendSheet v-if="isSolana" v-model="showSolanaSend" />
    <ReceiveSheet v-model="showReceive" />
    <SwapSheet v-model="showSwap" />
    <BuySellSheet v-model="showBuySell" />
    <!-- Token Detail Bottom Sheet -->
    <BottomSheet
      :model-value="showTokenDetail"
      @update:model-value="showTokenDetail = $event"
      :title="selectedToken?.ticker || selectedToken?.name || ''"
      height="70%"
    >
      <div v-if="selectedToken" class="token-detail">
        <div class="detail-header">
          <v-avatar size="48" class="mb-3">
            <img
              v-if="selectedToken.img"
              :src="selectedToken.img"
              :alt="selectedToken.ticker || selectedToken.name"
            />
            <v-icon v-else size="28" color="var(--g-text-3)">mdi-circle-outline</v-icon>
          </v-avatar>
          <div class="text-h6 white--text font-weight-bold">
            {{ selectedToken.ticker || selectedToken.name }}
          </div>
          <div class="text-body-2 grey--text" v-if="selectedToken.price">
            {{ formatPrice(selectedToken.price) }}
            <span
              v-if="selectedToken.change !== null && selectedToken.change !== undefined"
              :class="selectedToken.change >= 0 ? 'green-text' : 'red-text'"
              class="ml-1"
            >
              {{ selectedToken.change >= 0 ? '+' : '' }}{{ selectedToken.change.toFixed(2) }}%
            </span>
          </div>
        </div>

        <v-divider class="my-4" />

        <!-- The issuer is winding this token down (issue 1780). -->
        <TokenSunsetNotice :sunset="marketDetail?.sunset" class="mb-4" />

        <!-- Holdings -->
        <div class="detail-row">
          <span class="text-caption grey--text">{{ $t('miniGero.balance') }}</span>
          <span class="text-body-2 white--text">{{ formatDetailAmount(selectedToken) }}</span>
        </div>
        <div class="detail-row" v-if="selectedToken.price && !(showsPlainAda() && selectedToken.unit === 'lovelace')">
          <span class="text-caption grey--text">{{ $t('miniGero.value') }}</span>
          <span class="text-body-2 white--text">{{ formatDetailValue(selectedToken) }}</span>
        </div>

        <!-- Part (or all) of the balance is staked in a dApp: what can be sent, what each dApp
             holds, and where to unstake it. -->
        <DappStakedBreakdown
          v-if="selectedStaked"
          :available="selectedStaked.available"
          :parts="selectedStaked.parts"
          :ticker="selectedToken.ticker || selectedToken.name || ''"
          :hide-amounts="!!walletStore.config?.hideBalances"
          :ada="selectedToken.unit === 'lovelace'"
          class="mt-4"
        />

        <!-- Gero's own Send (CIP-113): only on the locked row of a registered token. -->
        <div v-if="canSendSelected" class="mt-4">
          <p class="t-caption grey--text mb-2">{{ $t('programmableTokens.noSwapCanSend') }}</p>
          <v-btn class="geroButton" block data-testid="home-programmable-send" @click="openProgrammableSend()">
            {{ $t('common.send') }}
          </v-btn>
        </div>

        <!-- Market data (from useMarketData) -->
        <template v-if="marketDetail">
          <div class="detail-row" v-if="marketDetail.mcap">
            <span class="text-caption grey--text">{{ $t('miniGero.marketCap') }}</span>
            <span class="text-body-2 white--text">{{ formatCompact(marketDetail.mcap) }}</span>
          </div>
          <div class="detail-row" v-if="marketDetail.volume24h">
            <span class="text-caption grey--text">{{ $t('miniGero.volume24h') }}</span>
            <span class="text-body-2 white--text">{{ formatCompact(marketDetail.volume24h) }}</span>
          </div>
          <div class="detail-row" v-if="marketDetail.tvl">
            <span class="text-caption grey--text">{{ $t('miniGero.tvl') }}</span>
            <span class="text-body-2 white--text">{{ formatCompact(marketDetail.tvl) }}</span>
          </div>
          <div class="detail-row" v-if="marketDetail.holders">
            <span class="text-caption grey--text">{{ $t('miniGero.holders') }}</span>
            <span class="text-body-2 white--text">{{ marketDetail.holders.toLocaleString('en-US') }}</span>
          </div>
          <div class="detail-row" v-if="!marketDetail.isNative && marketDetail.priceAda && !showsPlainAda()">
            <span class="text-caption grey--text">{{ $t('miniGero.priceInAda') }}</span>
            <span class="text-body-2 white--text">{{ formatAdaPrice(marketDetail.priceAda) }}</span>
          </div>
        </template>
      </div>
    </BottomSheet>
    <ProgrammableSendSheet
      v-if="programmableSendToken?.unit"
      v-model="showProgrammableSend"
      :unit="programmableSendToken.unit"
      :ticker="programmableSendToken.ticker"
      :name="programmableSendToken.name"
      :decimals="rowDecimals(programmableSendToken)"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { useRouter } from 'vue-router';
import { walletStore } from '@/stores/walletStore';
import { midnightStore } from '@/stores/midnightStore';
import { midnightTokenBalances } from '@/chains/midnight/midnightTokenBalances';
import { Blockchain, Network } from '@/models/types';
import { useMarketData } from '@/modules/market/composables/useMarketData';
import { useAdaLovelace } from '../composables/useAdaLovelace';
import { BITCOIN_UNIT, useBitcoinHolding } from '../composables/useBitcoinHolding';
import { listedTokens, rowTotalQuantity, tokenRowDecimals, wholeUnits, type ListableToken } from '../composables/listedTokens';
import { stakedLovelaceParts, stakedPartsByUnit } from '@/shared/utils/dappStakedUnits';
import type { StakedPart } from '@/shared/utils/holdingRow';
import DappStakedBreakdown from '@/shared/components/DappStakedBreakdown.vue';
import AdaPriceHeroCard from '@/modules/portfolio/components/AdaPriceHeroCard.vue';
import FundingCard from '@/modules/portfolio/components/FundingCard.vue';
import PerkTeasers from '@/modules/portfolio/components/PerkTeasers.vue';
import BalanceSection from '../components/BalanceSection.vue';
import QuickActions from '../components/QuickActions.vue';
import MidnightNoticeSlot from '@/modules/dashboard/components/MidnightNoticeSlot.vue';
import { useMidnightSendHold } from '@/shared/composables/useMidnightSendHold';
import { useMidnightRefresh } from '@/shared/composables/useMidnightRefresh';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { showsPlainAda } from '@/shared/utils/adaDisplay';
import { amountDecimals } from '@/shared/utils/displayCurrency';
import { formatBalance, formatBtc, formatMoney } from '@/shared/utils/format';
import { cashbackAvailable } from '@/modules/earn/earnAvailability';
import FeaturedCarousel from '../components/FeaturedCarousel.vue';
import MiniDustGauge from '../components/MiniDustGauge.vue';
import MiniProofServerWidget from '../components/MiniProofServerWidget.vue';
import MiniSiteActivity from '../components/MiniSiteActivity.vue';
import TokenList from '../components/TokenList.vue';
import BottomSheet from '../components/BottomSheet.vue';
import SendSheet from '../components/flows/SendSheet.vue';
import MidnightSendSheet from '../components/flows/MidnightSendSheet.vue';
import SolanaHome from '../components/SolanaHome.vue';
import BitcoinSendSheet from '../components/flows/BitcoinSendSheet.vue';
import SolanaSendSheet from '../components/flows/SolanaSendSheet.vue';
import ReceiveSheet from '../components/flows/ReceiveSheet.vue';
import SwapSheet from '../components/flows/SwapSheet.vue';
import BuySellSheet from '../components/flows/BuySellSheet.vue';
import ProgrammableSendSheet from '../components/flows/ProgrammableSendSheet.vue';
import { canSendProgrammable } from '@/shared/utils/programmableTokenDisplay';
import TokenSunsetNotice from '@/shared/components/TokenSunsetNotice.vue';
import BitcoinMaintenanceNotice from '@/shared/components/BitcoinMaintenanceNotice.vue';
import ConfirmingFundsDot from '@/shared/components/ConfirmingFundsDot.vue';
import RefusedFundsNote from '@/shared/components/RefusedFundsNote.vue';

const { convertFiat, getCurrencySymbol } = useCurrencyConverter();
const router = useRouter();
const { getTokenByUnit } = useMarketData();
const { adaLovelace } = useAdaLovelace();
const { isBitcoin, sats: bitcoinSats } = useBitcoinHolding();

const showSend = ref(false);
const showMidnightSend = ref(false);
const showSolanaSend = ref(false);
const showBitcoinSend = ref(false);
// A send typed on one wallet never carries over to another
watch(() => walletStore.loggedWallet?.id, () => { showBitcoinSend.value = false; });
const showReceive = ref(false);
const showSwap = ref(false);
const showBuySell = ref(false);
const showTokenDetail = ref(false);
// Token rows emitted by TokenList: wallet token enriched with display fields.
interface HomeTokenRow {
  unit?: string;
  ticker?: string;
  name?: string;
  img?: string;
  price?: number;
  change?: number | null;
  quantity?: number | string | bigint;
  /** Only on the pinned ADA row; a wallet token states them in `metadata` (read through rowDecimals). */
  decimals?: number;
  metadata?: { ticker?: string; decimals?: number };
  /** The locked (CIP-113) row of a token, which TokenList lists apart from an ordinary holding. */
  isProgrammable?: boolean;
  cip113Registered?: boolean;
  /** Raw quantities of the unit staked in dApps; `quantity` stays the available part. */
  stakedInDapps?: StakedPart[];
}

const selectedToken = ref<HomeTokenRow | null>(null);

// Only the locked row: a token also held normally has a second, ordinary row.
const canSendSelected = computed(() =>
  selectedToken.value?.isProgrammable === true && canSendProgrammable(selectedToken.value));
const showProgrammableSend = ref(false);
const programmableSendToken = ref<HomeTokenRow | null>(null);

function openProgrammableSend() {
  programmableSendToken.value = selectedToken.value;
  showTokenDetail.value = false;
  showProgrammableSend.value = true;
}

const showCashback = computed(() => cashbackAvailable(walletStore.loggedWallet?.chain, walletStore.loggedWallet?.network));
const isMidnight = computed(() => walletStore.loggedWallet?.chain === Blockchain.MIDNIGHT);
const isSolana = computed(() => walletStore.loggedWallet?.chain === Blockchain.SOLANA);
// One reason Midnight Send is held, if it is: update required, the network
// upgrade, or a rebuild in progress (useMidnightSendHold.ts), said once under it.
const midnightSendHold = useMidnightSendHold(() => (isMidnight.value ? walletStore.loggedWallet?.network : ''));
const midnightSendPaused = midnightSendHold.held;
const midnightSendHeldText = midnightSendHold.sendTextShort;
/** Midnight data is being rebuilt (midnightRefresh.ts): the values below show the last ones the wallet knew, greyed. */
const { refreshing: midnightRefreshing } = useMidnightRefresh();

// Mirrors the dashboard's isEmptyMainnet exactly (mini-gero must mirror the
// dashboard, never approximate): mainnet Cardano whose account row is absent
// (never-used address) or confirms a zero balance.
const isEmptyMainnet = computed(() =>
  walletStore.loggedWallet?.chain === Blockchain.CARDANO &&
  walletStore.loggedWallet?.network === Network.MAINNET &&
  (!walletStore.account || walletStore.account?.controlled_amount === '0'));

// The rows TokenList shows below the pinned ADA row, CIP-113 holdings included: the same rule
// (listedTokens), so the header never counts fewer rows than the list draws.
const ftCount = computed(() => listedTokens(
  walletStore.tokens as Record<string, ListableToken> | null,
  walletStore.programmableTokens as Record<string, ListableToken> | null,
  stakedPartsByUnit(walletStore.dappStaked),
).length);

// Midnight shows NIGHT + DUST rows. For Cardano, match TokenList: a truly empty
// wallet (0 ADA, no tokens) shows no rows, so the header count is 0 (hidden).
// Otherwise ADA is pinned → +1.
const tokenCount = computed(() => {
  // NIGHT is pinned; every other unshielded colour the wallet holds is a row
  // (TokenList's midnightTokenRows). DUST lives in its own gauge, not the list.
  if (isMidnight.value) return 1 + Object.keys(midnightTokenBalances(midnightStore.utxos)).length;
  if (isBitcoin.value) return bitcoinSats.value > 0n ? 1 : 0;
  // ADA staked in a dApp keeps the pinned row (TokenList's isEmpty counts it too).
  const stakedLovelace = stakedLovelaceParts(walletStore.dappStaked).reduce((sum, part) => sum + part.quantity, 0);
  if (adaLovelace.value + stakedLovelace === 0 && ftCount.value === 0) return 0;
  return ftCount.value + 1; // +1 for ADA
});

function handleBuySell() {
  showBuySell.value = true;
}

function handleAction(id: string) {
  // Midnight send/receive are both native in the sidepanel now: MidnightSendSheet
  // (unshielded NIGHT only, mirrors MidnightSendDialog.vue) and ReceiveSheet
  // (Public/Private/DUST address tabs).
  switch (id) {
    case 'send':
      if (isMidnight.value) {
        if (midnightSendPaused.value) return;
        showMidnightSend.value = true;
      } else if (isSolana.value) {
        showSolanaSend.value = true;
      } else if (isBitcoin.value) {
        showBitcoinSend.value = true;
      } else {
        showSend.value = true;
      }
      break;
    case 'receive':
      showReceive.value = true;
      break;
    case 'perps':
      router.push('/perps');
      break;
  }
}

function handleTokenSelect(token: HomeTokenRow) {
  selectedToken.value = token;
  showTokenDetail.value = true;
}

/** The selected row's split when part of it is staked in a dApp, in whole units. */
const selectedStaked = computed(() => {
  const token = selectedToken.value;
  if (!token?.stakedInDapps?.length) return null;
  return {
    available: wholeUnits(token, Number(token.quantity ?? 0)),
    parts: token.stakedInDapps.map(part => ({ dappName: part.dappName, balance: wholeUnits(token, part.quantity) })),
  };
});

// Look up market data for the selected token
const marketDetail = computed(() => {
  if (!selectedToken.value) return null;
  const unit = selectedToken.value.unit === 'lovelace' ? 'lovelace' : selectedToken.value.unit;
  return getTokenByUnit(unit) || null;
});

function formatPrice(usd: number): string {
  if (!usd) return '';
  const symbol = getCurrencySymbol();
  const price = convertFiat(usd);
  if (price < 0.001) return `<${symbol}0.001`;
  return symbol + price.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: price < 1 ? 6 : 2,
  });
}

/**
 * A row's decimals as its TokenList row reads them; 0 (base units, as that row shows them) when
 * the row states none. The sheet's balance, its value and its Send all count with this one figure.
 */
function rowDecimals(token: HomeTokenRow): number {
  return tokenRowDecimals(token) ?? 0;
}

// The balance and value count what is staked in dApps too, as the list row does.
function formatDetailAmount(token: HomeTokenRow): string {
  if (token.unit === BITCOIN_UNIT) return `${formatBtc(Number(token.quantity ?? 0))} ${token.ticker}`;
  const amount = wholeUnits(token, rowTotalQuantity(token));
  return amount.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 6,
  }) + ' ' + (token.ticker || token.name || '');
}

function formatDetailValue(token: HomeTokenRow): string {
  if (!token.price) return '--';
  const amount = wholeUnits(token, rowTotalQuantity(token));
  return formatMoney(convertFiat(amount * token.price), getCurrencySymbol());
}

function formatCompact(usd: number): string {
  if (!usd) return '--';
  const symbol = getCurrencySymbol();
  return symbol + formatBalance(convertFiat(usd), amountDecimals(symbol));
}

function formatAdaPrice(price: number): string {
  if (!price) return '--';
  return '₳' + price.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: price < 1 ? 8 : 4,
  });
}
</script>

<style scoped>
/* The confirming chip sits over the balance's top padding: out of the flow, so it moves nothing. */
.home-balance {
  position: relative;
}

.home-balance__status {
  position: absolute;
  top: var(--g-s-1);
  right: var(--g-s-3);
}

/* The Midnight notice slot, on the panel's gutter. */
.home-upgrade-banner {
  margin: var(--g-s-3) var(--g-s-3) 0;
}

/* Why Send is held: under the actions, before the widgets. */
.home-send-paused {
  margin: 0 var(--g-s-4) var(--g-s-3);
  color: var(--g-text-2);
  text-align: center;
}

.home-page {
  display: flex;
  flex-direction: column;
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  padding-bottom: 16px;
}

/* Empty-mainnet stack: the dashboard's hero cards, stacked for the narrow
   panel. The chart card needs a definite height (its chart area flex-grows). */
.empty-stack {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-3);
}

.empty-stack__chart {
  height: 200px;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 16px 8px;
}

/* Token detail bottom sheet styles */
.token-detail {
  display: flex;
  flex-direction: column;
}

.detail-header {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}

.detail-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 0;
  border-bottom: 1px solid var(--g-hairline-2);
}

.detail-row:last-child {
  border-bottom: none;
}

.green-text {
  color: var(--g-success);
}

.red-text {
  color: var(--g-error);
}
</style>
