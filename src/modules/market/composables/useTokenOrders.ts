import { computed, ref, watch, type Ref } from 'vue';
import terminalApi, { type DexOrder } from '@/api/market-terminal-api';
import { ownerPaymentKeyHash } from '@/modules/market/utils/ownerPaymentKeyHash';
import { assetUnit, orderKey, sortOrders } from '@/modules/market/utils/dexOrders';
import { isTokenRouteUnavailable, markTokenRouteUnavailable } from '@/modules/market/composables/useTokenRouteAvailability';

/** Orders asked for per read (the route's maximum page size). */
export const OWNER_ORDERS_PAGE_SIZE = 100;

/** 'noKey': the logged wallet has no payment key the order index knows (not a Cardano mainnet wallet). */
export type OrdersState = 'loading' | 'ready' | 'unavailable' | 'failed' | 'noKey';

/** policy id + hex name of an order side; ADA (empty policy and name) is 'lovelace'. */
export const orderSideUnit = assetUnit;

/** The orders that offer or request this token. */
export function ordersForToken(orders: readonly DexOrder[], unit: string): DexOrder[] {
  return orders.filter(order =>
    orderSideUnit(order.offerPolicyId, order.offerAssetName) === unit
    || orderSideUnit(order.requestPolicyId, order.requestAssetName) === unit);
}

/** Open orders first, then newest first. Does not mutate. */
export { sortOrders };

/** One list from several pages, each order (tx hash + output index) once. */
export function mergeOrders(...pages: readonly (readonly DexOrder[])[]): DexOrder[] {
  const seen = new Map<string, DexOrder>();
  for (const page of pages) {
    for (const order of page) {
      const key = orderKey(order);
      if (!seen.has(key)) seen.set(key, order);
    }
  }
  return [...seen.values()];
}

/** The logged wallet's payment key hash (Cardano mainnet only): one helper, shared with the Orders view. */
export { ownerPaymentKeyHash };

/** The logged wallet's DEX orders for one token, read-only, for the drawer's Orders tab. */
export function useTokenOrders(unit: Ref<string>) {
  const orders = ref<DexOrder[]>([]);
  const state = ref<OrdersState>('loading');
  let requestId = 0;

  async function load() {
    const id = ++requestId;
    if (!unit.value || unit.value === 'lovelace') { orders.value = []; state.value = 'unavailable'; return; }
    if (isTokenRouteUnavailable('ownerOrders')) { orders.value = []; state.value = 'unavailable'; return; }
    const pkh = ownerPaymentKeyHash();
    if (!pkh) { orders.value = []; state.value = 'noKey'; return; }
    if (state.value !== 'ready') state.value = 'loading';
    try {
      // Open orders on their own as well: the newest page alone could push an old open order out.
      const [open, recent] = await Promise.all([
        terminalApi.getOwnerOrders(pkh, { status: 'OPEN', size: OWNER_ORDERS_PAGE_SIZE }),
        terminalApi.getOwnerOrders(pkh, { size: OWNER_ORDERS_PAGE_SIZE }),
      ]);
      if (id !== requestId) return;
      if (open.state === 'unavailable' || recent.state === 'unavailable') {
        markTokenRouteUnavailable('ownerOrders');
        orders.value = [];
        state.value = 'unavailable';
        return;
      }
      orders.value = sortOrders(ordersForToken(mergeOrders(open.data.orders ?? [], recent.data.orders ?? []), unit.value));
      state.value = 'ready';
    } catch (err) {
      if (id !== requestId) return;
      console.warn('useTokenOrders: failed to load orders', err instanceof Error ? err.message : 'unknown error');
      // A failed refresh keeps the list it had; a failed first read hides the tab.
      if (state.value !== 'ready') state.value = 'failed';
    }
  }

  const tabVisible = computed(() => state.value === 'ready');

  watch(unit, () => { state.value = 'loading'; orders.value = []; void load(); }, { immediate: true });

  return { orders, state, tabVisible, reload: load };
}
