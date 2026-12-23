<template>
  <!-- Out of season, or with the flag off, the slot renders alone, so the logo and its layout are untouched. -->
  <span v-if="festive" class="festive-logo">
    <slot />
    <img :src="santaHat" alt="" aria-hidden="true" class="festive-logo__hat" :class="{ 'festive-logo__hat--stacked': stacked }" />
  </span>
  <slot v-else />
</template>

<script setup lang="ts">
/**
 * Puts a Santa hat on the right antler of the Gero mark in the slot, in season
 * (festiveSeason.ts). One overlay serves every chain variant of the mark.
 */
import { computed } from 'vue';
import santaHat from '@/assets/svg/santa-hat.svg';
import { showFestiveLook } from './festiveSeason';

// `stacked`: the slot holds gero_dashboard.svg (the mark over the wordmark), not the square mark.
withDefaults(defineProps<{ stacked?: boolean }>(), { stacked: false });

const festive = computed(() => showFestiveLook());
</script>

<style scoped>
.festive-logo {
  position: relative;
  display: inline-flex;
  flex: none;
}

/* Percentages of the logo's box, measured on the artwork: the hat covers the antler's tips. */
.festive-logo__hat {
  position: absolute;
  top: -10.5%;
  left: 60%;
  width: 54%;
  height: auto;
  pointer-events: none;
}

.festive-logo__hat--stacked {
  top: -4.2%;
  left: 57%;
  width: 37.5%;
}
</style>
