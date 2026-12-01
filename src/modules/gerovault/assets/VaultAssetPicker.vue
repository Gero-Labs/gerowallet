<template>
  <!-- Add tokens or NFTs to one payment (GV-100, the design canvas "Add assets"): the vault's tokens
       with balance and market data, its NFTs as a gallery. Amounts are set on the form afterwards. -->
  <BaseDialog :is-open="isOpen" size="md" :min-height="0" :title="title" @close="$emit('close')">
    <div class="asset-picker" data-test="asset-picker">
      <div class="asset-picker__tools">
        <div class="asset-picker__seg" role="tablist" :aria-label="$t('gerovault.assets.holdings')">
          <button
            v-for="option in VIEWS"
            :key="option"
            type="button"
            role="tab"
            class="t-body-sm asset-picker__seg-btn"
            :class="{ 'asset-picker__seg-btn--on': view === option }"
            :aria-selected="view === option"
            :data-test="`asset-picker-view-${option}`"
            @click="view = option"
          >
            {{ $t(option === 'tokens' ? 'gerovault.assets.tokens' : 'gerovault.assets.nfts') }}
            <span class="asset-picker__muted">{{ option === 'tokens' ? tokens.length : nftCount }}</span>
          </button>
        </div>
        <v-text-field
          v-model="query"
          class="asset-picker__search"
          :label="$t('gerovault.assets.searchPicker')"
          prepend-inner-icon="mdi-magnify"
          variant="outlined"
          density="compact"
          hide-details
          clearable
          autocomplete="off"
          spellcheck="false"
        />
      </div>

      <template v-if="view === 'tokens'">
        <p v-if="tokens.length === 0" class="t-body-sm asset-picker__muted" data-test="asset-picker-no-tokens">{{ $t('gerovault.picker.noTokens') }}</p>
        <ul v-else class="glass-tier asset-picker__list">
          <li v-for="row in shownTokens" :key="row.unit">
            <label class="asset-picker__token" :class="{ 'asset-picker__token--off': row.added }" data-test="asset-picker-token">
              <input type="checkbox" :checked="row.added || selected.has(row.unit)" :disabled="row.added" @change="toggle(row.unit)">
              <span class="vault-asset-row">
                <VaultAssetIcon :src="row.img" :label="row.ticker || row.name" />
                <span class="asset-picker__text">
                  <span class="t-body-sm asset-picker__strong asset-picker__ellipsis">{{ displayLabel(row.ticker || row.name) }} · {{ displayLabel(row.name) }}</span>
                  <span class="t-caption asset-picker__muted">{{ row.added ? $t('gerovault.picker.added') : $t('gerovault.picker.inVault', { amount: quantityText(row) }) }}</span>
                  <span v-if="busy.get(row.unit)" class="t-caption asset-picker__busy" data-test="asset-picker-busy">{{ $t('gerovault.picker.busy', { name: busy.get(row.unit) }) }}</span>
                </span>
                <StateChip v-if="!row.verified" tone="warning">{{ $t('gerovault.assets.unverified') }}</StateChip>
              </span>
              <span class="asset-picker__value">
                <span class="t-body-sm g-num asset-picker__strong">{{ row.price ? moneyText(row.value, fiat) : $t('gerovault.picker.noPrice') }}</span>
                <span v-if="row.price" class="t-caption g-num" :class="toneClass(changeText(row).tone)">{{ priceText(row, fiat) }} · {{ changeText(row).text }}</span>
              </span>
            </label>
          </li>
        </ul>
      </template>

      <template v-else>
        <p v-if="nftCount === 0" class="t-body-sm asset-picker__muted" data-test="asset-picker-no-nfts">{{ $t('gerovault.picker.noNfts') }}</p>
        <div v-for="collection in shownCollections" :key="collection.policyId" class="asset-picker__collection">
          <div class="asset-picker__collection-head">
            <span class="t-body asset-picker__strong">{{ collection.isHandle ? $t('gerovault.assets.handles') : collection.name ? displayLabel(collection.name) : $t('gerovault.assets.unnamedCollection') }}</span>
            <span class="t-caption g-mono asset-picker__muted asset-picker__policy">{{ collection.policyId }}</span>
          </div>
          <ul class="asset-picker__grid">
            <li v-for="nft in collection.items" :key="nft.unit">
              <button
                type="button"
                class="glass-tier asset-picker__nft"
                :class="{ 'asset-picker__nft--on': selected.has(nft.unit) || addedHere.has(nft.unit) }"
                :aria-pressed="selected.has(nft.unit) || addedHere.has(nft.unit)"
                :disabled="addedHere.has(nft.unit) || takenElsewhere.has(nft.unit)"
                data-test="asset-picker-nft"
                @click="toggle(nft.unit)"
              >
                <VaultNftImage :src="nft.image" :alt="displayLabel(nft.name)" />
                <span class="t-body-sm asset-picker__strong asset-picker__ellipsis">{{ collection.isHandle ? `$${displayLabel(nft.name)}` : displayLabel(nft.name) }}</span>
                <span class="t-caption asset-picker__muted">
                  {{ addedHere.has(nft.unit) ? $t('gerovault.picker.added') : takenElsewhere.has(nft.unit) ? $t('gerovault.picker.elsewhere', { n: takenElsewhere.get(nft.unit) }) : selected.has(nft.unit) ? $t('gerovault.picker.selected') : '' }}
                </span>
                <span v-if="busy.get(nft.unit)" class="t-caption asset-picker__busy" data-test="asset-picker-busy">{{ $t('gerovault.picker.busy', { name: busy.get(nft.unit) }) }}</span>
              </button>
            </li>
          </ul>
          <p v-if="collection.isHandle" class="t-caption asset-picker__muted">{{ $t('gerovault.picker.handleNote') }}</p>
        </div>
      </template>

      <GNote v-if="selectedBusy" role="status" data-test="asset-picker-busy-note">{{ $t('gerovault.picker.busyNote') }}</GNote>
      <div class="asset-picker__footer">
        <span class="t-body-sm asset-picker__muted" data-test="asset-picker-count">{{ $t('gerovault.picker.count', { count: selected.size }) }}</span>
        <span class="asset-picker__actions">
          <GButton tier="secondary" @click="$emit('close')">{{ $t('common.cancel') }}</GButton>
          <GButton tier="primary" :disabled="selected.size === 0" data-test="asset-picker-add" @click="add()">{{ $t('gerovault.picker.add') }}</GButton>
        </span>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { displayLabel } from '@/shared/gerovault';
import type { MarketToken } from '@/modules/market/composables/useMarketData';
import StateChip from '@/modules/gerovault/proposals/StateChip.vue';
import { changeText, matchesAssetSearch, moneyText, priceText, quantityText, type FiatFormat } from './assetDisplay';
import type { VaultNftCollection } from './vaultHoldings';
import VaultAssetIcon from './VaultAssetIcon.vue';
import VaultNftImage from './VaultNftImage.vue';

defineOptions({ name: 'VaultAssetPicker' });

const props = withDefaults(defineProps<{
  isOpen: boolean;
  title: string;
  /** The vault's tokens, ADA left out (ADA has its own field). */
  tokenRows: readonly MarketToken[];
  collections: readonly VaultNftCollection[];
  /** Units already on this payment. */
  added: ReadonlySet<string>;
  /** NFTs already on another payment of this proposal, with that payment's number. */
  elsewhere?: ReadonlyMap<string, number>;
  /** Assets another open proposal already spends a coin of, with that proposal's label. */
  busy?: ReadonlyMap<string, string>;
  fiat: FiatFormat;
}>(), { elsewhere: () => new Map(), busy: () => new Map() });

const emit = defineEmits<{ (e: 'close'): void; (e: 'add', units: string[]): void }>();

const VIEWS = ['tokens', 'nfts'] as const;
const view = ref<(typeof VIEWS)[number]>(props.tokenRows.length === 0 && props.collections.length > 0 ? 'nfts' : 'tokens');
const query = ref<string | null>('');
const selected = ref(new Set<string>());

const addedHere = computed(() => props.added);
const takenElsewhere = computed(() => props.elsewhere);
const tokens = computed(() => props.tokenRows.map(row => ({ ...row, added: props.added.has(row.unit) })));
const shownTokens = computed(() => tokens.value.filter(row => matchesAssetSearch(row, query.value ?? '')));
const nftCount = computed(() => props.collections.reduce((sum, c) => sum + c.count, 0));
const shownCollections = computed(() => {
  const q = (query.value ?? '').trim().toLowerCase();
  if (!q) return props.collections;
  return props.collections
    .map(c => (c.policyId.includes(q) || (c.name ?? '').toLowerCase().includes(q) ? c : { ...c, items: c.items.filter(i => i.name.toLowerCase().includes(q)) }))
    .filter(c => c.items.length > 0);
});

const selectedBusy = computed(() => [...selected.value].some(unit => props.busy.has(unit)));

function toggle(unit: string): void {
  const next = new Set(selected.value);
  if (next.has(unit)) next.delete(unit);
  else next.add(unit);
  selected.value = next;
}

function add(): void {
  emit('add', [...selected.value]);
  selected.value = new Set();
}

const toneClass = (tone: 'up' | 'down' | 'flat') => (tone === 'up' ? 'delta-up' : tone === 'down' ? 'delta-down' : 'asset-picker__muted');
</script>

<style scoped>
.asset-picker { display: flex; flex-direction: column; gap: var(--g-s-4); }
.asset-picker__tools { display: flex; align-items: center; justify-content: space-between; gap: var(--g-s-3); flex-wrap: wrap; }
.asset-picker__search { flex: 1 1 220px; }
/* A segmented control: a control, so a solid track. */
.asset-picker__seg { display: inline-flex; padding: 3px; gap: 2px; border-radius: var(--g-r-pill); background: var(--g-raised); border: 1px solid var(--g-hairline-2); }
.asset-picker__seg-btn { display: inline-flex; align-items: center; gap: var(--g-s-2); height: 32px; padding: 0 var(--g-s-4); border: 0; border-radius: var(--g-r-pill); background: transparent; color: var(--g-text-2); cursor: pointer; }
.asset-picker__seg-btn--on { background: var(--g-overlay); color: var(--g-text-1); box-shadow: inset 0 0 0 1px var(--g-hairline-3); }
.asset-picker__list { list-style: none; margin: 0; padding: var(--g-s-1) var(--g-s-3); display: flex; flex-direction: column; }
.asset-picker__list li + li { border-top: 1px solid var(--g-hairline-1); }
.asset-picker__token { display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; gap: var(--g-s-3); align-items: center; padding: var(--g-s-2) 0; cursor: pointer; }
.asset-picker__token input { width: 18px; height: 18px; margin: 0; accent-color: var(--g-accent); }
.asset-picker__token--off { cursor: default; }
.vault-asset-row { display: flex; align-items: center; gap: var(--g-s-3); min-width: 0; }
.asset-picker__text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.asset-picker__value { display: flex; flex-direction: column; align-items: flex-end; text-align: right; }
.asset-picker__collection { display: flex; flex-direction: column; gap: var(--g-s-2); }
.asset-picker__collection-head { display: flex; flex-direction: column; gap: 2px; }
.asset-picker__policy { overflow-wrap: anywhere; }
.asset-picker__grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--g-s-2); }
.asset-picker__nft { width: 100%; display: flex; flex-direction: column; gap: var(--g-s-1); padding: var(--g-s-2); color: inherit; text-align: left; cursor: pointer; border: 1px solid transparent; }
.asset-picker__nft:disabled { cursor: default; opacity: 0.6; }
.asset-picker__nft--on { border-color: var(--g-accent); }
.asset-picker__footer { display: flex; align-items: center; justify-content: space-between; gap: var(--g-s-3); padding-top: var(--g-s-3); border-top: 1px solid var(--g-hairline-1); }
.asset-picker__actions { display: inline-flex; gap: var(--g-s-2); }
.asset-picker__strong { color: var(--g-text-1); }
.asset-picker__muted { color: var(--g-text-3); }
.asset-picker__busy { color: var(--g-warning); }
.asset-picker__ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
