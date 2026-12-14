<template>
  <!-- The Overview's Holdings widget (GV-97): the vault's value, its largest tokens, and how many NFTs
       it holds. Opens the Assets tab. -->
  <section class="glass-panel vault-holdings" :aria-labelledby="titleId" data-test="vault-home-holdings">
    <div class="vault-holdings__head">
      <h2 :id="titleId" class="t-label">{{ $t('gerovault.assets.holdings') }}</h2>
      <router-link class="t-body-sm" :to="{ name: GEROVAULT_TAB_ROUTES.assets, params: { vaultId } }">{{ $t('gerovault.assets.all') }}</router-link>
    </div>
    <div v-if="!holdings" class="g-skeleton vault-holdings__skeleton" role="status" :aria-label="$t('common.loading')"></div>
    <div v-else class="vault-holdings__body">
      <div class="vault-holdings__total">
        <span class="vault-holdings__big g-num" data-test="vault-holdings-total">{{ hide ? HIDDEN : totals.priced ? moneyText(totals.usd, fiat) : '—' }}</span>
        <span v-if="!hide && totals.change24hPercent !== null" class="t-body-sm" :class="totals.change24hPercent > 0 ? 'delta-up' : totals.change24hPercent < 0 ? 'delta-down' : 'vault-holdings__muted'">
          {{ $t('gerovault.assets.change24hValue', { change: formatSignedChange(totals.change24hPercent) }) }}
        </span>
      </div>
      <ul class="vault-holdings__rows">
        <li v-for="row in top" :key="row.unit" class="vault-holdings__row" data-test="vault-holdings-row">
          <span class="vault-holdings__asset">
            <VaultAssetIcon :src="row.img" :label="row.ticker || row.name" :native="row.isNative" size="sm" />
            <span class="t-body-sm vault-holdings__strong vault-holdings__ellipsis">{{ displayLabel(row.ticker || row.name) }}</span>
          </span>
          <span class="t-body-sm g-num vault-holdings__strong">{{ hide ? HIDDEN : row.price ? moneyText(row.value, fiat) : quantityText(row) }}</span>
        </li>
        <li v-if="moreTokens > 0" class="vault-holdings__row">
          <span class="t-body-sm vault-holdings__muted">{{ $t('gerovault.assets.moreTokens', { count: moreTokens }) }}</span>
          <span></span>
        </li>
      </ul>
      <div class="vault-holdings__nfts">
        <template v-if="holdings.nftCount > 0">
          <span class="vault-holdings__strip" aria-hidden="true">
            <VaultNftImage v-for="nft in strip" :key="nft.unit" :src="nft.image" :alt="''" size="sm" />
          </span>
          <span class="t-body-sm vault-holdings__muted" data-test="vault-holdings-nfts">{{ $t('gerovault.assets.nftSummary', { count: holdings.nftCount, collections: holdings.nfts.length }) }}</span>
        </template>
        <span v-else class="t-body-sm vault-holdings__muted">{{ $t('gerovault.assets.noNfts') }}</span>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, toRef, useId } from 'vue';
import { displayLabel } from '@/shared/gerovault';
import { formatSignedChange } from '@/shared/utils/format';
import { GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import type { VaultBalance } from '@/modules/gerovault/detail/balance';
import { HIDDEN, moneyText, quantityText, type FiatFormat } from './assetDisplay';
import { useVaultHoldings } from './useVaultHoldings';
import VaultAssetIcon from './VaultAssetIcon.vue';
import VaultNftImage from './VaultNftImage.vue';

defineOptions({ name: 'VaultHoldingsWidget' });

const props = defineProps<{ vaultId: string; balance: VaultBalance | undefined }>();

const titleId = useId();
const { holdings, totals, hideBalances: hide, convertFiat, currencySymbol } = useVaultHoldings(toRef(props, 'balance'));
const fiat: FiatFormat = { convert: usd => convertFiat(usd), get symbol() { return currencySymbol(); } };

/** ADA and the two largest tokens. */
const top = computed(() => holdings.value?.tokens.slice(0, 3) ?? []);
const moreTokens = computed(() => Math.max((holdings.value?.tokens.length ?? 0) - 3, 0));
const strip = computed(() => (holdings.value?.nfts ?? []).flatMap(c => c.items).slice(0, 4));
</script>

<style scoped>
.vault-holdings { display: flex; flex-direction: column; gap: var(--g-s-3); padding: var(--g-s-5); min-width: 0; }
.vault-holdings__head { display: flex; align-items: center; justify-content: space-between; gap: var(--g-s-2); }
.vault-holdings__head a { color: var(--g-accent); text-decoration: none; }
.vault-holdings__skeleton { height: 96px; border-radius: var(--g-r-control); }
.vault-holdings__body { display: grid; grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.4fr) minmax(0, 1fr); gap: var(--g-s-5); align-items: center; }
.vault-holdings__total { display: flex; flex-direction: column; gap: var(--g-s-1); }
.vault-holdings__big { font-size: 28px; line-height: 1.1; font-weight: 600; color: var(--g-text-1); }
.vault-holdings__rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.vault-holdings__row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--g-s-2); align-items: center; padding: var(--g-s-1) 0; }
.vault-holdings__asset { display: flex; align-items: center; gap: var(--g-s-2); min-width: 0; }
.vault-holdings__nfts { display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-holdings__strip { display: flex; gap: var(--g-s-2); }
.vault-holdings__strong { color: var(--g-text-1); }
.vault-holdings__muted { color: var(--g-text-3); }
.vault-holdings__ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (max-width: 960px) {
  .vault-holdings__body { grid-template-columns: minmax(0, 1fr); gap: var(--g-s-3); }
}
</style>
