<template>
  <BaseDialog
    :isOpen="props.isOpen"
    @close="$emit('close')"
    :title="t('swap.title')"
    :subtitle="t('swap.effortlesslyExchange')"
    :min-height="300"
    :width="550"
    :persistent="false"
    :img="assets.swapSvg"
    img-mono
  >
    <v-card-text class="text-center justify-center pt-6" style="position: relative;">
      <GeroSwapEmbed
        :token-in="props.sellTokenUnit"
        :token-out="props.buyTokenUnit"
        context="dialog"
        @swap-submitted="onSwapSubmitted"
      />
    </v-card-text>
  </BaseDialog>
</template>
<script setup lang="ts">
import { watch } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { trackUsage } from '@/services/usageCounters/trackUsage';
import BaseDialog from "@/shared/dialogs/BaseDialog.vue";
import GeroSwapEmbed from '@/modules/swap/components/GeroSwapEmbed.vue';
import assets from '@/utils/assets';

interface Props {
  isOpen: boolean;
  sellTokenUnit?: string;
  buyTokenUnit?: string;
}
const props = defineProps<Props>();
watch(() => props.isOpen, open => { if (open) trackUsage({ type: 'feature_open', subject: 'swap' }); }, { immediate: true });
const emit = defineEmits<{
  (event: 'close'): void;
  (event: 'swap-submitted', detail: unknown): void;
}>();

function onSwapSubmitted(detail: unknown) {
  emit('swap-submitted', detail);
  emit('close');
}

const { t } = useTranslation();
</script>
<style scoped>

</style>
