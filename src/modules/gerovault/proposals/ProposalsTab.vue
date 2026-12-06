<template>
  <!-- The Proposals tab, as the design canvas lays it out: the inbox, and beside it the owners,
       the policy and the recovery package (under it when the tab is narrow). A proposal opens as a
       dialog over this screen; its route (a deep link, a notification) lands here with it open. -->
  <div class="proposals-tab">
    <div class="proposals-tab__grid" :class="{ 'proposals-tab__grid--single': !context }">
      <ProposalsInbox
        :record="record"
        :state="state"
        :syncing="syncing"
        :room="room"
        :rows="rows"
        :summaries="summaries"
        :context="context"
        :now-ms="nowMs"
        :can-sign-here="canSignHere"
        @refresh="refresh()"
        @reload="reload()"
      />
      <ProposalsAside v-if="context" :record="record" :wallet-id="walletId" :context="context" :rows="rows" :wallet="wallet" :can-sign-here="canSignHere" />
    </div>
    <ProposalDialog v-if="openProposalId" :key="openProposalId" :vault-id="record.vaultId" :proposal-id="openProposalId" @close="closeProposal()" @changed="refresh()" />
  </div>
</template>

<script setup lang="ts">
import { computed, toRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { Cardano } from '@cardano-sdk/core';
import type { Wallet } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { signerSupport, type SignerWallet } from '@/modules/gerovault/spend/signer';
import ProposalDialog from './ProposalDialog.vue';
import ProposalsAside from './ProposalsAside.vue';
import ProposalsInbox from './ProposalsInbox.vue';
import { useVaultProposals } from './useVaultProposals';

defineOptions({ name: 'ProposalsTab' });

const props = defineProps<{
  record: VaultRecord;
  walletId: number;
  /** The vault's UTxOs from the chain reader, and whether that read answered. */
  utxos: readonly Cardano.Utxo[];
  utxosKnown: boolean;
}>();

const route = useRoute();
const router = useRouter();
const { state, syncing, room, rows, summaries, context, nowMs, refresh, reload } = useVaultProposals({
  walletId: toRef(props, 'walletId'),
  record: toRef(props, 'record'),
  utxos: toRef(props, 'utxos'),
  utxosKnown: toRef(props, 'utxosKnown'),
});

const wallet = computed(() => walletStore.loggedWallet as (Pick<Wallet, 'type' | 'encryptionMethod'> & SignerWallet) | null);
/** A recovery-phrase, PassKey or Ledger wallet signs for a vault here; Trezor, Keystone, Google or watch wallets do not yet. */
const canSignHere = computed(() => {
  const support = signerSupport(wallet.value);
  // A device bound as a proposer (GV-111) signs nothing: the worker refuses it too.
  return (support === 'software' || support === 'passkey' || support === 'ledger') && room.value?.proposerDevice !== true;
});

/** The proposal the route names, opened as a dialog over the vault screen. */
const openProposalId = computed(() => {
  if (route.name !== GEROVAULT_PROPOSAL_ROUTE) return null;
  const id = String(route.params['proposalId'] ?? '');
  return /^[0-9a-f]{32}$/.test(id) ? id : null;
});

/** Closing replaces the proposal's entry in the history, so Back does not open it again. */
function closeProposal(): void {
  void router.replace({ name: GEROVAULT_TAB_ROUTES.proposals, params: { vaultId: props.record.vaultId } }).catch(() => undefined);
}
</script>

<style scoped>
/* The tab is the container: the cards go beside the inbox only while the inbox keeps room for a
   readable title column, whatever the window and the navigation drawer leave it. */
.proposals-tab {
  container-type: inline-size;
}
.proposals-tab__grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(260px, 300px);
  align-items: start;
  gap: var(--g-s-4);
}
.proposals-tab__grid--single {
  grid-template-columns: minmax(0, 1fr);
}
@container (max-width: 1040px) {
  .proposals-tab__grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
