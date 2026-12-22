<template>
  <div class="d-flex flex-wrap flex-grow-1">
    <v-row no-gutters>
      <v-col cols="12" class="earn-page">
        <!-- Earn opens on the hub; a product screen opens from its card (`?tab=`) and goes back to it. -->
        <EarnHub v-if="!active" @open="select" />
        <template v-else>
          <div>
            <GButton tier="tertiary" compact data-test="earn-back" @click="back()">
              <v-icon size="small" start aria-hidden="true">mdi-arrow-left</v-icon>
              {{ $t('earn.hub.back') }}
            </GButton>
          </div>
          <RealFi v-if="active === 'realfi'" />
          <FluidLending v-else-if="active === 'lending'" />
          <DripDropz v-else-if="active === 'drip'" />
          <GeroDrops v-else-if="active === 'drops'" />
        </template>
      </v-col>
    </v-row>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import RealFi from '@/modules/realfi/RealFi.vue';
import FluidLending from '@/modules/fluidLending/FluidLending.vue';
import DripDropz from '@/modules/dripdropz/DripDropz.vue';
import GeroDrops from '@/modules/drops/GeroDrops.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { walletStore } from '@/stores/walletStore';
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
