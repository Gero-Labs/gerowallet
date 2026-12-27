<template>
  <BottomSheet
    :model-value="modelValue"
    :title="t('send.sendBitcoin')"
    height="92%"
    :persistent="busy"
    :close-disabled="busy"
    @update:model-value="onUpdate"
  >
    <BitcoinSendForm :open="modelValue" in-panel @close="onUpdate(false)" @busy="busy = $event" />
  </BottomSheet>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import BottomSheet from '../BottomSheet.vue';
import BitcoinSendForm from '@/modules/transactions/components/BitcoinSendForm.vue';
import { useTranslation } from '@/shared/composables/useTranslation';

/** Side panel host for Gero's own Bitcoin send: the dashboard dialog's form in a sheet. */
defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>();

const { t } = useTranslation();
const busy = ref(false);

function onUpdate(value: boolean): void {
  // Held while a PassKey prompt or the send is in flight.
  if (!value && busy.value) return;
  emit('update:modelValue', value);
}
</script>
