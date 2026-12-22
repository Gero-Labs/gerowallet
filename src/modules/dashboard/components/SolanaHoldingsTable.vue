<template>
  <!-- Visual mirror of Cardano's MarketTokenTable and MidnightHoldingsTable: the same
       table shell and columns (# / TOKEN / BALANCE / PRICE / VALUE). SOL is the first
       row, as ADA is on Cardano; then every held fungible token, most valuable first
       (useSolanaTokenInfo). A token is named by SolanaTokenIdentity, which always shows
       its mint and flags a lookalike. NFTs are under Collectibles. -->
  <v-data-table
    density="compact"
    class="transparent tokens-table"
    data-test="sol-tokens"
    :headers="headers"
    :items="rows"
    item-value="mint"
    :items-per-page="PAGE_SIZE"
    :hide-default-footer="rows.length <= PAGE_SIZE"
  >
    <!-- The row's own position: the slot's index restarts on every page. -->
    <template v-slot:[`item.rank`]="{ item }">
      <span class="text--secondary cell-small">{{ item.rank }}</span>
    </template>

    <template v-slot:[`item.name`]="{ item }">
      <div v-if="item.native" class="sol-native">
        <img :src="solanaLogo" class="sol-native__logo" alt="" />
        <div class="sol-native__names">
          <span class="sol-native__name">{{ $t('assets.solana') }}</span>
          <span class="t-caption g-mono">{{ ticker }}</span>
        </div>
      </div>
      <SolanaTokenIdentity v-else-if="item.holding" :row="item.holding" :network-name="networkName" data-test="sol-token-row" />
    </template>

    <template v-slot:[`item.balance`]="{ item }">
      <span class="g-num cell-mono">{{ hideBalances ? '••••' : item.balance }}</span>
    </template>

    <template v-slot:[`item.price`]="{ item }">
      <span class="text--secondary g-num cell-small">{{ item.price }}</span>
    </template>

    <template v-slot:[`item.value`]="{ item }">
      <span class="text--secondary g-num cell-small" data-test="sol-token-fiat">{{ hideBalances ? '•••' : item.value }}</span>
    </template>

    <template #no-data>
      <span class="t-caption">{{ $t('solana.noTokens') }}</span>
    </template>
  </v-data-table>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import SolanaTokenIdentity from '@/shared/components/SolanaTokenIdentity.vue';
import { useSolanaTokenInfo, type SolanaHoldingRow } from '@/shared/composables/useSolanaTokenInfo';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { useTranslation } from '@/shared/composables/useTranslation';
import { walletStore } from '@/stores/walletStore';
import networks from '@/utils/networks';
import { formatSol, formatUnits, parseRawAmount } from '@/chains/solana/solanaAmount';
import { formatPrice } from '@/shared/utils/format';
import solanaLogo from '@/assets/svg/solana.svg';

/** Rows per page: an account can hold thousands of tokens (most of them airdrops). */
const PAGE_SIZE = 25;

interface Row {
  /** 1-based position over every page. */
  rank: number;
  mint: string;
  native: boolean;
  holding: SolanaHoldingRow | null;
  balance: string;
  price: string;
  value: string;
}

const { t } = useTranslation();
const headers = computed(() => [
  { title: t('market.rank'), key: 'rank', align: 'center' as const, sortable: false, width: 40 },
  { title: t('market.token'), key: 'name', align: 'start' as const, sortable: false },
  { title: t('market.balance'), key: 'balance', align: 'end' as const, sortable: false },
  { title: t('market.price'), key: 'price', align: 'end' as const, sortable: false },
  { title: t('market.value'), key: 'value', align: 'end' as const, sortable: false },
]);

const networkName = computed(() => walletStore.loggedWallet?.network ?? '');
const ticker = computed(() => networks.resolveCurrencyTicker(walletStore.loggedWallet?.chain, networkName.value));
const hideBalances = computed(() => walletStore.config?.hideBalances || false);

const { holdings, solPriceUsd, solValueUsd, formatValue } = useSolanaTokenInfo();
const { convertFiat, getCurrencySymbol } = useCurrencyConverter();

/** A USD price per whole unit in the wallet's currency; '—' when unknown. */
function priceLabel(usd: number | null): string {
  return usd === null || !Number.isFinite(usd) ? '—' : formatPrice(convertFiat(usd), getCurrencySymbol());
}

/** The token's price, from its value: the row carries the value of what is held, not the price. */
function holdingPriceUsd(row: SolanaHoldingRow): number | null {
  if (row.valueUsd === null) return null;
  const whole = Number(parseRawAmount(row.amount)) / 10 ** row.decimals;
  return whole > 0 ? row.valueUsd / whole : null;
}

const rows = computed<Row[]>(() => {
  const lamports = walletStore.solana?.lamports;
  const sol: Row = {
    rank: 1,
    mint: 'native-sol',
    native: true,
    holding: null,
    balance: lamports == null ? '—' : formatSol(parseRawAmount(lamports)),
    price: priceLabel(solPriceUsd.value),
    value: formatValue(solValueUsd.value) || '—',
  };
  return [sol, ...holdings.value.map((holding, i): Row => ({
    rank: i + 2,
    mint: holding.mint,
    native: false,
    holding,
    balance: formatUnits(holding.amount, holding.decimals),
    price: priceLabel(holdingPriceUsd(holding)),
    value: formatValue(holding.valueUsd) || '—',
  }))];
});
</script>

<style scoped>
.cell-small {
  font-size: 12px;
}

.cell-mono {
  font-family: var(--g-font-mono);
  font-size: 12px;
}

.sol-native {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
}

.sol-native__logo {
  width: 28px;
  height: 28px;
  border-radius: var(--g-r-pill);
}

.sol-native__names {
  display: flex;
  flex-direction: column;
}

.sol-native__name {
  font-size: 13px;
  font-weight: 600;
}

/* Header and row styling come from the host card (PortfolioPage .holdings-table-card). */
</style>
