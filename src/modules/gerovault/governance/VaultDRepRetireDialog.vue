<template>
  <!-- Retire the vault as a DRep: the refund, the approval sheet and this owner's signature, in place. -->
  <BaseDialog
    :is-open="isOpen"
    size="md"
    :min-height="0"
    :persistent="gov.phase.value === 'signing'"
    :title="$t('gerovault.drep.retireTitle')"
    @close="close()"
  >
    <div class="drep-retire" data-test="drep-retire">
      <p class="t-body-sm drep-retire__text">{{ $t('gerovault.drep.retireHint', { amount: refundText }) }}</p>
      <VaultGovSignStep v-if="context" :gov="gov" :context="context" />
      <div class="drep-retire__foot">
        <GButton tier="secondary" :disabled="gov.phase.value === 'signing'" data-test="drep-retire-cancel" @click="close()">{{ $t('common.cancel') }}</GButton>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
/**
 * Retiring the vault as a DRep, proposed and signed in place. The refund is the deposit the chain's
 * record says the registration paid (`refundLovelace`): the ledger refuses any other amount.
 */
import { computed, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { adaText } from '@/modules/gerovault/spend/display';
import { useVaultGovProposal, type GovProposalSpend } from './useVaultGovProposal';
import VaultGovSignStep from './VaultGovSignStep.vue';

defineOptions({ name: 'VaultDRepRetireDialog' });

const props = defineProps<{
  isOpen: boolean;
  spend: GovProposalSpend;
  refundLovelace: bigint;
}>();
const emit = defineEmits<{ close: [] }>();

const { t } = useTranslation();
const gov = useVaultGovProposal(props.spend);
const context = computed(() => (props.spend.load.value.status === 'ready' ? props.spend.load.value.context : null));
const refundText = computed(() => adaText(props.refundLovelace));

watch(() => props.isOpen, open => {
  if (open) void gov.prepare({ kind: 'drep_retire', depositLovelace: props.refundLovelace }, t('gerovault.drep.memo.retire'));
}, { immediate: true });
watch(() => gov.phase.value, phase => {
  if (phase === 'proposed') void gov.openProposal().then(() => emit('close'));
});

function close(): void {
  if (gov.phase.value === 'signing') return;
  gov.reset();
  emit('close');
}
</script>

<style scoped lang="scss">
.drep-retire { display: flex; flex-direction: column; gap: var(--g-s-4); }
.drep-retire__text { margin: 0; color: var(--g-text-2); }
.drep-retire__foot { display: flex; justify-content: flex-end; }
</style>
