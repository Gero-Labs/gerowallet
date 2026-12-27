<template>
  <!-- Midnight: NIGHT + DUST rows from midnightStore (mirrors the dashboard's
       Midnight holdings) — the Cardano rows below make no sense on this chain. -->
  <div v-if="isMidnight" class="token-list glass-panel table-frost">
    <div class="token-item ada-row">
      <div class="token-left">
        <v-avatar size="36" class="token-avatar ada-avatar">
          <img :src="midnightLogo" alt="NIGHT" style="width: 24px; height: 24px" />
        </v-avatar>
        <div class="token-info">
          <div class="token-name text-body-2 text-truncate" style="font-weight: 600">
            {{ nightTicker }}
            <v-icon size="x-small" color="primary" class="ml-1" style="margin-top: -2px">mdi-check-decagram</v-icon>
          </div>
          <div class="token-amount text-caption grey--text">
            {{ hideBalances ? '••••••' : formattedNightBalance }}
          </div>
        </div>
      </div>
      <div class="token-right">
        <div class="token-value text-body-2 grey--text">--</div>
        <div v-if="showNightBreakdown" class="token-change t-caption g-num">
          {{ hideBalances ? '••••••' : nightBreakdownText }}
        </div>
      </div>
    </div>
    <!-- Every other unshielded token colour the wallet holds (USDM, …), mirroring
         the dashboard's MidnightHoldingsTable rows: registry metadata when the
         colour is listed, otherwise the raw colour prefix and base units. -->
    <div v-for="row in midnightTokenRows" :key="row.color" class="token-item">
      <div class="token-left">
        <v-avatar size="36" class="token-avatar" :class="{ 'ada-avatar': !row.image }">
          <img v-if="row.image" :src="row.image" :alt="row.ticker" />
          <v-icon v-else size="20" color="var(--g-icon-faint)">mdi-circle-multiple-outline</v-icon>
        </v-avatar>
        <div class="token-info">
          <div class="token-name text-body-2 text-truncate" style="font-weight: 600">{{ row.ticker }}</div>
          <div class="token-amount text-caption grey--text">
            {{ hideBalances ? '••••••' : row.balanceFormatted }}
          </div>
        </div>
      </div>
      <div class="token-right">
        <div v-if="row.valueFormatted" class="token-value text-body-2">
          {{ hideBalances ? `${getCurrencySymbol()}•••` : row.valueFormatted }}
        </div>
        <div v-else class="token-value text-body-2 grey--text">--</div>
        <div
          v-if="row.change24h !== null"
          class="token-change text-caption"
          :class="row.change24h >= 0 ? 'green-text' : 'red-text'"
        >
          {{ row.change24h >= 0 ? '+' : '' }}{{ row.change24h.toFixed(2) }}%
        </div>
      </div>
    </div>
  </div>

  <div v-else class="token-list glass-panel table-frost">
    <!-- The chain's own coin (ADA, BTC) pinned at top (hidden on a truly empty wallet) -->
    <div v-if="!isEmpty" class="token-item ada-row" @click="handleSelect(nativeToken)">
      <div class="token-left">
        <v-avatar size="36" class="token-avatar ada-avatar">
          <img :src="nativeLogo" :alt="nativeTicker" />
        </v-avatar>
        <div class="token-info">
          <div class="token-name text-body-2 text-truncate" style="font-weight: 600">
            {{ nativeTicker }}
            <v-icon size="x-small" color="primary" class="ml-1" style="margin-top: -2px">mdi-check-decagram</v-icon>
          </div>
          <div class="token-amount text-caption grey--text">
            {{ hideBalances ? '••••••' : formattedNativeBalance }}
          </div>
          <!-- The ADA above locked with dApp staking positions: shown, never sendable. -->
          <template v-if="!hideBalances">
            <DappStakedChip
              v-for="part in nativeToken.stakedInDapps ?? []"
              :key="part.dappName"
              :dapp-name="part.dappName"
              :balance="wholeUnits(nativeToken, part.quantity)"
              :ticker="nativeTicker"
              class="token-staked-chip"
            />
          </template>
        </div>
      </div>
      <div class="token-right">
        <!-- In plain ADA the value of ADA is the amount on the left. -->
        <template v-if="isBitcoin || !showsPlainAda()">
          <div class="token-value text-body-2" v-if="nativeFiatValue">
            {{ hideBalances ? `${getCurrencySymbol()}•••` : formatValue(nativeFiatValue) }}
          </div>
          <div class="token-value text-body-2 grey--text" v-else>--</div>
        </template>
        <div
          v-if="nativePriceChange !== null"
          class="token-change text-caption"
          :class="nativePriceChange >= 0 ? 'green-text' : 'red-text'"
        >
          {{ nativePriceChange >= 0 ? '+' : '' }}{{ nativePriceChange.toFixed(2) }}%
        </div>
      </div>
    </div>

    <!-- Token items -->
    <template v-if="filteredTokens.length > 0">
      <div
        v-for="token in filteredTokens"
        :key="tokenRowKey(token.unit ?? '', token.isProgrammable, token.isListed)"
        class="token-item"
        @click="handleSelect(token)"
      >
        <div class="token-left">
          <v-avatar size="36" class="token-avatar">
            <img
              v-if="getTokenImg(token)"
              :src="getTokenImg(token)"
              :alt="getTokenName(token)"
              @error="onImgError($event)"
            />
            <v-icon v-else size="20" color="var(--g-text-3)">mdi-circle-outline</v-icon>
          </v-avatar>
          <div class="token-info">
            <!-- Only the name truncates: the lock or check sits outside the ellipsis, so a long
                 name ("Minswap Dummy Test") no longer cuts its badge off with it. The flex row
                 centres the icon, so it needs no nudge: with the old -2px it sat 1px higher
                 than in the inline layout it replaced. -->
            <div class="token-name token-name-row text-body-2">
              <span class="text-truncate">{{ getTokenName(token) }}</span>
              <v-tooltip location="top" v-if="token.isProgrammable && token.cip113Registered"  :open-delay="300" content-class="custom-tooltip">
                <template v-slot:activator="{ props: activatorProps }">
                  <v-icon
                    size="x-small"
                    color="var(--g-warning)"
                    class="ml-1 flex-shrink-0"
                    v-bind="activatorProps"
                  >mdi-lock-outline</v-icon>
                </template>
                {{ $t(programmableTooltipKey(token.unit)) }}
              </v-tooltip>
              <v-icon
                v-else-if="token.verified"
                size="x-small"
                color="primary"
                class="ml-1 flex-shrink-0"
              >mdi-check-decagram</v-icon>
              <TokenSunsetBadge :sunset="tokenSunset(token.unit)" />
            </div>
            <div class="token-amount text-caption grey--text">
              {{ hideBalances ? '••••••' : formatTokenAmount(token) }}
            </div>
            <!-- The part of the amount above staked in a dApp: shown, never sendable. -->
            <template v-if="!hideBalances">
              <DappStakedChip
                v-for="part in token.stakedInDapps ?? []"
                :key="part.dappName"
                :dapp-name="part.dappName"
                :balance="wholeUnits(token, part.quantity)"
                :ticker="getTokenName(token)"
                class="token-staked-chip"
              />
            </template>
          </div>
        </div>
        <div class="token-right">
          <div class="token-value text-body-2" v-if="getTokenPrice(token)">
            {{ hideBalances ? `${getCurrencySymbol()}•••` : formatValue(getTokenFiatValue(token)) }}
          </div>
          <div class="token-value text-body-2 grey--text" v-else>--</div>
          <div
            v-if="getTokenChange(token) !== null"
            class="token-change text-caption"
            :class="getTokenChange(token) >= 0 ? 'green-text' : 'red-text'"
          >
            {{ getTokenChange(token) >= 0 ? '+' : '' }}{{ getTokenChange(token).toFixed(2) }}%
          </div>
        </div>
      </div>
    </template>

    <!-- The lock icon on a row says a token is different; this says what to do about it.
         Shown only when the wallet actually holds one, so it never becomes chrome. -->
    <div v-if="hasProgrammableHoldings" class="programmable-note text-caption">
      <v-icon size="x-small" color="var(--g-warning)" class="mr-1">mdi-lock-outline</v-icon>
      {{ $t(programmableListFootnoteKey()) }}
    </div>

    <!-- Empty state: only a truly empty wallet (no ADA or BTC, no tokens) reaches here,
         so the pinned row is hidden and this stands alone — no contradiction. -->
    <div v-if="isEmpty" class="empty-state">
      <v-icon size="40" color="var(--g-text-3)">mdi-wallet-outline</v-icon>
      <div class="text-body-2 grey--text mt-2">{{ $t('miniGero.noTokens') }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, toRefs } from 'vue';
import { programmableListFootnoteKey, programmableTooltipKey } from '@/shared/utils/programmableTokenDisplay';
import { tokenRowKey } from '@/shared/utils/tokenRowKey';
import { walletStore } from '@/stores/walletStore';
import { priceStore } from '@/stores/priceStore';
import { resolveIcon, applyTokenImageOverride } from '@/shared/utils/resolver';
import { useAdaLovelace } from '../composables/useAdaLovelace';
import { BITCOIN_UNIT, useBitcoinHolding } from '../composables/useBitcoinHolding';
import { getTokenByUnit, useMarketData } from '@/modules/market/composables/useMarketData';
import assetsUtil from '@/utils/assets';
import networks from '@/utils/networks';
import midnightLogo from '@/assets/svg/midnight.svg';
import { midnightStore } from '@/stores/midnightStore';
import { Blockchain, Network } from '@/models/types';
import { MIDNIGHT_DECIMALS } from '@/chains/midnight/midnightTypes';
import { midnightTokenBalances } from '@/chains/midnight/midnightTokenBalances';
import { midnightTokenMeta } from '@/chains/midnight/midnightTokenRegistry';
import TokenSunsetBadge from '@/shared/components/TokenSunsetBadge.vue';
import { formatBtc, formatMoney, formatTokenQuantity } from '@/shared/utils/format';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { showsPlainAda } from '@/shared/utils/adaDisplay';
import { listedTokens, rowTotalQuantity, tokenRowDecimals, wholeUnits, withStakedLovelace } from '../composables/listedTokens';
import { stakedPartsByUnit } from '@/shared/utils/dappStakedUnits';
import type { StakedPart } from '@/shared/utils/holdingRow';
import DappStakedChip from '@/shared/components/DappStakedChip.vue';
import { useTranslation } from '@/shared/composables/useTranslation';

const { convertFiat, getCurrencySymbol } = useCurrencyConverter();

const { t } = useTranslation();
/** The issuer is winding this token down (issue 1780): the row carries the badge. */
const tokenSunset = (unit: string) => getTokenByUnit(unit)?.sunset ?? null;
const adaLogo = assetsUtil.cardanoBlueLogo;

// Native currency of the logged wallet's chain: the pinned native row shows
// the chain's ticker + mark, not a hardcoded ADA.
const nativeTicker = computed(() =>
  networks.resolveCurrencyTicker(walletStore.loggedWallet?.chain ?? '', walletStore.loggedWallet?.network ?? '') || 'ADA');
const nativeLogo = computed(() =>
  networks.resolveCurrencyImage(walletStore.loggedWallet?.chain ?? '', walletStore.loggedWallet?.network ?? '') || adaLogo);

// ── Midnight branch ───────────────────────────────────────────────────────────
const isMidnight = computed(() => walletStore.loggedWallet?.chain === Blockchain.MIDNIGHT);
const isMidnightMainnet = computed(() => isMidnight.value && walletStore.loggedWallet?.network === Network.MAINNET);
const nightTicker = computed(() => (isMidnightMainnet.value ? 'NIGHT' : 'tNIGHT'));

const MN_NIGHT_DIVISOR = 10n ** BigInt(MIDNIGHT_DECIMALS.NIGHT);

function formatMidnightUnits(value: bigint, divisor: bigint, digits: number): string {
  const whole = value / divisor;
  const frac = (value % divisor).toString().padStart(divisor.toString().length - 1, '0');
  return `${whole.toLocaleString('en-US')}.${frac.slice(0, digits)}`;
}

const formattedNightBalance = computed(() => {
  const total = (midnightStore.balances.nightUnshielded ?? 0n) + (midnightStore.balances.nightShielded ?? 0n);
  return formatMidnightUnits(total, MN_NIGHT_DIVISOR, 2);
});

// Public/private breakdown - same visibility rule as the dashboard's
// MidnightHoldingsTable and the sidepanel's BalanceSection (mirror rule).
const showNightBreakdown = computed(() =>
  midnightStore.shieldedSyncAvailable || (midnightStore.balances.nightShielded ?? 0n) > 0n);

const nightBreakdownText = computed(() => {
  const pub = formatMidnightUnits(midnightStore.balances.nightUnshielded ?? 0n, MN_NIGHT_DIVISOR, 2);
  const priv = formatMidnightUnits(midnightStore.balances.nightShielded ?? 0n, MN_NIGHT_DIVISOR, 2);
  return t('midnight.common.publicPrivateAmounts', { public: pub, private: priv });
});

interface MidnightTokenRow {
  color: string;
  ticker: string;
  balanceFormatted: string;
  valueFormatted: string;
  change24h: number | null;
  image?: string;
}

// Non-native unshielded colours, one row each — the same derivation as the
// dashboard's MidnightHoldingsTable (registry metadata; price and logo
// borrowed from the Cardano token the registry names, see
// midnightTokenRegistry.ts). An unlisted colour shows its prefix and base units.
const midnightTokenRows = computed<MidnightTokenRow[]>(() => {
  if (!isMidnight.value) return [];
  return Object.entries(midnightTokenBalances(midnightStore.utxos)).map(([color, amount]) => {
    const meta = midnightTokenMeta(color);
    if (!meta) {
      return {
        color,
        // Head+tail, as the dashboard's MidnightHoldingsTable: a prefix-only
        // label lets an issuer grind a colliding prefix and pass one unlisted
        // token off as another.
        ticker: `${color.slice(0, 8)}…${color.slice(-6)}`,
        balanceFormatted: amount.toString(),
        valueFormatted: '',
        change24h: null,
      };
    }
    const divisor = 10n ** BigInt(meta.decimals);
    const market = meta.cardanoPriceUnit ? getTokenByUnit(meta.cardanoPriceUnit) : undefined;
    const priceUsd = market?.price ?? 0;
    const units = Number(amount) / Number(divisor);
    return {
      color,
      ticker: meta.symbol,
      balanceFormatted: `${formatMidnightUnits(amount, divisor, 2)} ${meta.symbol}`,
      valueFormatted: priceUsd > 0 ? formatMoney(convertFiat(units * priceUsd), getCurrencySymbol()) : '',
      change24h: priceUsd > 0 && market?.change24h != null ? market.change24h : null,
      image: market?.img || undefined,
    };
  });
});
interface TokenMetadata {
  ticker?: string;
  name?: string;
  logo?: string;
  image?: string;
  decimals?: number;
}

interface TokenLike {
  unit?: string;
  policy_id?: string;
  name?: string;
  ticker?: string;
  img?: string;
  quantity?: number | bigint | string;
  decimals?: number;
  verified?: boolean;
  isScam?: boolean;
  isProgrammable?: boolean;
  /** Locked at the PLB address AND listed in the CIP-113 registry (issue 1267). */
  cip113Registered?: boolean;
  isListed?: boolean;
  /** Raw quantities of the unit staked in dApps (listedTokens); `quantity` stays the available part. */
  stakedInDapps?: StakedPart[];
  metadata?: TokenMetadata;
  [key: string]: unknown;
}

const emit = defineEmits<{
  (e: 'select', token: TokenLike): void;
}>();

const { tokens: rawTokens, programmableTokens: rawProgrammableTokens } = toRefs(walletStore);

/**
 * True when this wallet holds a CIP-113 token on a network that supports them. Gated on
 * resolveProgrammableTokenSupport so the note can never claim support the build lacks.
 */
const hasProgrammableHoldings = computed(() => {
  const wallet = walletStore.loggedWallet;
  if (!wallet?.chain || !wallet?.network) return false;
  if (!networks.resolveProgrammableTokenSupport(wallet.chain, wallet.network)) return false;
  return Object.keys(rawProgrammableTokens.value || {}).length > 0;
});
const hideBalances = computed(() => walletStore.config?.hideBalances || false);
const { adaData } = useMarketData();

const { isBitcoin, sats: bitcoinSats, priceUsd: btcPriceUsd, change24h: btcChange24h } = useBitcoinHolding();

const adaPrice = computed(() => adaData.value?.priceUsd || priceStore.adaUsd?.lastPrice || 0);

// ADA balance from UTXOs (in lovelace) — shared composable
const { adaLovelace: adaBalanceLovelace } = useAdaLovelace();

// Spendable plus what is staked in dApps (adaToken), as the dashboard's ADA row counts it.
const nativeBalance = computed(() => wholeUnits(nativeToken.value, rowTotalQuantity(nativeToken.value)));

const formattedNativeBalance = computed(() => {
  if (isBitcoin.value) return formatBtc(bitcoinSats.value);
  const val = nativeBalance.value;
  if (val === 0) return '0';
  return val.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: val < 1 ? 6 : 2,
  });
});

const nativeFiatValue = computed(() => nativeBalance.value * nativeToken.value.price);
const nativePriceChange = computed(() => nativeToken.value.change);

const adaPriceChange = computed<number | null>(() => {
  return adaData.value?.priceChange24h ?? priceStore.adaUsd?.priceChangePercentage ?? null;
});

// ADA locked with dApp staking positions folds in as `stakedInDapps` (withStakedLovelace), as on
// the dashboard; `quantity` stays the spendable lovelace. The Send sheet reads its own balance.
const adaToken = computed(() => withStakedLovelace({
  unit: 'lovelace',
  policy_id: '',
  name: nativeTicker.value,
  ticker: nativeTicker.value,
  img: nativeLogo.value,
  quantity: adaBalanceLovelace.value,
  decimals: 6,
  verified: true,
  price: adaPrice.value,
  change: adaPriceChange.value,
}, walletStore.dappStaked));

const bitcoinToken = computed(() => ({
  unit: BITCOIN_UNIT,
  policy_id: '',
  name: nativeTicker.value,
  ticker: nativeTicker.value,
  img: nativeLogo.value,
  quantity: Number(bitcoinSats.value),
  decimals: 8,
  verified: true,
  price: btcPriceUsd.value,
  change: btcChange24h.value,
}));

// The pinned row: the coin of the wallet's own chain.
const nativeToken = computed<typeof adaToken.value>(() => (isBitcoin.value ? bitcoinToken.value : adaToken.value));

// walletStore.tokens (enriched with img, verified, isScam from resolver) plus the CIP-113
// holdings and the tokens staked in dApps, filtered by the rule HomePage's header count uses too
// (listedTokens). The rows are copies: the store's records, which Send reads, are untouched.
const filteredTokens = computed(() =>
  listedTokens(
    rawTokens.value as Record<string, TokenLike> | null,
    rawProgrammableTokens.value as Record<string, TokenLike> | null,
    stakedPartsByUnit(walletStore.dappStaked),
    // A unit held only staked has no wallet record: its decimals, ticker and logo come from the
    // network store, then this market data, then the registry (stakedOnlyToken).
    { market: getTokenByUnit },
  ).sort((a: TokenLike, b: TokenLike) => getTokenFiatValue(b) - getTokenFiatValue(a)),
);

// A truly empty wallet holds no ADA (or BTC) and no other tokens. In that case we hide
// the pinned 0 row and show a single empty state instead of a "0" holding.
const isEmpty = computed(() => rowTotalQuantity(nativeToken.value) === 0 && filteredTokens.value.length === 0);

function getTokenImg(token: TokenLike): string {
  const name = token.metadata?.ticker || token.name || token.metadata?.name;
  // Prefer main-page market data logo (single source of truth, keyed by unit),
  // then fall back to the token's own / on-chain metadata image.
  const marketImg = getTokenByUnit(token.unit)?.img;
  const baseImg = marketImg || token.img || (token.metadata?.logo ? resolveIcon(token.metadata.logo) : '') || (token.metadata?.image ? resolveIcon(token.metadata.image) : '') || '';
  return applyTokenImageOverride(name, baseImg);
}

function getTokenName(token: TokenLike): string {
  return token.metadata?.ticker || token.name || token.metadata?.name || 'Unknown';
}

function getTokenPrice(token: TokenLike): number {
  const marketToken = getTokenByUnit(token.unit);
  if (marketToken?.price) return marketToken.price;
  return 0;
}

function getTokenChange(token: TokenLike): number | null {
  const marketToken = getTokenByUnit(token.unit);
  return marketToken?.change24h ?? null;
}

// A row's amount and value count what is staked in dApps too, as the dashboard's holdings do.
function getTokenFiatValue(token: TokenLike): number {
  const price = getTokenPrice(token);
  if (!price) return 0;
  return wholeUnits(token, rowTotalQuantity(token)) * price;
}

function formatTokenAmount(token: TokenLike): string {
  return formatTokenQuantity(wholeUnits(token, rowTotalQuantity(token)), tokenRowDecimals(token) ?? 0);
}

/** A USD value in the display currency; under its smallest unit "<$0.01". */
function formatValue(usd: number): string {
  return formatMoney(convertFiat(usd), getCurrencySymbol(), { floor: true });
}

function handleSelect(token: TokenLike) {
  emit('select', token);
}

function onImgError(event: Event) {
  const img = event.target as HTMLImageElement;
  img.style.display = 'none';
}
</script>

<style scoped>
.programmable-note {
  display: flex;
  align-items: center;
  padding: var(--g-s-2) var(--g-s-3);
  color: var(--g-text-3);
  line-height: 1.4;
}

/* The list is one glass card, the rows plain inside it: one blurred surface, not one per row. */
.token-list {
  display: flex;
  flex-direction: column;
  padding: var(--g-s-1) 0;
}

.token-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 16px;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
  border-radius: var(--g-r-in);
  margin: 2px 8px;
  border: 1px solid transparent;
}

.token-item.ada-row {
  background: color-mix(in srgb, var(--g-accent) 4%, transparent);
  border-color: color-mix(in srgb, var(--g-accent) 10%, transparent);
}

.ada-avatar {
  background: color-mix(in srgb, var(--g-accent) 12%, transparent) !important;
}

.token-item:hover {
  background: var(--g-hairline-1);
  border-color: var(--g-hairline-1);
}

.token-item:active {
  background: var(--g-hairline-1);
}

.token-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}

.token-avatar {
  flex-shrink: 0;
  background: var(--g-hairline-1);
}

.token-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.token-name {
  font-size: 13px !important;
  font-weight: 500;
  color: var(--g-text-1);
  max-width: 140px;
}

.token-name-row {
  display: flex;
  align-items: center;
}

.token-amount {
  font-size: 11px !important;
}

.token-staked-chip {
  margin-top: 2px;
}

.token-right {
  text-align: right;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 1px;
}

.token-value {
  font-size: 13px !important;
  font-weight: 500;
  color: var(--g-text-1);
}

.token-change {
  font-size: 11px !important;
}

.green-text {
  color: var(--g-success) !important;
}

.red-text {
  color: var(--g-error) !important;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 32px 16px;
}
</style>
