<template>
  <!-- The approval sheet of a governance proposal built in place, and this owner's signature under it
       (the design canvas: "Propose and sign"). A wallet that signs on a device goes to the spend page. -->
  <div class="gov-sign" data-test="gov-sign">
    <div v-if="gov.phase.value === 'building'" class="gov-sign__loading" aria-busy="true">
      <div class="g-skeleton gov-sign__skeleton" />
      <div class="g-skeleton gov-sign__skeleton gov-sign__skeleton--short" />
    </div>
    <template v-else-if="prepared">
      <p
        class="t-caption gov-sign__strip"
        :class="{ 'gov-sign__strip--blocked': prepared.review.status === 'refused' }"
        role="status"
        data-test="gov-sign-checked"
      >
        <v-icon size="14" aria-hidden="true">{{ prepared.review.status === 'refused' ? 'mdi-alert-outline' : 'mdi-check' }}</v-icon>
        <span>{{ prepared.review.status === 'ready' ? $t('gerovault.spend.sheet.proven', { count: prepared.review.inputCount }) : $t('gerovault.proposals.dialog.blocked') }}</span>
      </p>
      <SpendApprovalSheet nested :review="prepared.review" :network="context.network" :payment-script-hash="context.paymentScriptHash" />
      <div class="glass-tier gov-sign__facts">
        <div class="gov-sign__fact">
          <span class="t-body gov-sign__strong">{{ $t('gerovault.gov.sign.needed') }}</span>
          <span class="t-body-sm">{{ $t('gerovault.gov.sign.neededValue', { threshold: context.threshold, owners: context.owners.length }) }}</span>
        </div>
      </div>
      <VaultSignPanel
        v-if="gov.signsHere.value"
        :support="gov.support.value"
        :body-cbor="prepared.bundle.bodyCbor"
        :disabled="prepared.review.status !== 'ready'"
        :busy="gov.phase.value === 'signing'"
        :error="gov.error.value"
        :password-too="gov.passwordToo.value"
        @sign="(password: string, bytes?: Uint8Array) => gov.signAndPropose(password, bytes)"
      />
      <div v-else class="gov-sign__elsewhere" data-test="gov-sign-elsewhere">
        <VaultSignPanel :support="gov.support.value" />
        <GButton tier="secondary" data-test="gov-sign-spend-page" @click="gov.openOnSpendPage()">{{ $t('gerovault.gov.sign.onSpendPage') }}</GButton>
      </div>
    </template>
    <GNote v-if="gov.error.value && !prepared" tone="error" role="alert" data-test="gov-sign-error">{{ gov.error.value }}</GNote>
  </div>
</template>

<script setup lang="ts">
/**
 * The sign step every in-place governance proposal shares (`useVaultGovProposal`): the vote-delegate
 * dialog, the vault's vote on an action, retiring, and Become a DRep's last step.
 */
import { computed } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import SpendApprovalSheet from '@/modules/gerovault/spend/components/SpendApprovalSheet.vue';
import VaultSignPanel from '@/modules/gerovault/spend/components/VaultSignPanel.vue';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import type { useVaultGovProposal } from './useVaultGovProposal';

defineOptions({ name: 'VaultGovSignStep' });

const props = defineProps<{
  gov: ReturnType<typeof useVaultGovProposal>;
  context: VaultSpendContext;
}>();

const prepared = computed(() => props.gov.prepared.value);
</script>

<style scoped lang="scss">
.gov-sign { display: flex; flex-direction: column; gap: var(--g-s-3); min-width: 0; }
.gov-sign__loading { display: flex; flex-direction: column; gap: var(--g-s-2); }
.gov-sign__skeleton { height: 20px; border-radius: var(--g-r-control); }
.gov-sign__skeleton--short { width: 60%; }
.gov-sign__strip { display: flex; align-items: center; gap: var(--g-s-1); margin: 0; color: var(--g-success); }
.gov-sign__strip--blocked { color: var(--g-error); }
.gov-sign__facts { display: flex; flex-direction: column; gap: var(--g-s-2); padding: var(--g-s-3) var(--g-s-4); }
.gov-sign__fact { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; }
.gov-sign__strong { color: var(--g-text-1); }
.gov-sign__elsewhere { display: flex; flex-direction: column; gap: var(--g-s-2); align-items: flex-start; }
</style>
