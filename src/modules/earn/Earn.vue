<template>
  <div class="d-flex flex-wrap flex-grow-1">
    <v-row no-gutters>
      <v-col cols="12" class="earn-page">
        <!-- Earn opens on the hub; a product screen opens from its card (`?tab=`) and goes back to it. -->
        <EarnHub v-if="!active" :withdrawing="withdrawing" @open="select" @navigate="(path) => router.push(path)" @withdraw="startWithdrawal()" />
        <template v-else>
          <EarnBackButton @back="back()" />
          <RealFi v-if="active === 'realfi'" />
          <FluidLending v-else-if="active === 'lending'" />
          <DripDropz v-else-if="active === 'drip'" />
          <GeroDrops v-else-if="active === 'drops'" />
        </template>
      </v-col>
    </v-row>
    <!-- The staking page's own dialogs: the first explains a withdrawal that Cardano refuses for lack of a vote delegate. -->
    <WithdrawGateDialog :is-open="withdrawalBlocked" @close="closeWithdrawalDialog()" />
    <WithdrawalDialog
      :is-open="withdrawalDialog && !withdrawalBlocked"
      :tx="txData ?? undefined"
      :compensation-info="compensationInfo"
      :skip-compensation="skipCompensation"
      @update:skip-compensation="skipCompensation = $event"
      @close="closeWithdrawalDialog()"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import RealFi from '@/modules/realfi/RealFi.vue';
import FluidLending from '@/modules/fluidLending/FluidLending.vue';
import DripDropz from '@/modules/dripdropz/DripDropz.vue';
import GeroDrops from '@/modules/drops/GeroDrops.vue';
import WithdrawGateDialog from '@/modules/governance/dialogs/WithdrawGateDialog.vue';
import WithdrawalDialog from '@/modules/staking/dialogs/WithdrawalDialog.vue';
import { useWithdrawal } from '@/shared/composables/useWithdrawal';
import { walletStore } from '@/stores/walletStore';
import EarnBackButton from './EarnBackButton.vue';
import EarnHub from './EarnHub.vue';
import { dripDropzAvailable, fluidLendingAvailable, geroDropsAvailable, realFiAvailable } from './earnAvailability';
import type { EarnTab } from './earnProducts';

defineOptions({ name: 'EarnPage' });

const route = useRoute();
const router = useRouter();

const tabs = computed<EarnTab[]>(() => {
  const w = walletStore.loggedWallet;
  const list: EarnTab[] = [];
  if (realFiAvailable(w?.chain, w?.network)) list.push('realfi');
  if (fluidLendingAvailable(w?.chain, w?.network)) list.push('lending');
  if (dripDropzAvailable(w?.chain, w?.network)) list.push('drip');
  if (geroDropsAvailable(w?.chain, w?.network)) list.push('drops');
  return list;
});

/** `?tab=realfi|lending|drip|drops` opens that screen; no tab, or one this wallet cannot reach, shows the hub. */
const active = computed<EarnTab | undefined>(() => {
  const asked = route.query['tab'];
  return tabs.value.find((t) => t === asked);
});

const { txData, withdrawalDialog, withdrawalBlocked, skipCompensation, compensationInfo, withdraw, closeWithdrawalDialog } = useWithdrawal();
const withdrawing = ref(false);
async function startWithdrawal(): Promise<void> {
  if (withdrawing.value) return;
  withdrawing.value = true;
  try {
    await withdraw();
  } finally {
    withdrawing.value = false;
  }
}

function select(tab: EarnTab): void {
  void router.replace({ query: { ...route.query, tab } });
}

function back(): void {
  const { tab: _tab, ...rest } = route.query;
  void router.replace({ query: rest });
}
</script>

<style lang="scss" scoped>
.earn-page {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
}
</style>
