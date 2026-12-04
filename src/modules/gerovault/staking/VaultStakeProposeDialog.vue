<template>
  <!-- A staking proposal, reviewed and signed in place (the design canvas, "Vault: propose staking
       with a pool"), as the vault's vote delegate is: the approval sheet and this owner's signature. -->
  <BaseDialog
    :is-open="isOpen"
    size="md"
    :min-height="0"
    :persistent="gov.phase.value === 'signing'"
    :title="title"
    :subtitle="vaultName"
    @close="close()"
  >
    <div class="stake-propose" data-test="stake-propose">
      <p class="t-body-sm stake-propose__intro">{{ $t('gerovault.staking.signNote', { threshold, owners }) }}</p>
      <VaultGovSignStep v-if="context && gov.phase.value !== 'idle'" :gov="gov" :context="context" />
      <GNote v-else-if="gov.error.value" tone="error" role="alert" data-test="stake-propose-error">{{ gov.error.value }}</GNote>
      <div class="stake-propose__foot">
        <GButton tier="secondary" :disabled="gov.phase.value === 'signing'" data-test="stake-propose-cancel" @click="close()">{{ $t('common.cancel') }}</GButton>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
/**
 * The Staking tab's proposals (GV-31) in a dialog: staking with a pool, moving to another pool,
 * withdrawing the rewards and stopping. The action comes built by the tab; this dialog only builds
 * it into a transaction, shows the sheet and signs, through the same `useVaultGovProposal` as the
 * vote delegate. A wallet that signs on a device is sent to the spend page from the sign step.
 */
import { computed, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import type { VaultStakeAction } from '@/modules/gerovault/spend/buildStake';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import VaultGovSignStep from '@/modules/gerovault/governance/VaultGovSignStep.vue';
import { useVaultGovProposal, type GovProposalSpend } from '@/modules/gerovault/governance/useVaultGovProposal';

defineOptions({ name: 'VaultStakeProposeDialog' });

const props = defineProps<{
  isOpen: boolean;
  /** The staking action to propose; built when the dialog opens. */
  action: VaultStakeAction | null;
  /** The proposal's note, which is also the dialog's title ("Stake the vault with [GERO] …"). */
  memo: string;
  vaultName: string;
  spend: GovProposalSpend;
}>();
const emit = defineEmits<{ close: [] }>();

const gov = useVaultGovProposal(props.spend);
const context = computed<VaultSpendContext | null>(() => (props.spend.load.value.status === 'ready' ? props.spend.load.value.context : null));
const threshold = computed(() => context.value?.threshold ?? 0);
const owners = computed(() => context.value?.owners.length ?? 0);
const title = computed(() => props.memo);

watch(() => [props.isOpen, props.action] as const, ([open, action]) => {
  if (open && action) void gov.prepare(action, props.memo);
}, { immediate: true });

// Once proposed, the proposal's own page shows its signers and how to share it.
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
.stake-propose { display: flex; flex-direction: column; gap: var(--g-s-3); min-width: 0; }
.stake-propose__intro { margin: 0; color: var(--g-text-2); }
.stake-propose__foot { display: flex; justify-content: flex-end; }
</style>
