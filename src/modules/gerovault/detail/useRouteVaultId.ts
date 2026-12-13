import { ref, watch, type Ref } from 'vue';
import { useRoute } from 'vue-router';

/**
 * The vault id of the route a vault page was opened on. The pages are kept alive and
 * `useRoute()` is the global route, so once the user leaves, the route has no vault id. The id
 * keeps its last value instead of turning empty: an empty id made every tab link throw
 * "Missing required param" and woke the watchers that load a vault.
 */
export function useRouteVaultId(): Readonly<Ref<string>> {
  const route = useRoute();
  const id = ref(paramOf(route.params['vaultId']));
  watch(() => route.params['vaultId'], (next) => {
    const value = paramOf(next);
    if (value) id.value = value;
  });
  return id;
}

function paramOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
