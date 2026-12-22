<template>
  <DeveloperWorkspace v-if="active && allowed" :key="session" />
</template>
<script setup lang="ts">
import { computed, onActivated, onDeactivated, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Blockchain } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import DeveloperWorkspace from './DeveloperWorkspace.vue';

// The router caches pages. Discard the entire workspace, including file reads,
// reviews and signed exports, on navigation, lock or account/network changes,
// and when the flag is turned off while the page is open.
const active = ref(true);
const router = useRouter();
const allowed = computed(() => walletStore.loggedWallet?.chain === Blockchain.CARDANO && !walletStore.isLocked &&
  featureFlagsStore.isDeveloperToolsEnabled());
const session = computed(() => JSON.stringify([walletStore.loggedWallet?.id, walletStore.loggedWallet?.network,
  walletStore.loggedWallet?.baseAddress, walletStore.loggedWallet?.webAuthnCredentialId]));
onActivated(() => { active.value = true; });
onDeactivated(() => { active.value = false; });
// From the first render on: the guard can let the route through and the flag go off before this
// page mounts, and then no change would ever reach the watcher and the page would stay blank.
watch([active, allowed], () => {
  if (active.value && !allowed.value && !walletStore.isLocked && router.currentRoute.value.name === 'devTools') {
    void router.replace('/');
  }
}, { immediate: true });
</script>
