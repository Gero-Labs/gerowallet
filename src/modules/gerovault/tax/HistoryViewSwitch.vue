<template>
  <!-- History's two views: the ledger this device reads, and Nexus's tax data. -->
  <div class="history-view" role="group" :aria-label="$t('gerovault.tax.view.label')" data-test="history-view-switch">
    <button
      v-for="v in VIEWS"
      :key="v"
      type="button"
      class="t-body-sm history-view__option"
      :class="{ 'history-view__option--on': modelValue === v }"
      :aria-pressed="modelValue === v"
      :data-test="`history-view-${v}`"
      @click="emit('update:modelValue', v)"
    >{{ $t(`gerovault.tax.view.${v}`) }}</button>
  </div>
</template>

<script setup lang="ts">
export type HistoryView = 'ledger' | 'tax';

defineOptions({ name: 'HistoryViewSwitch' });
defineProps<{ modelValue: HistoryView }>();
const emit = defineEmits<{ 'update:modelValue': [view: HistoryView] }>();
const VIEWS: readonly HistoryView[] = ['ledger', 'tax'];
</script>

<style scoped>
/* A control, so a solid fill (no glass), as History's filters. */
.history-view {
  display: inline-flex;
  gap: 2px;
  padding: var(--g-s-1);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-raised);
}
.history-view__option {
  padding: var(--g-s-1) var(--g-s-3);
  border: 0;
  border-radius: var(--g-r-chip);
  background: transparent;
  color: var(--g-text-2);
  cursor: pointer;
}
.history-view__option--on {
  background: color-mix(in srgb, var(--g-accent) 14%, transparent);
  color: var(--g-accent);
}
</style>
