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
      <span class="t-body-sm g-num vault-asset-lines__amount">{{ sign }}{{ adaText(value.lovelace) }} ADA</span>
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
        <span v-if="details" class="t-caption g-mono vault-asset-lines__detail">{{ $t('gerovault.assets.policy', { policy: line.policyId }) }}</span>
        <span v-if="details && line.assetNameHex" class="t-caption g-mono vault-asset-lines__detail">{{ $t('gerovault.spend.tokenNameHex', { hex: line.assetNameHex }) }}</span>
      </span>
      <span class="vault-asset-lines__amount">
        <span class="t-body-sm g-num">{{ sign }}{{ line.amount }}</span>
        <span v-if="line.rawOnly" class="t-caption vault-asset-lines__muted">{{ $t('gerovault.assets.rawUnits') }}</span>
        <span v-else-if="details && line.decimals > 0" class="t-caption g-mono vault-asset-lines__muted">{{ $t('gerovault.assets.baseUnits', { quantity: line.quantity.toString() }) }}</span>
      </span>
    </li>
  </ul>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { ValueView } from '@/shared/gerovault/decode';
import { displayLabel } from '@/shared/gerovault';
import { useMarketData } from '@/modules/market/composables/useMarketData';
import { tokenMetadataStore } from '@/stores/tokenMetadataStore';
import { isRealFiAsset } from '@/modules/realfi/assets';
import StateChip from '@/modules/gerovault/proposals/StateChip.vue';
import { adaText, tokenName } from '@/modules/gerovault/spend/display';
import { exactQuantityText } from './assetDisplay';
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
}>(), { sign: '', details: false, showAda: true, adaNote: '', compact: false });

const units = computed(() => props.value.tokens.map(t => `${t.policyId}${t.assetNameHex}`));
const { meta } = useVaultAssetMeta(() => units.value);
const { allTokens } = useMarketData();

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
    // As the holdings rows decide it (holdingRow): the market's word, then the registry's.
    verified: nft ? !(info?.isScam) : (market?.verified ?? registry?.verified ?? false) || isRealFiAsset(unit),
  };
}));
</script>

<style scoped>
.vault-asset-lines { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-asset-lines__line { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: var(--g-s-3); align-items: center; }
.vault-asset-lines--compact .vault-asset-lines__line { gap: var(--g-s-2); }
.vault-asset-lines__name { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.vault-asset-lines__tags { display: inline-flex; align-items: center; gap: var(--g-s-2); flex-wrap: wrap; }
.vault-asset-lines__amount { display: flex; flex-direction: column; align-items: flex-end; text-align: right; color: var(--g-text-1); }
.vault-asset-lines__strong { color: var(--g-text-1); }
.vault-asset-lines__muted { color: var(--g-text-3); }
.vault-asset-lines__ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vault-asset-lines__detail { color: var(--g-text-3); overflow-wrap: anywhere; }
</style>
