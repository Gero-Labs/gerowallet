<template>
  <!-- What an asset is, beside what it calls itself: the name is the minter's choice, the
       fingerprint covers its policy. -->
  <span class="asset-identity">
    <span class="t-caption g-mono asset-identity__id" data-testid="asset-fingerprint">{{ fingerprint }}</span>
    <span v-if="lookalike" class="t-caption asset-identity__warning" data-testid="asset-lookalike">
      {{ $t('signTx.assetLookalike', { name: lookalike }) }}
    </span>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { assetFingerprint, lookalikeOf } from '@/shared/utils/assetIdentity';
import { tokenMetadataStore } from '@/stores/tokenMetadataStore';

const props = defineProps<{ unit: string; label: string }>();
const fingerprint = computed(() => assetFingerprint(props.unit));
const lookalike = computed(() => lookalikeOf(props.unit, props.label, tokenMetadataStore.tokens));
</script>

<style scoped>
.asset-identity { display: block; min-width: 0; }
.asset-identity__id { display: block; word-break: break-all; color: var(--g-text-3); }
.asset-identity__warning { display: block; color: var(--g-error); }
</style>
