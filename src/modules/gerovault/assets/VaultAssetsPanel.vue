<template>
  <!-- The vault's Assets tab (GV-97, the design canvas "Send from vault"): its value, every token
       with market data, and its NFTs by collection. Display only: nothing here builds or signs. -->
  <div class="vault-assets" data-test="vault-assets">
    <section v-if="state === 'loading' || state === 'idle'" class="glass-panel vault-assets__card" aria-busy="true" data-test="vault-assets-loading">
      <div class="g-skeleton vault-assets__skeleton vault-assets__skeleton--big" role="status" :aria-label="$t('common.loading')"></div>
      <div class="g-skeleton vault-assets__skeleton"></div>
      <div class="g-skeleton vault-assets__skeleton"></div>
      <p class="t-caption vault-assets__muted">{{ $t('gerovault.assets.loading') }}</p>
    </section>

    <section v-else-if="state === 'unavailable'" class="glass-panel vault-assets__card" data-test="vault-assets-unavailable">
      <EmptyState icon="mdi-cloud-off-outline" :message="$t('gerovault.detail.chainUnavailable')" />
    </section>

    <section v-else-if="state === 'error' || !holdings" class="glass-panel vault-assets__card" data-test="vault-assets-error">
      <ErrorState :message="$t('gerovault.assets.failed')" retryable @retry="$emit('retry')" />
    </section>

    <template v-else>
      <!-- The value, as the dashboard's balance card. -->
      <section class="glass-panel vault-assets__card" :aria-labelledby="ids.value" data-test="vault-assets-value">
        <h2 :id="ids.value" class="t-label">{{ $t('gerovault.assets.value') }}</h2>
        <p class="vault-assets__big g-num" data-test="vault-assets-total">{{ hide ? HIDDEN : totals.priced ? moneyText(totals.usd, fiat) : '—' }}</p>
        <p v-if="totals.priced && !hide" class="t-body-sm vault-assets__muted">
          <!-- One message, with the coloured change as its {change} slot; without a change only the period is named. -->
          <i18n-t v-if="totals.change24hPercent !== null" keypath="gerovault.assets.change24hValue">
            <template #change><span :class="changeClass(totals.change24hPercent)" data-test="vault-assets-change">{{ formatSignedChange(totals.change24hPercent) }}</span></template>
          </i18n-t>
          <template v-else>{{ $t('gerovault.assets.change24h') }}</template>
          <template v-if="totals.ada !== null"> · {{ $t('gerovault.assets.aboutAda', { amount: formatTokenQuantity(totals.ada, 0) }) }}</template>
        </p>
        <GNote v-if="!totals.priced" role="status" data-test="vault-assets-prices-down">{{ $t('gerovault.assets.pricesDown') }}</GNote>
        <p v-else-if="totals.unpriced > 0 || holdings.nftCount > 0" class="t-caption vault-assets__muted" data-test="vault-assets-not-counted">
          {{ notCountedText }}
        </p>
      </section>

      <section class="glass-panel table-frost vault-assets__card" :aria-label="$t('gerovault.assets.holdings')">
        <div class="vault-assets__tools">
          <div class="vault-assets__seg" role="tablist" :aria-label="$t('gerovault.assets.holdings')">
            <button
              v-for="option in VIEWS"
              :key="option"
              type="button"
              role="tab"
              class="t-body-sm vault-assets__seg-btn"
              :class="{ 'vault-assets__seg-btn--on': view === option }"
              :aria-selected="view === option"
              :data-test="`vault-assets-view-${option}`"
              @click="view = option"
            >
              {{ $t(option === 'tokens' ? 'gerovault.assets.tokens' : 'gerovault.assets.nfts') }}
              <span class="vault-assets__muted">{{ option === 'tokens' ? tokenCount : holdings.nftCount }}</span>
            </button>
          </div>
          <v-text-field
            v-model="query"
            class="vault-assets__search"
            :label="$t('gerovault.assets.search')"
            prepend-inner-icon="mdi-magnify"
            variant="outlined"
            density="compact"
            hide-details
            clearable
            autocomplete="off"
            spellcheck="false"
            data-test="vault-assets-search"
          />
        </div>

        <!-- Tokens: ADA first, then by value. -->
        <template v-if="view === 'tokens'">
          <div class="vault-assets__table" role="table" :aria-label="$t('gerovault.assets.tokens')">
            <div class="vault-assets__thead t-caption" role="row">
              <span role="columnheader">{{ $t('gerovault.assets.col.asset') }}</span>
              <span role="columnheader">{{ $t('gerovault.assets.col.price') }}</span>
              <span role="columnheader">{{ $t('gerovault.assets.col.change') }}</span>
              <span role="columnheader">{{ $t('gerovault.assets.col.holdings') }}</span>
              <span role="columnheader">{{ $t('gerovault.assets.col.value') }}</span>
            </div>
            <div v-for="row in tokenRows" :key="row.unit" class="vault-assets__row" role="row" data-test="vault-assets-token">
              <span class="vault-assets__asset" role="cell">
                <VaultAssetIcon :src="row.img" :label="row.ticker || row.name" :native="row.isNative" />
                <span class="vault-assets__asset-text">
                  <span class="t-body vault-assets__strong vault-assets__ellipsis">{{ displayLabel(row.name) }}</span>
                  <span class="t-caption vault-assets__muted vault-assets__ellipsis">{{ displayLabel(row.ticker || row.name) }}</span>
                  <!-- Under the name, never beside it: the name keeps its width on a narrow panel. -->
                  <StateChip v-if="!row.verified && !row.isNative" tone="warning" class="vault-assets__chip" data-test="vault-assets-unverified">{{ $t('gerovault.assets.unverified') }}</StateChip>
                  <span v-if="detailsVisible && !row.isNative" class="t-caption g-mono vault-assets__policy">{{ row.unit }}</span>
                </span>
              </span>
              <span role="cell" class="t-body-sm g-num vault-assets__end">{{ hide ? HIDDEN : priceText(row, fiat) }}</span>
              <span role="cell" class="t-body-sm g-num vault-assets__end" :class="toneClass(changeText(row).tone)">{{ changeText(row).text }}</span>
              <span role="cell" class="vault-assets__cell">
                <span class="t-body-sm g-num vault-assets__strong">{{ hide ? HIDDEN : quantityText(row) }}</span>
                <span v-if="row.decimalsUnknown" class="t-caption vault-assets__muted">{{ $t('gerovault.assets.rawUnits') }}</span>
                <!-- On a narrow panel the value column folds in here. -->
                <span class="t-caption g-num vault-assets__muted vault-assets__narrow-only">{{ hide ? HIDDEN : row.price ? moneyText(row.value, fiat) : totals.priced ? $t('gerovault.assets.notCounted') : '' }}</span>
              </span>
              <span role="cell" class="vault-assets__cell">
                <span class="t-body-sm g-num vault-assets__strong">{{ hide ? HIDDEN : row.price ? moneyText(row.value, fiat) : totals.priced ? $t('gerovault.assets.notCounted') : '—' }}</span>
                <span v-if="!hide && row.price && !row.isNative && row.priceAda" class="t-caption g-num vault-assets__muted">{{ $t('gerovault.assets.aboutAda', { amount: formatTokenQuantity((row.balance ?? 0) * row.priceAda, 0) }) }}</span>
              </span>
            </div>
          </div>
          <p v-if="tokenRows.length === 0 && query" class="t-body-sm vault-assets__muted">{{ $t('gerovault.assets.noMatch') }}</p>
          <div v-if="tokenCount === 1 && holdings.nftCount === 0" class="vault-assets__empty" data-test="vault-assets-ada-only">
            <span class="t-body vault-assets__strong">{{ $t('gerovault.assets.adaOnly.title') }}</span>
            <span class="t-body-sm vault-assets__muted">{{ $t('gerovault.assets.adaOnly.text') }}</span>
          </div>
        </template>

        <!-- NFTs by collection, with the whole policy ID: a name is what the issuer wrote. -->
        <template v-else>
          <div v-for="collection in collections" :key="collection.policyId" class="vault-assets__collection" data-test="vault-assets-collection">
            <div class="vault-assets__collection-head">
              <span class="vault-assets__collection-name">
                <span class="t-body-lg vault-assets__strong">{{ collectionName(collection) }}</span>
                <StateChip v-if="collection.isHandle" tone="success">{{ $t('gerovault.assets.handle') }}</StateChip>
                <span class="t-caption vault-assets__muted">{{ $t('gerovault.assets.held', { count: collection.count }) }}</span>
              </span>
              <span class="t-body-sm vault-assets__muted" data-test="vault-assets-floor">{{ floorText(collection.policyId) }}</span>
            </div>
            <span class="t-caption g-mono vault-assets__policy">{{ $t('gerovault.assets.policy', { policy: collection.policyId }) }}</span>
            <p v-if="collection.isHandle" class="t-caption vault-assets__muted">{{ $t('gerovault.assets.handleNote') }}</p>
            <ul class="vault-assets__grid">
              <li v-for="nft in collection.items" :key="nft.unit" class="glass-tier vault-assets__nft" data-test="vault-assets-nft">
                <VaultNftImage :src="nft.image" :alt="displayLabel(nft.name)" />
                <span class="t-body-sm vault-assets__strong vault-assets__ellipsis">{{ collection.isHandle ? `$${displayLabel(nft.name)}` : displayLabel(nft.name) }}</span>
                <span v-if="detailsVisible" class="t-caption g-mono vault-assets__policy">{{ nft.assetNameHex }}</span>
              </li>
            </ul>
          </div>
          <p v-if="collections.length === 0" class="t-body-sm vault-assets__muted" data-test="vault-assets-no-nfts">{{ query ? $t('gerovault.assets.noMatch') : $t('gerovault.assets.noNfts') }}</p>
        </template>

        <GNote v-if="lockedCount > 0" icon="mdi-lock-outline" role="status" data-test="vault-assets-locked">
          {{ $t('gerovault.detail.balance.locked', { count: lockedCount, amount: formatLovelaceAsAda(lockedTotal) }) }}
        </GNote>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, toRef, useId } from 'vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import { formatLovelaceAsAda, formatSignedChange, formatTokenQuantity } from '@/shared/utils/format';
import StateChip from '@/modules/gerovault/proposals/StateChip.vue';
import { lockedLovelace, type VaultBalance } from '@/modules/gerovault/detail/balance';
import type { ChainReadState } from '@/modules/gerovault/detail/useVaultChain';
import { HIDDEN, changeText, matchesAssetSearch, moneyText, priceText, quantityText, type FiatFormat } from './assetDisplay';
import { useVaultHoldings } from './useVaultHoldings';
import type { VaultNftCollection } from './vaultHoldings';
import VaultAssetIcon from './VaultAssetIcon.vue';
import VaultNftImage from './VaultNftImage.vue';

defineOptions({ name: 'VaultAssetsPanel' });

const props = defineProps<{ state: ChainReadState; balance: VaultBalance | undefined; detailsVisible: boolean }>();
defineEmits<{ (e: 'retry'): void }>();

const { t } = useTranslation();
const VIEWS = ['tokens', 'nfts'] as const;
const view = ref<(typeof VIEWS)[number]>('tokens');
const query = ref<string | null>('');
const ids = { value: useId() };

const { holdings, totals, floorOf, hideBalances: hide, convertFiat, currencySymbol } = useVaultHoldings(toRef(props, 'balance'));
const fiat: FiatFormat = { convert: usd => convertFiat(usd), get symbol() { return currencySymbol(); } };

const tokenCount = computed(() => holdings.value?.tokens.length ?? 0);
const tokenRows = computed(() => (holdings.value?.tokens ?? []).filter(row => matchesAssetSearch(row, query.value ?? '')));
const collections = computed(() => {
  const q = (query.value ?? '').trim().toLowerCase();
  return (holdings.value?.nfts ?? []).filter(c => !q || c.policyId.includes(q) || (c.name ?? '').toLowerCase().includes(q)
    || c.items.some(item => item.name.toLowerCase().includes(q)));
});

const lockedCount = computed(() => props.balance?.locked.length ?? 0);
const lockedTotal = computed(() => (props.balance ? lockedLovelace(props.balance) : 0n));

const notCountedText = computed(() => {
  const parts: string[] = [];
  if (totals.value.unpriced > 0) parts.push(t('gerovault.assets.unpricedNote', { count: totals.value.unpriced }));
  if ((holdings.value?.nftCount ?? 0) > 0) parts.push(t('gerovault.assets.nftsNote'));
  return parts.join(' ');
});

function collectionName(collection: VaultNftCollection): string {
  if (collection.isHandle) return t('gerovault.assets.handles');
  return collection.name ? displayLabel(collection.name) : t('gerovault.assets.unnamedCollection');
}

function floorText(policyId: string): string {
  const floor = floorOf(policyId);
  return floor === null ? t('gerovault.assets.noFloor') : t('gerovault.assets.floor', { amount: formatLovelaceAsAda(BigInt(Math.round(floor))) });
}

const changeClass = (change: number) => (change > 0 ? 'delta-up' : change < 0 ? 'delta-down' : 'vault-assets__muted');
const toneClass = (tone: 'up' | 'down' | 'flat') => (tone === 'up' ? 'delta-up' : tone === 'down' ? 'delta-down' : 'vault-assets__muted');
</script>

<style scoped>
.vault-assets { display: flex; flex-direction: column; gap: var(--g-s-4); }
.vault-assets__card { display: flex; flex-direction: column; gap: var(--g-s-3); padding: var(--g-s-5); min-width: 0; }
.vault-assets__big { margin: 0; font-size: 28px; line-height: 1.1; font-weight: 600; color: var(--g-text-1); }
.vault-assets__card p { margin: 0; }
.vault-assets__muted { color: var(--g-text-3); }
.vault-assets__strong { color: var(--g-text-1); }
.vault-assets__ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.vault-assets__skeleton { height: 48px; border-radius: var(--g-r-control); }
.vault-assets__skeleton--big { height: 64px; width: 40%; }
.vault-assets__tools { display: flex; align-items: center; justify-content: space-between; gap: var(--g-s-3); flex-wrap: wrap; }
.vault-assets__search { flex: 0 1 320px; min-width: 200px; }
/* A segmented control: a control, so a solid track. */
.vault-assets__seg { display: inline-flex; padding: 3px; gap: 2px; border-radius: var(--g-r-pill); background: var(--g-raised); border: 1px solid var(--g-hairline-2); }
.vault-assets__seg-btn { display: inline-flex; align-items: center; gap: var(--g-s-2); height: 32px; padding: 0 var(--g-s-4); border: 0; border-radius: var(--g-r-pill); background: transparent; color: var(--g-text-2); cursor: pointer; }
.vault-assets__seg-btn--on { background: var(--g-overlay); color: var(--g-text-1); box-shadow: inset 0 0 0 1px var(--g-hairline-3); }
.vault-assets__table { display: flex; flex-direction: column; }
.vault-assets__thead, .vault-assets__row { display: grid; grid-template-columns: minmax(0, 2.4fr) minmax(0, 1fr) minmax(0, 0.8fr) minmax(0, 1.3fr) minmax(0, 1.1fr); gap: var(--g-s-3); align-items: center; }
.vault-assets__thead { padding: 0 var(--g-s-2) var(--g-s-2); color: var(--g-text-3); border-bottom: 1px solid var(--g-hairline-1); }
.vault-assets__thead span:not(:first-child) { text-align: right; }
.vault-assets__row { min-height: 60px; padding: var(--g-s-2); border-bottom: 1px solid var(--g-hairline-1); }
.vault-assets__row:last-child { border-bottom: 0; }
.vault-assets__asset { display: flex; align-items: center; gap: var(--g-s-3); min-width: 0; }
.vault-assets__asset-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.vault-assets__end { text-align: right; }
.vault-assets__cell { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; text-align: right; min-width: 0; }
.vault-assets__chip { align-self: flex-start; }
.vault-assets__policy { color: var(--g-text-3); overflow-wrap: anywhere; }
.vault-assets__empty { display: flex; flex-direction: column; align-items: center; gap: var(--g-s-1); text-align: center; padding: var(--g-s-4) 0 var(--g-s-2); }
.vault-assets__collection { display: flex; flex-direction: column; gap: var(--g-s-2); padding-bottom: var(--g-s-4); border-bottom: 1px solid var(--g-hairline-1); }
.vault-assets__collection:last-of-type { border-bottom: 0; }
.vault-assets__collection-head { display: flex; align-items: center; justify-content: space-between; gap: var(--g-s-3); flex-wrap: wrap; }
.vault-assets__collection-name { display: inline-flex; align-items: center; gap: var(--g-s-2); flex-wrap: wrap; }
.vault-assets__grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: var(--g-s-3); }
.vault-assets__nft { display: flex; flex-direction: column; gap: var(--g-s-2); padding: var(--g-s-2); min-width: 0; }
@media (max-width: 720px) {
  .vault-assets__thead { display: none; }
  .vault-assets__row { grid-template-columns: minmax(0, 1fr) auto auto; }
  .vault-assets__row > :nth-child(2), .vault-assets__row > :nth-child(3) { display: none; }
  .vault-assets__grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .vault-assets__card { padding: var(--g-s-4); }
}
/* Side-panel width: the asset and its holdings, the value folded under the quantity. */
.vault-assets__narrow-only { display: none; }
@media (max-width: 480px) {
  .vault-assets__row { grid-template-columns: minmax(0, 1fr) auto; }
  .vault-assets__row > :nth-child(5) { display: none; }
  .vault-assets__narrow-only { display: block; }
}
</style>
