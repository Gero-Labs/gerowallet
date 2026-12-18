<template>
  <div class="d-flex flex-wrap flex-grow-1">
    <v-row no-gutters>
      <v-col cols="12" class="earn-page">
        <!-- One Earn page for every yield product; tabs only when the wallet can reach more than one. -->
        <div v-if="tabs.length > 1" class="earn-tabs" role="tablist" :aria-label="$t('earn.tabsLabel')">
          <button
            v-for="t in tabs"
            :key="t"
            type="button"
            role="tab"
            class="t-body-sm earn-tabs__tab"
            :class="{ 'earn-tabs__tab--on': active === t }"
            :aria-selected="active === t"
            :data-test="`earn-tab-${t}`"
            @click="select(t)"
          >{{ $t(`earn.tab.${t}`) }}</button>
        </div>

        <RealFi v-if="active === 'realfi'" />
        <FluidLending v-else-if="active === 'lending'" />
      </v-col>
    </v-row>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import RealFi from '@/modules/realfi/RealFi.vue';
import FluidLending from '@/modules/fluidLending/FluidLending.vue';
import { walletStore } from '@/stores/walletStore';
import { fluidLendingAvailable, realFiAvailable } from './earnAvailability';

type EarnTab = 'realfi' | 'lending';

defineOptions({ name: 'EarnPage' });

const route = useRoute();
const router = useRouter();

const tabs = computed<EarnTab[]>(() => {
  const w = walletStore.loggedWallet;
  const list: EarnTab[] = [];
  if (realFiAvailable(w?.chain, w?.network)) list.push('realfi');
  if (fluidLendingAvailable(w?.chain, w?.network)) list.push('lending');
  return list;
});

/** `?tab=lending` deep-links the tab; an unknown or unavailable one falls back to the first. */
const active = computed<EarnTab | undefined>(() => {
  const asked = route.query['tab'];
  const found = tabs.value.find((t) => t === asked);
  return found ?? tabs.value[0];
});

function select(tab: EarnTab): void {
  void router.replace({ query: { ...route.query, tab } });
}
</script>

<style lang="scss" scoped>
.earn-page {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
}
/* A control, so a solid fill (no glass), as History's view switch. */
.earn-tabs {
  display: inline-flex;
  align-self: flex-start;
  gap: 2px;
  padding: var(--g-s-1);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-raised);
}
.earn-tabs__tab {
  padding: var(--g-s-1) var(--g-s-4);
  border: 0;
  border-radius: var(--g-r-chip);
  background: transparent;
  color: var(--g-text-2);
  cursor: pointer;
}
.earn-tabs__tab--on {
  background: color-mix(in srgb, var(--g-accent) 14%, transparent);
  color: var(--g-accent);
}
</style>
