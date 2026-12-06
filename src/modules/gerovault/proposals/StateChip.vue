<template>
  <!-- A state chip as the design canvas draws it: a small radius, a leading dot in the tone's colour, a short label. -->
  <span class="t-caption state-chip" :class="`state-chip--${tone}`">
    <span class="state-chip__dot" aria-hidden="true"></span><slot />
  </span>
</template>

<script setup lang="ts">
defineOptions({ name: 'StateChip' });

withDefaults(defineProps<{
  /** What the state asks for: nothing, attention, done, or a problem. */
  tone?: 'neutral' | 'warning' | 'success' | 'error';
}>(), { tone: 'neutral' });
</script>

<style scoped>
.state-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  flex: none;
  padding: 0 var(--g-s-2);
  color: var(--g-text-2);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-chip);
  white-space: nowrap;
}
.state-chip__dot {
  width: var(--g-s-1);
  height: var(--g-s-1);
  background: currentColor;
  border-radius: var(--g-r-pill);
}
.state-chip--warning {
  color: var(--g-warning);
  background: var(--g-warning-fill);
  border-color: var(--g-warning-line);
}
.state-chip--success {
  color: var(--g-success);
  background: var(--g-success-fill);
  border-color: var(--g-success-line);
}
.state-chip--error {
  color: var(--g-error);
  background: var(--g-error-fill);
  border-color: var(--g-error-line);
}
</style>
