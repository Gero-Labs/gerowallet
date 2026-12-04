<template>
  <!-- Every asset in a value, one line each: its mark (logo or NFT picture), its name, and its amount
       in display units. Decimals come from the signed asset row; without one the amount stays in base
       units and says so. The policy, the name's bytes and the exact base-unit quantity, which make an
       asset what it is, are in the Details layer. A name is what the issuer wrote. -->
  <ul class="vault-asset-lines" :class="{ 'vault-asset-lines--compact': compact }" data-test="vault-asset-lines">
    <li v-if="showAda && (value.lovelace > 0n || value.tokens.length === 0)" class="vault-asset-lines__line" data-test="vault-asset-line-ada">
      <VaultAssetIcon :label="'ADA'" native :size="compact ? 'sm' : 'md'" />
      <span class="vault-asset-lines__name">
        <span class="t-body-sm vault-asset-lines__strong">ADA</span>
        <span v-if="adaNote" class="t-caption vault-asset-lines__muted">{{ adaNote }}</span>
      </span>
      <span class="t-body-sm g-num vault-asset-lines__amount">{{ $t('gerovault.spend.ada', { amount: `${sign}${adaText(value.lovelace)}` }) }}</span>
    </li>
    <li v-for="line in lines" :key="line.key" class="vault-asset-lines__line" data-test="vault-asset-line">
      <VaultNftImage v-if="line.nft" :src="line.image" :alt="line.name" :size="compact ? 'xs' : 'sm'" />
      <VaultAssetIcon v-else :src="line.image" :label="line.name" :size="compact ? 'sm' : 'md'" />
      <span class="vault-asset-lines__name">
        <span class="t-body-sm vault-asset-lines__strong vault-asset-lines__ellipsis">{{ line.name }}</span>
        <span class="vault-asset-lines__tags">
          <span class="t-caption vault-asset-lines__muted">{{ line.nft ? $t('gerovault.assets.nft') : line.ticker }}</span>
          <StateChip v-if="!line.verified" tone="warning" data-test="vault-asset-line-unverified">{{ $t('gerovault.assets.unverified') }}</StateChip>
        </span>
        <!-- Named like a well-known collection under another policy (GV-103): the policy is what counts. -->
        <span v-if="line.lookalike" class="t-caption vault-asset-lines__warn" data-test="vault-asset-line-lookalike">{{ $t('gerovault.assets.lookalike', { name: line.lookalike }) }}</span>
        <span v-if="details" class="t-caption g-mono vault-asset-lines__detail">{{ $t('gerovault.assets.policy', { policy: line.policyId }) }}</span>
        <span v-if="details && line.assetNameHex" class="t-caption g-mono vault-asset-lines__detail">{{ $t('gerovault.spend.tokenNameHex', { hex: line.assetNameHex }) }}</span>
      </span>
      <span class="vault-asset-lines__amount">
        <span class="t-body-sm g-num">{{ sign }}{{ line.amount }}</span>
        <span v-if="line.rawOnly" class="t-caption vault-asset-lines__muted">{{ $t('gerovault.assets.rawUnits') }}</span>
        <span v-else-if="details && line.decimals > 0" class="t-caption g-mono vault-asset-lines__muted">{{ $t('gerovault.assets.baseUnits', { quantity: line.quantity.toString() }) }}</span>
      </span>
    </li>
    <li v-if="showWorth && worthUsd !== null" class="t-caption g-num vault-asset-lines__worth" data-test="vault-asset-lines-worth">
      {{ $t('gerovault.assets.worth', { amount: moneyText(worthUsd, fiat) }) }}
    </li>
  </ul>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { ValueView } from '@/shared/gerovault/decode';
import { displayLabel } from '@/shared/gerovault';
import { useMarketData } from '@/modules/market/composables/useMarketData';
import { tokenMetadataStore } from '@/stores/tokenMetadataStore';
import { isRealFiAsset } from '@/modules/realfi/assets';
import StateChip from '@/modules/gerovault/proposals/StateChip.vue';
import { adaText, tokenName } from '@/modules/gerovault/spend/display';
import { exactQuantityText, moneyText, type FiatFormat } from './assetDisplay';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { loadTopNftCollections } from '@/modules/market/composables/useTopNftCollections';
import { candidateNames, findLookalike, type TopCollectionRef } from '@/modules/market/utils/lookalike';
import { useVaultAssetMeta } from './vaultAssetMeta';
import { isVaultNft } from './vaultHoldings';
import VaultAssetIcon from './VaultAssetIcon.vue';
import VaultNftImage from './VaultNftImage.vue';

defineOptions({ name: 'VaultAssetLines' });

const props = withDefaults(defineProps<{
  value: ValueView;
  /** Put before every amount: '+' for what arrived, '−' for what leaves. */
  sign?: '' | '+' | '−';
  details?: boolean;
  /** Show the ADA line (off where ADA is shown on its own). */
  showAda?: boolean;
  /** A line under the ADA figure, such as "the network minimum". */
  adaNote?: string;
  compact?: boolean;
  /** Add what the value is worth at Gero's prices, when every part of it is priced. */
  showWorth?: boolean;
}>(), { sign: '', details: false, showAda: true, adaNote: '', compact: false, showWorth: false });

const units = computed(() => props.value.tokens.map(t => `${t.policyId}${t.assetNameHex}`));
const { meta } = useVaultAssetMeta(() => units.value);
const { allTokens } = useMarketData();
const { convertFiat, getCurrencySymbol } = useCurrencyConverter();
const fiat: FiatFormat = { convert: usd => convertFiat(usd), get symbol() { return getCurrencySymbol(); } };

// The well-known collections, read once when an NFT is shown (the market's lookalike check).
const topCollections = ref<TopCollectionRef[] | null>(null);
watch(() => props.value.tokens.some(t => t.quantity === 1n), (hasNft) => {
  if (hasNft && topCollections.value === null) void loadTopNftCollections().then(list => { topCollections.value = list ?? []; });
}, { immediate: true });
/** The policy is one of the well-known collections. */
function isTopCollection(policyId: string): boolean {
  return !!topCollections.value?.some(c => c.policyId.toLowerCase() === policyId.toLowerCase());
}
function lookalikeOf(policyId: string, name: string, collection: string | undefined): string {
  const top = topCollections.value;
  if (!top || top.length === 0) return '';
  return findLookalike(candidateNames({ items: [{ name, ...(collection ? { collection } : {}) }] }), policyId, top)?.name ?? '';
}

const lines = computed(() => props.value.tokens.map((token, i) => {
  const unit = `${token.policyId}${token.assetNameHex}`;
  const info = meta.value.get(unit);
  const nft = isVaultNft(token.quantity, info);
  const market = allTokens.value.find(m => m.unit === unit);
  const registry = (tokenMetadataStore.tokens as Record<string, { verified?: boolean } | undefined>)[unit];
  const decimals = info?.decimals;
  const name = displayLabel(info?.name ?? (tokenName(token) || unit.slice(0, 16)));
  return {
    key: `${unit}#${i}`,
    nft,
    name,
    ticker: info?.ticker ? displayLabel(info.ticker) : '',
    image: info?.image ?? market?.img,
    policyId: token.policyId,
    assetNameHex: token.assetNameHex,
    quantity: token.quantity,
    decimals: decimals ?? 0,
    rawOnly: !nft && decimals === undefined,
    amount: exactQuantityText(token.quantity, decimals ?? 0),
    // A token: the market's word, then the registry's. An NFT: a single unit says nothing about who
    // issued it, so only a collection the market knows (or lists among the top ones) counts, and never
    // one flagged as a scam. Anything else keeps its Unverified chip.
    verified: nft
      ? !info?.isScam && (market?.verified === true || isTopCollection(token.policyId))
      : (market?.verified ?? registry?.verified ?? false) || isRealFiAsset(unit),
    // Checked against the name shown, the one decoded from the asset's bytes too.
    lookalike: nft ? lookalikeOf(token.policyId, info?.name ?? tokenName(token), info?.collection) : '',
    priceUsd: market?.price ?? 0,
  };
}));

/** USD for the whole value at Gero's prices, or null when ADA or any token has no price. */
const worthUsd = computed(() => {
  const ada = allTokens.value.find(m => m.unit === 'lovelace')?.price ?? 0;
  if (!ada) return null;
  let usd = props.showAda ? (Number(props.value.lovelace) / 1e6) * ada : 0;
  for (const line of lines.value) {
    if (line.nft) continue;
    if (!line.priceUsd || line.rawOnly) return null;
    usd += (Number(line.quantity) / Math.pow(10, line.decimals)) * line.priceUsd;
  }
  return usd;
});
</script>

<style scoped>
.vault-asset-lines { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-asset-lines__line { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: var(--g-s-3); align-items: center; }
.vault-asset-lines--compact .vault-asset-lines__line { gap: var(--g-s-2); }
.vault-asset-lines__name { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.vault-asset-lines__tags { display: inline-flex; align-items: center; gap: var(--g-s-2); flex-wrap: wrap; }
.vault-asset-lines__amount { display: flex; flex-direction: column; align-items: flex-end; text-align: right; color: var(--g-text-1); max-width: 11rem; }
.vault-asset-lines__strong { color: var(--g-text-1); }
.vault-asset-lines__muted { color: var(--g-text-3); }
.vault-asset-lines__ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vault-asset-lines__detail { color: var(--g-text-3); overflow-wrap: anywhere; }
.vault-asset-lines__warn { color: var(--g-warning); }
.vault-asset-lines__worth { color: var(--g-text-3); text-align: right; }
</style>
