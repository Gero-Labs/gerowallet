import { ref, watch, type Ref } from 'vue';
import type { LocationQuery } from 'vue-router';

/**
 * Reject from the bell (GV-30): `?decide=reject` on a request's route opens its rejection reasons
 * over the sheet, once Reject is offered there anyway. The query is taken off the route as soon as
 * it is read, so a reload does not reopen the reasons, and the bell's next Reject (the same path
 * with the query again) is a new navigation even while this sheet stays open.
 */
export function useDecideQuery(
  route: { readonly query: LocationQuery },
  replaceQuery: (query: LocationQuery) => unknown,
  canReject: Ref<boolean>,
  open: () => void,
): void {
  const asked = ref(false);
  watch(() => route.query['decide'], (decide) => {
    if (decide !== 'reject') return;
    asked.value = true;
    const { decide: _decide, ...rest } = route.query;
    void Promise.resolve(replaceQuery(rest)).catch(() => undefined);
  }, { immediate: true });
  watch([canReject, asked], ([can, wanted]) => {
    if (!can || !wanted) return;
    asked.value = false;
    open();
  }, { immediate: true });
}
