<template>
  <!-- History's two views: the ledger this device reads, and Nexus's tax data. -->
  <GSegmented
    :model-value="modelValue"
    :options="VIEWS.map((v) => ({ value: v, label: $t(`tax.view.${v}`), dataTest: `history-view-${v}` }))"
    :ariaLabel="$t('tax.view.label')"
    data-test="history-view-switch"
    @update:model-value="emit('update:modelValue', $event)"
  />
</template>

<script setup lang="ts">
import GSegmented from '@/shared/components/GSegmented/GSegmented.vue';

export type HistoryView = 'ledger' | 'tax';

defineOptions({ name: 'HistoryViewSwitch' });
defineProps<{ modelValue: HistoryView }>();
const emit = defineEmits<{ 'update:modelValue': [view: HistoryView] }>();
const VIEWS: readonly HistoryView[] = ['ledger', 'tax'];
</script>
