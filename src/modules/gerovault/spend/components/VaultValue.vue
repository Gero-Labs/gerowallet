<template>
  <!-- An amount of ADA and every token with it. Token names are the bytes as text or hex; the
       policy and the name's exact bytes, which make a token what it is, show in the Details layer. -->
  <div class="vault-value" :class="{ 'vault-value--end': alignEnd }">
    <span :class="[emphasis ? 't-heading' : 't-body', 'g-num', 'vault-value__ada']">
      {{ $t('gerovault.spend.ada', { amount: (negative ? '-' : '') + adaText(value.lovelace) }) }}
    </span>
    <span v-for="token in value.tokens" :key="`${token.policyId}.${token.assetNameHex}`" class="t-body-sm g-num vault-value__token">
      {{ $t('gerovault.spend.tokenAmount', { quantity: token.quantity.toString(), name: tokenName(token) || $t('gerovault.spend.tokenNameless') }) }}
      <span v-if="details" class="g-mono t-caption vault-value__policy">{{ token.policyId }}</span>
      <!-- The name's bytes as hex: a text name and a binary one can read the same above, never here. -->
      <span v-if="details && token.assetNameHex" class="g-mono t-caption vault-value__policy" data-test="vault-value-name-hex">
        {{ $t('gerovault.spend.tokenNameHex', { hex: token.assetNameHex }) }}
      </span>
    </span>
  </div>
</template>

<script setup lang="ts">
import type { ValueView } from '@/shared/gerovault/decode';
import { adaText, tokenName } from '../display';

withDefaults(defineProps<{
  value: ValueView;
  /** The large figure of the sheet. */
  emphasis?: boolean;
  /** Shown as leaving: a minus sign before the ADA figure. */
  negative?: boolean;
  /** The Details layer is on: show each token's policy id and its name's bytes in hex. */
  details?: boolean;
  alignEnd?: boolean;
}>(), { emphasis: false, negative: false, details: false, alignEnd: false });
</script>

<style scoped>
.vault-value {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}
.vault-value--end {
  align-items: flex-end;
  text-align: right;
}
.vault-value__ada {
  color: var(--g-text-1);
}
.vault-value__token {
  display: flex;
  flex-direction: column;
  overflow-wrap: anywhere;
}
.vault-value__policy {
  overflow-wrap: anywhere;
}
</style>
