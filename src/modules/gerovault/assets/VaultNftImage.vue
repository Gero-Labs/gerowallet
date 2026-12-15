<template>
  <!-- An NFT's picture from its own metadata, or a plain square that says there is none. The name and
       policy beside it stay whatever happens to the picture. -->
  <span class="vault-nft-image" :class="`vault-nft-image--${size}`">
    <img v-if="src && !failed" :src="src" :alt="alt" loading="lazy" @error="failed = true">
    <span v-else class="t-caption vault-nft-image__none">{{ size === 'tile' ? $t('gerovault.assets.noImage') : '' }}</span>
  </span>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';

const props = withDefaults(defineProps<{
  src?: string;
  alt: string;
  /** A gallery tile (square, fills its column), or a small square in a row. */
  size?: 'tile' | 'sm' | 'xs';
}>(), { src: undefined, size: 'tile' });

const failed = ref(false);
watch(() => props.src, () => { failed.value = false; });
</script>

<style scoped>
.vault-nft-image {
  position: relative;
  display: grid;
  place-items: center;
  overflow: hidden;
  border-radius: var(--g-r-control);
  /* The picture's frame is a control-sized solid, so an empty one still reads as a square. */
  background: var(--g-raised);
  border: 1px solid var(--g-hairline-2);
}
.vault-nft-image img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.vault-nft-image--tile {
  width: 100%;
  aspect-ratio: 1 / 1;
}
.vault-nft-image--sm {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: var(--g-r-chip);
}
.vault-nft-image--xs {
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: var(--g-r-chip);
}
.vault-nft-image__none {
  color: var(--g-text-3);
  text-align: center;
  padding: var(--g-s-2);
}
</style>
