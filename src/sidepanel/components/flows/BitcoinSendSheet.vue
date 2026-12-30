<template>
  <BottomSheet
    :model-value="modelValue"
    :title="t('send.sendBitcoin')"
    height="92%"
    :persistent="busy"
    :close-disabled="busy"
    @update:model-value="onUpdate"
  >
    <BitcoinMaintenanceNotice v-if="paused" />
    <BitcoinSendForm v-else :open="modelValue" in-panel @close="onUpdate(false)" @busy="busy = $event" />
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import BottomSheet from '../BottomSheet.vue';
import BitcoinMaintenanceNotice from '@/shared/components/BitcoinMaintenanceNotice.vue';
import { useBitcoinMaintenance } from '@/shared/composables/useBitcoinMaintenance';
import BitcoinSendForm from '@/modules/transactions/components/BitcoinSendForm.vue';
import { useTranslation } from '@/shared/composables/useTranslation';

/** Side panel host for Gero's own Bitcoin send: the dashboard dialog's form in a sheet. */
defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>();

const { t } = useTranslation();
const busy = ref(false);
// A send already under way stays on screen until it ends
const maintenance = useBitcoinMaintenance();
const paused = computed(() => maintenance.value && !busy.value);

function onUpdate(value: boolean): void {
  // Held while a PassKey prompt or the send is in flight.
  if (!value && busy.value) return;
  emit('update:modelValue', value);
}
</script>
