<template>
  <BaseDialog
    :is-open="isOpen"
    size="sm"
    :min-height="0"
    :persistent="busy"
    :title="$t(mode === 'reject' ? 'gerovault.proposals.reject.title' : 'gerovault.proposals.cancel.title')"
    @close="emit('close')"
  >
    <!-- One size for both decisions and for a problem line: the buttons stay at the foot. -->
    <div class="proposal-decision" :data-test="`proposal-${mode}-dialog`">
      <template v-if="mode === 'reject'">
        <p class="t-body-sm proposal-decision__text">{{ $t('gerovault.proposals.reject.text') }}</p>
        <v-radio-group v-model="reason" hide-details density="compact" :aria-label="$t('gerovault.proposals.reject.reasonLabel')">
          <v-radio v-for="option in reasons" :key="option" :value="option" :label="$t(rejectReasonKey(option))" :data-test="`reject-reason-${option}`" />
        </v-radio-group>
      </template>
      <template v-else>
        <!-- Advisory: it asks the other owners to stop. It takes no signature back. -->
        <p class="t-body-sm proposal-decision__text">{{ $t('gerovault.proposals.cancel.text') }}</p>
        <GNote icon="mdi-information-outline">{{ $t('gerovault.proposals.cancel.advisory') }}</GNote>
      </template>
      <GNote v-if="problem" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="proposal-decision-problem">{{ problem }}</GNote>
      <div class="proposal-decision__actions">
        <GButton tier="tertiary" :disabled="busy" @click="emit('close')">{{ $t('gerovault.proposals.keep') }}</GButton>
        <GButton tier="destructive" :loading="busy" data-test="proposal-decision-confirm" @click="confirm()">
          {{ $t(mode === 'reject' ? 'gerovault.proposals.reject.confirm' : 'gerovault.proposals.cancel.confirm') }}
        </GButton>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import type { RejectReason } from '@/shared/gerovault/proposals/constants';
import { USER_REJECT_REASONS, rejectReasonKey } from './proposalModel';

/**
 * Rejecting a proposal (with a reason the other owners see) or cancelling one's own. Neither ends
 * the transaction on chain: a rejection is a statement, a cancel a request to stop, and the copy
 * says so. The decision goes to `decide` and the dialog closes when it resolves.
 */
const props = defineProps<{
  isOpen: boolean;
  mode: 'reject' | 'cancel';
  /** The reason the rejection starts on (what this device found, or the owner's own "no"). */
  suggested: RejectReason;
  busy: boolean;
  problem: string | null;
}>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'decide', reason: RejectReason | null): void }>();

const reason = ref<RejectReason>(props.suggested);
watch(() => [props.isOpen, props.suggested] as const, ([open, suggested]) => {
  if (open) reason.value = suggested;
});
/** The owner's own two reasons, and the one this device suggests when it found something itself. */
const reasons = computed<RejectReason[]>(() => (USER_REJECT_REASONS.includes(props.suggested) ? [...USER_REJECT_REASONS] : [props.suggested, ...USER_REJECT_REASONS]));

function confirm(): void {
  if (!props.busy) emit('decide', props.mode === 'reject' ? reason.value : null);
}
</script>

<style scoped>
.proposal-decision {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  /* The taller of the two decisions with a problem line: nothing moves between them. */
  min-height: 280px;
  padding-top: var(--g-s-2);
}
.proposal-decision__text {
  margin: 0;
}
.proposal-decision__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--g-s-2);
  margin-top: auto;
}
</style>
