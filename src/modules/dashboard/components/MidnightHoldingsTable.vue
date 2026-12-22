<template>
  <!-- Visual mirror of the Cardano `MarketTokenTable` for Midnight. Same
       column structure (TOKEN / BALANCE / PRICE / VALUE / 24H / MCAP /
       AVG COST / P&L) so the table reads identically across chains.
       Cells that don't apply to Midnight today render an em-dash, just
       like the Cardano table does for tokens missing market data. -->
  <div class="midnight-holdings-table-root">
  <MidnightPrivateBalances />
  <v-data-table
    density="compact"
    class="transparent tokens-table market-token-table"
    :headers="headers"
    :items="rows"
    :items-per-page="-1"
    hide-default-footer
    :header-props="{ 'sort-icon': 'mdi-menu-up' }"
  >
    <template v-slot:[`item.rank`]="{ index }">
      <span class="text--secondary" style="font-size: 12px">{{ index + 1 }}</span>
    </template>

    <template v-slot:[`item.name`]="{ item }">
      <v-list-item density="compact" class="px-0">
        <div class="my-0 g-list-action" style="margin-right: 12px !important">
          <v-avatar size="28" :color="item.iconBg">
            <v-img v-if="item.image" :src="item.image"  width="20" height="20" />
            <v-icon v-else size="small" :color="item.iconColor">{{ item.icon }}</v-icon>
          </v-avatar>
        </div>
        <div class="g-list-content">
          <v-list-item-title style="font-size: 13px">
            <span class="font-weight-bold">{{ item.ticker }}</span>
          </v-list-item-title>
          <v-list-item-subtitle style="font-size: 10px; opacity: 0.5">
            {{ item.name }}
          </v-list-item-subtitle>
        </div>
      </v-list-item>
    </template>

    <template v-slot:[`item.balance`]="{ item }">
      <v-skeleton-loader v-if="midnightLoading" type="text" width="110" style="margin-left: auto" />
      <div v-else style="text-align: right;">
        <div style="font-family: 'Roboto Mono', monospace; font-size: 12px;">
          {{ item.balanceFormatted }}
        </div>
        <div v-if="item.breakdownText" class="breakdown-row">
          <span class="t-caption g-num">{{ item.breakdownText }}</span>
        </div>
      </div>
    </template>

    <template v-slot:[`item.price`]="{ item }">
      <span class="text--secondary" style="font-size: 12px;">{{ item.price }}</span>
    </template>

    <template v-slot:[`item.value`]="{ item }">
      <span class="text--secondary" style="font-size: 12px;">{{ item.value }}</span>
    </template>

    <template v-slot:[`item.change24h`]="{ item }">
      <span
        class="g-num"
        :class="item.change24hRaw === null ? 'text--secondary' : (item.change24hRaw >= 0 ? 'delta-up' : 'delta-down')"
        style="font-size: 12px;"
      >{{ item.change24h }}</span>
    </template>

    <template v-slot:[`item.mcap`]="{ item }">
      <span class="text--secondary" style="font-size: 12px;">{{ item.mcap }}</span>
    </template>

    <template v-slot:[`item.avgCost`]="{ item }">
      <span class="text--secondary" style="font-size: 12px;">{{ item.avgCost }}</span>
    </template>

    <template v-slot:[`item.pnl`]="{ item }">
      <span class="text--secondary" style="font-size: 12px;">{{ item.pnl }}</span>
    </template>
  </v-data-table>

  </div>
</template>

<script setup lang="ts">
import MidnightPrivateBalances from '@/modules/dashboard/components/MidnightPrivateBalances.vue';
import { computed, toRefs, watch } from 'vue';
import { midnightStore } from '@/stores/midnightStore';
import { walletStore } from '@/stores/walletStore';
import { Network } from '@/models/types';
import { MIDNIGHT_DECIMALS } from '@/chains/midnight/midnightTypes';
import { midnightTokenBalances } from '@/chains/midnight/midnightTokenBalances';
import { midnightTokenMeta } from '@/chains/midnight/midnightTokenRegistry';
import { getTokenByUnit } from '@/modules/market/composables/useMarketData';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useMidnightLoading } from '@/shared/composables/useMidnightLoading';
import { useNightFiat } from '@/shared/composables/useNightFiat';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { formatPrice, formatMoney, formatSignedChange } from '@/shared/utils/format';
import midnightLogo from '@/assets/svg/midnight.svg';


const { t } = useTranslation();
const midnightLoading = useMidnightLoading();

const { balances } = toRefs(midnightStore);
const { loggedWallet } = toRefs(walletStore);

const isMainnet = computed(() => loggedWallet.value?.network === Network.MAINNET);
const nightCurrency = computed(() => (isMainnet.value ? 'NIGHT' : 'tNIGHT'));

// NIGHT fiat price - mainnet only (testnet tNIGHT has no market). Mirrors the
// sidepanel BalanceSection's usage of the same composable (mirror-dashboard rule).
const nightFiat = useNightFiat();
const { convertFiat, getCurrencySymbol } = useCurrencyConverter();
watch(isMainnet, (on) => { if (on) void nightFiat.refresh(); }, { immediate: true });

const NIGHT_DIVISOR = 10n ** BigInt(MIDNIGHT_DECIMALS.NIGHT);

function formatBigDecimal(value: bigint, divisor: bigint, fractionDigits: number): string {
  if (value < 0n) value = 0n;
  const whole = value / divisor;
  const remainder = value % divisor;
  if (fractionDigits === 0) return whole.toLocaleString('en-US');
  const remainderStr = remainder.toString().padStart(divisor.toString().length - 1, '0');
  const fraction = remainderStr.slice(0, fractionDigits).padEnd(fractionDigits, '0');
  return `${whole.toLocaleString('en-US')}.${fraction}`;
}

// Column definitions match Cardano MarketTokenTable's holdings view.
// Inactive columns use an em-dash placeholder; once price feeds + indexer
// historical data are wired they'll fill in without layout changes.
const headers = computed(() => [
  { title: t('market.rank'), key: 'rank', align: 'center' as const, sortable: false, width: 40 },
  { title: t('market.token'), key: 'name', align: 'start' as const, sortable: false },
  { title: t('market.balance'), key: 'balance', align: 'end' as const, sortable: false },
  { title: t('market.price'), key: 'price', align: 'end' as const, sortable: false },
  { title: t('market.value'), key: 'value', align: 'end' as const, sortable: false },
  { title: t('market.change24h'), key: 'change24h', align: 'end' as const, sortable: false },
  { title: t('market.marketCap'), key: 'mcap', align: 'end' as const, sortable: false },
  { title: t('market.avgCost'), key: 'avgCost', align: 'end' as const, sortable: false },
  { title: t('market.totalPnl'), key: 'pnl', align: 'end' as const, sortable: false },
]);

interface MidnightHoldingRow {
  ticker: string;
  name: string;
  balanceFormatted: string;
  /** "Public X / Private Y" caption; empty string hides the row. */
  breakdownText: string;
  price: string;
  value: string;
  change24h: string;
  /** Raw 24h change for delta-up/delta-down coloring; null when no price data. */
  change24hRaw: number | null;
  mcap: string;
  avgCost: string;
  pnl: string;
  icon: string;
  iconBg: string;
  iconColor: string;
  /** Brand logo (takes precedence over the mdi icon when set). */
  image?: string;
}

// Registered NIGHT is a subset of the public balance, never a separate asset.
const totalNight = computed<bigint>(() => balances.value.nightUnshielded ?? 0n);
const breakdownText = computed(() => t('midnight.shieldConvert.nativeNightPublic'));

// NIGHT has a market on mainnet only; testnet tNIGHT keeps the placeholders.
const hasNightPrice = computed(() => isMainnet.value && nightFiat.hasPrice.value);

const nightValueUsd = computed<number>(() => {
  if (!hasNightPrice.value || !nightFiat.usd.value) return 0;
  return Number(totalNight.value) / Number(NIGHT_DIVISOR) * nightFiat.usd.value;
});

/**
 * One row per non-NIGHT color the wallet holds.
 *
 * Decimals are unknown until token metadata lands, so the RAW base-unit amount
 * is shown and explicitly labelled as raw. Scaling by a guessed exponent would
 * repeat the Cardano mis-scaling bug fixed in commit e0af42bc — a wrong
 * balance is worse than an obviously-unscaled one.
 */
const tokenRows = computed<MidnightHoldingRow[]>(() =>
  Object.entries(midnightTokenBalances(midnightStore.utxos)).map(([color, amount]) => {
    const meta = midnightTokenMeta(color);

    // Unlisted color: the amount is known, the exponent is not. Show raw base
    // units and say so. Guessing a divisor would repeat the Cardano
    // mis-scaling bug fixed in e0af42bc — a wrong balance is worse than an
    // obviously unscaled one. This path is permanent, not a stopgap: with
    // manual curation every new token starts here.
    if (!meta) {
      return {
        // Head+tail, not a prefix: a prefix-only label lets a malicious issuer
        // grind a colliding prefix and impersonate a legitimate token.
        ticker: `${color.slice(0, 8)}…${color.slice(-6)}`,
        name: t('midnight.unknownToken') as string,
        balanceFormatted: amount.toString(),
        breakdownText: t('midnight.rawBalanceNotice') as string,
        price: '—',
        value: '—',
        change24h: '—',
        change24hRaw: null,
        mcap: '—',
        avgCost: '—',
        pnl: '—',
        icon: 'mdi-help-circle-outline',
        iconBg: 'grey-darken-4',
        iconColor: 'grey',
      };
    }

    // Listed color. Price, 24h change and logo are BORROWED from the Cardano
    // token named by `cardanoPriceUnit` — an assumption that the two are
    // economically interchangeable, not a feed for this token. See that
    // field's doc in midnightTokenRegistry.ts. With no market data every
    // money-ish cell falls back to an em-dash rather than a fabricated number.
    const divisor = 10n ** BigInt(meta.decimals);
    const market = meta.cardanoPriceUnit ? getTokenByUnit(meta.cardanoPriceUnit) : undefined;
    const priceUsd = market?.price ?? 0;
    const hasPrice = priceUsd > 0;
    const units = Number(amount) / Number(divisor);

    return {
      ticker: meta.symbol,
      name: meta.name,
      balanceFormatted: `${formatBigDecimal(amount, divisor, 2)} ${meta.symbol}`,
      breakdownText: '',
      price: hasPrice ? formatPrice(convertFiat(priceUsd), getCurrencySymbol()) : '—',
      value: hasPrice ? formatMoney(convertFiat(units * priceUsd), getCurrencySymbol()) : '—',
      change24h: hasPrice && market?.change24h != null ? formatSignedChange(market.change24h) : '—',
      change24hRaw: hasPrice ? market?.change24h ?? null : null,
      mcap: '—',
      avgCost: '—',
      pnl: '—',
      icon: 'mdi-circle-multiple-outline',
      iconBg: 'grey-darken-4',
      iconColor: 'grey',
      image: market?.img || undefined,
    };
  }),
);

// tDUST is deliberately NOT a table row — the dedicated DUST battery panel
// above owns the live DUST display (it's a fee resource, not a holding).
const rows = computed<MidnightHoldingRow[]>(() => [
  {
    ticker: nightCurrency.value,
    name: 'Midnight Native Token',
    balanceFormatted: `${formatBigDecimal(totalNight.value, NIGHT_DIVISOR, 2)} ${nightCurrency.value}`,
    breakdownText: breakdownText.value,
    price: hasNightPrice.value && nightFiat.usd.value ? formatPrice(convertFiat(nightFiat.usd.value), getCurrencySymbol()) : '—',
    value: hasNightPrice.value ? formatMoney(convertFiat(nightValueUsd.value), getCurrencySymbol()) : '—',
    change24h: hasNightPrice.value && nightFiat.change24h.value !== null
      ? formatSignedChange(nightFiat.change24h.value)
      : '—',
    change24hRaw: hasNightPrice.value ? nightFiat.change24h.value : null,
    mcap: '—',
    avgCost: '—',
    pnl: '—',
    icon: 'mdi-shield-outline',
    // Neutral near-black disc (was 'blue darken-4') so the white Midnight mark
    // reads as black-and-white, matching the chain's monochrome identity.
    // Vuetify 3+ names: 'grey darken-4' became class `bg-grey` (mid grey) and
    // washed the mark out.
    iconBg: 'grey-darken-4',
    iconColor: 'grey-lighten-2',
    image: midnightLogo,
  },
  ...tokenRows.value,
]);
</script>

<style scoped>
.midnight-holdings-table-root {
  width: 100%;
}

.breakdown-row {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--g-s-2);
  margin-top: 2px;
}


.tokens-table :deep(.v-table__wrapper) {
  background: transparent;
}

.tokens-table :deep(th) {
  background: var(--g-table-head) !important;
  color: var(--g-text-a50) !important;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 11px !important;
  font-weight: 600 !important;
  border-bottom: 1px solid var(--g-tint-06) !important;
}

.tokens-table :deep(tbody tr) {
  transition: background 0.15s ease;
}

.tokens-table :deep(tbody tr:hover) {
  background: rgba(0, 199, 243, 0.04) !important;
}

.tokens-table :deep(tbody tr td) {
  border-bottom: 1px solid var(--g-tint-04) !important;
  padding-top: 8px !important;
  padding-bottom: 8px !important;
}
</style>
