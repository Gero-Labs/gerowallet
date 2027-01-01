<template>
  <!-- The house tooltip recipe (content-class="custom-tooltip"). Vuetify's tooltip
       gives the overlay role="tooltip", ties it to the trigger with aria-describedby,
       renders it eagerly so the description is there before it opens, and opens it on
       hover and on keyboard focus. -->
  <v-tooltip
    :location="location"
    :open-on-focus="true"
    :open-on-hover="!touch"
    :open-on-click="touch"
    content-class="custom-tooltip"
    :max-width="maxWidth"
    :transition="reducedMotion ? false : undefined"
  >
    <template #activator="{ props: activatorProps }">
      <button
        type="button"
        class="info-tooltip__trigger"
        v-bind="activatorProps"
        :aria-label="label"
        @pointerenter="touch = openOnTap && $event.pointerType === 'touch'"
      >
        <v-icon size="16" :color="color" aria-hidden="true">{{ icon }}</v-icon>
      </button>
    </template>
    <span class="t-body-sm">{{ text }}</span>
  </v-tooltip>
</template>

<script setup lang="ts">
import { ref } from 'vue';

/**
 * An info icon whose explanation lives in a tooltip, so explanatory copy stays off
 * the page. Reachable without a mouse: the trigger is a real button and keyboard
 * focus shows the tooltip.
 */
withDefaults(defineProps<{
  /** The trigger's accessible name, e.g. "About vaults". */
  label: string;
  /** The explanation. */
  text: string;
  location?: 'top' | 'bottom' | 'start' | 'end';
  /** On touch, handle the tap without also opening on the emulated hover. */
  openOnTap?: boolean;
  icon?: string;
  /** The icon's color; the quiet text color when absent. */
  color?: string;
  maxWidth?: number;
}>(), { location: 'bottom', openOnTap: false, icon: 'mdi-information-outline', color: undefined, maxWidth: undefined });

const touch = ref(false);

// Reduced motion: no open or close transition at all (the global reduced-motion rule
// only shortens CSS transitions; this drops Vuetify's scale/fade).
const reducedMotion = typeof window !== 'undefined'
  && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
</script>

<style scoped>
.info-tooltip__trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin: calc(-1 * var(--g-s-1));
  padding: 0;
  border: 0;
  border-radius: var(--g-r-control);
  background: transparent;
  color: var(--g-text-3);
  cursor: help;
}
.info-tooltip__trigger:hover {
  color: var(--g-text-2);
}
</style>
