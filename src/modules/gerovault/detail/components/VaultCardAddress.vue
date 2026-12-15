<template>
  <!-- The vault's address on its overview card, in full. -->
  <span class="t-caption vault-card-address" data-test="vault-card-address">
    <ChunkedValue :value="address" bech32 />
  </span>
</template>

<script setup lang="ts">
import ChunkedValue from './ChunkedValue.vue';

defineOptions({ name: 'VaultCardAddress' });

defineProps<{
  address: string;
}>();
</script>

<style scoped>
.vault-card-address {
  display: block;
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-all;
}
</style>
