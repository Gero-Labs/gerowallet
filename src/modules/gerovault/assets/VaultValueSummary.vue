<template>
  <!-- A value on one line, for summaries: "1.47 ADA · 25,000 GVTEST · 2 NFTs". Exact amounts in display
       units from the signed asset row (base units when it has none); one NFT is named, several are
       counted. The lines with every policy are in the detail beneath. -->
  <span class="g-num vault-value-summary" data-test="vault-value-summary">{{ text }}</span>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { ValueView } from '@/shared/gerovault/decode';
import { displayLabel } from '@/shared/gerovault';
import { useTranslation } from '@/shared/composables/useTranslation';
import { adaText, tokenName } from '@/modules/gerovault/spend/display';
import { exactQuantityText } from './assetDisplay';
import { useVaultAssetMeta } from './vaultAssetMeta';
import { isVaultNft } from './vaultHoldings';

defineOptions({ name: 'VaultValueSummary' });

const props = withDefaults(defineProps<{ value: ValueView; sign?: '' | '−' | '+'; showAda?: boolean }>(), { sign: '', showAda: true });

const { t } = useTranslation();
const { meta } = useVaultAssetMeta(() => props.value.tokens.map(token => `${token.policyId}${token.assetNameHex}`));

const text = computed(() => {
  const parts: string[] = [];
  if (props.showAda && (props.value.lovelace > 0n || props.value.tokens.length === 0)) {
    parts.push(t('gerovault.spend.ada', { amount: `${props.sign}${adaText(props.value.lovelace)}` }));
  }
  const nfts: string[] = [];
  for (const token of props.value.tokens) {
    const unit = `${token.policyId}${token.assetNameHex}`;
    const info = meta.value.get(unit);
    const name = displayLabel(info?.ticker ?? info?.name ?? (tokenName(token) || unit.slice(0, 12)));
    if (isVaultNft(token.quantity, info)) nfts.push(name);
    else parts.push(`${props.sign}${exactQuantityText(token.quantity, info?.decimals ?? 0)} ${name}`);
  }
  if (nfts.length === 1) parts.push(`${props.sign}${nfts[0]}`);
  else if (nfts.length > 1) parts.push(`${props.sign}${t('gerovault.sheet.nftCount', { count: nfts.length })}`);
  return parts.join(' · ');
});
</script>

<style scoped>
.vault-value-summary {
  overflow-wrap: anywhere;
}
</style>
