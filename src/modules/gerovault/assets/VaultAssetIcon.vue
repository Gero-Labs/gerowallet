<template>
  <!-- A token's logo, or its first letters when it has none or the picture does not load.
       A control-sized mark, so a solid fill (no glass). -->
  <span class="vault-asset-icon" :class="[`vault-asset-icon--${size}`, { 'vault-asset-icon--ada': native }]" aria-hidden="true">
    <img v-if="src && !failed" :src="src" alt="" loading="lazy" @error="failed = true">
    <template v-else>{{ initials }}</template>
  </span>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';

const props = withDefaults(defineProps<{
  /** The picture, already resolved (resolveIcon). */
  src?: string;
  /** Ticker or name, for the letters. */
  label: string;
  size?: 'sm' | 'md';
  /** ADA: the chain's mark. */
  native?: boolean;
}>(), { src: undefined, size: 'md', native: false });

const failed = ref(false);
watch(() => props.src, () => { failed.value = false; });

const initials = computed(() => (props.native ? '₳' : props.label.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2).toUpperCase() || '?'));
</script>

<style scoped>
.vault-asset-icon {
  flex: none;
  display: inline-grid;
  place-items: center;
  overflow: hidden;
  border-radius: var(--g-r-pill);
  background: var(--g-overlay);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-1);
  font-weight: 600;
}
.vault-asset-icon img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.vault-asset-icon--md {
  width: 32px;
  height: 32px;
  font-size: 11px;
}
.vault-asset-icon--sm {
  width: 24px;
  height: 24px;
  font-size: 10px;
}
.vault-asset-icon--ada {
  color: var(--g-accent);
}
</style>
