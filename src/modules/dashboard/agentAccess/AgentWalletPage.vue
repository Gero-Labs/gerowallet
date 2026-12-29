<template>
  <AgentDashboard v-if="active && allowed" :key="walletStore.loggedWallet.id" />
</template>

<script setup lang="ts">
import { computed, onActivated, onDeactivated, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import networks from '@/utils/networks';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { walletStore } from '@/stores/walletStore';
import AgentDashboard from './AgentDashboard.vue';

// RouteContent caches pages. Unmount the contents, including the one-time pairing code,
// any open dialogs and the poller, on navigation, lock or a change of wallet.
const router = useRouter();
const active = ref(true);
const allowed = computed(
  () =>
    featureFlagsStore.isAgentAccessEnabled() === true &&
    networks.resolveAgentAccessChain(walletStore.loggedWallet?.chain ?? '') &&
    !walletStore.isLocked
);
onActivated(() => {
  active.value = true;
});
onDeactivated(() => {
  active.value = false;
});
watch(
  [active, allowed],
  () => {
    if (active.value && !allowed.value && router.currentRoute.value.name === 'agentWallet') {
      void router.replace('/');
    }
  },
  { immediate: true }
);
</script>
