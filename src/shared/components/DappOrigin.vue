<template>
  <!-- The whole origin, with the registrable domain loudest. -->
  <span class="dapp-origin" data-testid="dapp-origin"><span class="dapp-origin__rest">{{ parts.scheme }}{{ parts.sub }}</span><b class="dapp-origin__root">{{ parts.root }}</b><span class="dapp-origin__rest">{{ parts.port }}</span></span>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { dappOriginParts } from '@/shared/utils/dappOrigin';

const props = defineProps<{
  /** The request's website: an origin or URL, or a plain name when there is none. */
  website: string;
}>();
const parts = computed(() => dappOriginParts(props.website));
</script>

<style scoped>
.dapp-origin { word-break: break-all; line-height: 1.3; }
.dapp-origin__rest { color: var(--g-text-3); }
.dapp-origin__root { color: var(--g-text-1); font-weight: 600; }
</style>
