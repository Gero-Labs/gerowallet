<template>
  <BaseDialog
    size="md"
    :isOpen="props.modelValue"
    :title="t('send.sendBitcoin')"
    :subtitle="t('bitcoin.sendSubtitle', { currency: ticker })"
    :img="assts.sendSvg"
    img-mono
    :min-height="BTC_SEND_HEIGHT"
    :height="BTC_SEND_HEIGHT"
    :scrollable="true"
    :loading="busy"
    :persistent="true"
    @close="closeDialog()"
  >
    <BitcoinMaintenanceNotice v-if="paused" class="ma-5" />
    <BitcoinSendForm
      v-else
      :open="props.modelValue"
      @close="closeDialog()"
      @busy="busy = $event"
      @success="emit('success', $event)"
    />
  </BaseDialog>
</template>

<script setup lang="ts">
// The dashboard's Bitcoin send: BitcoinSendForm in a dialog (the side panel hosts the same form in
// BitcoinSendSheet).
import { computed, ref } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { walletStore } from '@/stores/walletStore';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import { stepDialogHeight } from '@/shared/dialogs/stepDialogHeight';
import BitcoinMaintenanceNotice from '@/shared/components/BitcoinMaintenanceNotice.vue';
import { useBitcoinMaintenance } from '@/shared/composables/useBitcoinMaintenance';
import BitcoinSendForm from '@/modules/transactions/components/BitcoinSendForm.vue';
import assts from '@/utils/assets';
import networks from '@/utils/networks';

const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
  (e: 'success', txId: string): void;
}>();

const { t } = useTranslation();
const busy = ref(false);
// A send already under way stays on screen until it ends
const maintenance = useBitcoinMaintenance();
const paused = computed(() => maintenance.value && !busy.value);

/** The review with a line of text under the password field was the tallest state: 727px in English,
 *  German and Spanish, measured in the browser on 2026-12-10 (the fee step with the
 *  fallback-rates warning needs 686). Every step takes its height, so the dialog keeps one size
 *  and Back / Continue / the slide control stay put. */
const BTC_SEND_HEIGHT = stepDialogHeight(732);

const ticker = computed(() => networks.resolveCurrencyTicker(walletStore.loggedWallet?.chain, walletStore.loggedWallet?.network));

function closeDialog(): void {
  emit('update:modelValue', false);
}
</script>
