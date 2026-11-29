<template>
  <!-- The Proposals tab, as the design canvas lays it out: the inbox, and beside it the owners,
       the policy and the recovery package (under it on a narrow screen). A proposal opens as a
       dialog over this screen; its route (a deep link, a notification) lands here with it open. -->
  <div class="proposals-tab" :class="{ 'proposals-tab--single': !context }">
    <ProposalsInbox
      :record="record"
      :state="state"
      :syncing="syncing"
      :room="room"
      :rows="rows"
      :summaries="summaries"
      :context="context"
      :now-ms="nowMs"
      @refresh="refresh()"
      @reload="reload()"
    />
    <ProposalsAside v-if="context" :record="record" :wallet-id="walletId" :context="context" :rows="rows" :wallet="wallet" />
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
import ProposalDialog from './ProposalDialog.vue';
import ProposalsAside from './ProposalsAside.vue';
import ProposalsInbox from './ProposalsInbox.vue';
import { useVaultProposals } from './useVaultProposals';

defineOptions({ name: 'ProposalsTab' });

const props = withDefaults(defineProps<{
  record: VaultRecord;
  walletId: number;
  /** The vault's UTxOs from the chain reader, and whether that read answered. */
  utxos: readonly Cardano.Utxo[];
  utxosKnown: boolean;
}>(), {});

const route = useRoute();
const router = useRouter();
const { state, syncing, room, rows, summaries, context, nowMs, refresh, reload } = useVaultProposals({
  walletId: toRef(props, 'walletId'),
  record: toRef(props, 'record'),
  utxos: toRef(props, 'utxos'),
  utxosKnown: toRef(props, 'utxosKnown'),
});

const wallet = computed(() => walletStore.loggedWallet as Pick<Wallet, 'type' | 'encryptionMethod'> | null);

/** The proposal the route names, opened as a dialog over the vault screen. */
const openProposalId = computed(() => {
  if (route.name !== GEROVAULT_PROPOSAL_ROUTE) return null;
  const id = String(route.params['proposalId'] ?? '');
  return /^[0-9a-f]{32}$/.test(id) ? id : null;
});

function closeProposal(): void {
  void router.push({ name: GEROVAULT_TAB_ROUTES.proposals, params: { vaultId: props.record.vaultId } }).catch(() => undefined);
}
</script>

<style scoped>
.proposals-tab {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(260px, 320px);
  align-items: start;
  gap: var(--g-s-4);
}
.proposals-tab--single {
  grid-template-columns: minmax(0, 1fr);
}
@media (max-width: 1080px) {
  .proposals-tab {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
