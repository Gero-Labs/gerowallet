<template>
  <GerovaultCreate :key="entry" @entry="state = $event" @restart="restart()" />
</template>

<script setup lang="ts">
import { onActivated, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { walletStore } from '@/stores/walletStore';
import { GEROVAULT_CREATE_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { restartsCreate, setupQuery, successorQuery, type CreateEntryState } from '@/modules/gerovault/create/createEntry';
import GerovaultCreate from './GerovaultCreate.vue';
import { trackUsage } from '@/services/usageCounters/trackUsage';

defineOptions({ name: 'GerovaultCreatePage' });
// A route page in the router's <keep-alive>: every visit is an activation, the first one included.
onActivated(() => trackUsage({ type: 'feature_open', subject: 'vault_create' }));

/**
 * The Create route's component. It stays in the router's `<keep-alive>`; the page inside it is
 * rebuilt (a new `key`) on an entry `restartsCreate` says must not show the old one.
 */
const route = useRoute();
const router = useRouter();
const entry = ref(0);
let walletId = walletStore.loggedWallet?.id;
const successorOf = (query: Record<string, unknown>) => successorQuery(query);
const state = shallowRef<CreateEntryState>({ setupId: setupQuery(route.query['setup']), saved: false, ...(successorOf(route.query) ? { successor: successorOf(route.query) } : {}) });

// Watchers of a kept-alive page keep running while it is away, so this sees every entry,
// and a change of `?setup=` (or of a change of owners, GV-110) while the page is open.
watch(
  () => (route.name === GEROVAULT_CREATE_ROUTE ? `${setupQuery(route.query['setup']) ?? ''}#${successorOf(route.query) ?? ''}` : null),
  query => {
    if (query === null) return;
    const [setupId, successor] = query.split('#');
    const next = { setupId: setupId || undefined, walletId: walletStore.loggedWallet?.id, ...(successor ? { successor } : {}) };
    if (!restartsCreate({ ...state.value, walletId }, next)) return;
    walletId = next.walletId;
    state.value = { setupId: next.setupId, saved: false, ...(next.successor ? { successor: next.successor } : {}) };
    entry.value += 1;
  },
);

/**
 * Start the vault again after a refused save (its index was taken meanwhile): a new page, which
 * asks for a new index. Never the same invitation setup again, which holds the old one.
 */
async function restart(): Promise<void> {
  const before = entry.value;
  // The address first: a page built while it still names the setup would resume that setup.
  // A change of owners (GV-110) stays one: its own query is kept, only the setup goes.
  if (route.query['setup'] !== undefined) {
    const { setup: _setup, ...rest } = route.query;
    await router.replace({ name: GEROVAULT_CREATE_ROUTE, query: successorOf(rest) ? rest : {} });
  }
  if (entry.value !== before) return;
  state.value = { setupId: undefined, saved: false, ...(state.value.successor ? { successor: state.value.successor } : {}) };
  entry.value += 1;
}
</script>
