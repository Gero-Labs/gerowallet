<template>
  <GerovaultCreate :key="entry" @entry="state = $event" />
</template>

<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { walletStore } from '@/stores/walletStore';
import { GEROVAULT_CREATE_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { restartsCreate, setupQuery, type CreateEntryState } from '@/modules/gerovault/create/createEntry';
import GerovaultCreate from './GerovaultCreate.vue';

defineOptions({ name: 'GerovaultCreatePage' });

/**
 * The Create route's component. It stays in the router's `<keep-alive>`; the page inside it is
 * rebuilt (a new `key`) on an entry `restartsCreate` says must not show the old one.
 */
const route = useRoute();
const entry = ref(0);
let walletId = walletStore.loggedWallet?.id;
const state = shallowRef<CreateEntryState>({ setupId: setupQuery(route.query['setup']), saved: false });

// Watchers of a kept-alive page keep running while it is away, so this sees every entry,
// and a change of `?setup=` while the page is open.
watch(
  () => (route.name === GEROVAULT_CREATE_ROUTE ? setupQuery(route.query['setup']) ?? '' : null),
  query => {
    if (query === null) return;
    const next = { setupId: query || undefined, walletId: walletStore.loggedWallet?.id };
    if (!restartsCreate({ ...state.value, walletId }, next)) return;
    walletId = next.walletId;
    state.value = { setupId: next.setupId, saved: false };
    entry.value += 1;
  },
);
</script>
