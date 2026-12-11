<template>
  <BottomSheet :model-value="modelValue" @update:model-value="onSheetInput" :title="$t('miniGero.swapTitle')" height="68%" persistent>
    <div class="swap-sheet">
      <!-- ═══════ MAINTENANCE OVERLAY (isSwapEnabled gate, preserved from the old flow) ═══════ -->
      <div v-if="!isSwapEnabled" class="maintenance-overlay">
        <v-icon size="56" color="warning">mdi-alert-circle-outline</v-icon>
        <div class="text-h6 mt-3" style="color: var(--g-text-1)">{{ $t('miniGero.swapMaintenance') }}</div>
      </div>

      <GeroSwapEmbed v-else context="sidepanel" />
    </div>
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed, watch } from 'vue';
import BottomSheet from '../BottomSheet.vue';
import GeroSwapEmbed from '@/modules/swap/components/GeroSwapEmbed.vue';
import featureFlagsStore from '@/stores/featureFlagsStore';
import { trackUsageOnce } from '@/services/usageCounters/trackUsage';

const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>();

const isSwapEnabled = computed(() => featureFlagsStore.isSwapEnabled());
watch(() => props.modelValue, open => { if (open) trackUsageOnce({ type: 'feature_open', subject: 'swap' }); }, { immediate: true });

function onSheetInput(val: boolean) {
  emit('update:modelValue', val);
}
</script>

<style scoped>
.swap-sheet {
  display: flex;
  flex-direction: column;
  min-height: 100%;
}

.maintenance-overlay {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 48px 16px;
  text-align: center;
}
</style>
