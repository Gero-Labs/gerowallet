/**
 * The logged wallet's DEX orders (GET /api/dex/orders/owner/{pkh}), read-only: open orders first,
 * then the recent filled and cancelled ones, newest first.
 *
 * The owner key hash is the one the Swap page's widget queries orders with (GeroSwapEmbed
 * resolveOwnerPkh: the payment key hash of the wallet's base address). Nothing here derives keys,
 * and neither the address nor the hash is logged.
 *
 * Two reads per page: the open orders (status OPEN, one large page, pinned on top of every page)
 * and one page of the whole history (no status). Until the proxy forwards `status` and `page`, it
 * may ignore them: the open read is then filtered here, an open order found in the history page
 * joins the open section, and a page the server did not honour (its answer names another page)
 * turns the pagination off instead of repeating the first page.
 */
import { computed, ref, watch } from 'vue';
import terminalApi, { type DexOrder, type DexOrderPage } from '@/api/market-terminal-api';
import { walletStore } from '@/stores/walletStore';
import { resolvePaymentKeyHash } from '@/shared/utils/resolver';
import { ADA_DECIMALS, isAdaUnit, isMarketViewWallet, unitOf, type TokenLabel } from './useMarketViewTokens';

export const ORDERS_PAGE_SIZE = 25;
/** Open orders read in one go (the route's maximum page size). */
export const OPEN_ORDERS_LIMIT = 100;

export function orderKey(order: Pick<DexOrder, 'txHash' | 'outputIndex'>): string {
  return `${order.txHash}#${order.outputIndex}`;
}

/** Open first; inside each group newest first. Returns a copy. */
export function sortOrders(orders: readonly DexOrder[]): DexOrder[] {
  return [...orders].sort((a, b) => {
    const openA = a.status === 'OPEN' ? 0 : 1;
    const openB = b.status === 'OPEN' ? 0 : 1;
    if (openA !== openB) return openA - openB;
    return (b.blockTime || 0) - (a.blockTime || 0);
  });
}

/**
 * The rows of one page: every open order (from the open read, plus any the history page holds),
 * then the history page's closed orders. Deduplicated by output reference.
 */
export function mergeOrders(openRead: readonly DexOrder[], historyPage: readonly DexOrder[]): DexOrder[] {
  const seen = new Set<string>();
  const rows: DexOrder[] = [];
  const add = (order: DexOrder) => {
    const key = orderKey(order);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push(order);
  };
  openRead.filter(o => o.status === 'OPEN').forEach(add);
  historyPage.forEach(add);
  return sortOrders(rows);
}

/** False when the server answered another page than the one asked (it ignores `page`). */
export function pageHonoured(requested: number, answer: Pick<DexOrderPage, 'page'>): boolean {
  return Number(answer.page) === requested;
}

export function offerUnit(order: DexOrder): string {
  return unitOf(order.offerPolicyId, order.offerAssetName);
}
export function requestUnit(order: DexOrder): string {
  return unitOf(order.requestPolicyId, order.requestAssetName);
}

/** The token a row opens: the side that is not ADA (the asked-for token on a token/token order). */
export function orderTokenUnit(order: DexOrder): string {
  const request = requestUnit(order);
  const offer = offerUnit(order);
  if (!isAdaUnit(request)) return request;
  return offer;
}

/**
 * ADA per whole token, worked out from the order's own amounts (for a limit order that is its
 * limit price; for a market order the price with its slippage). Null for a token/token order or
 * when the token's decimals are unknown.
 */
export function orderPriceAda(order: DexOrder, offer: TokenLabel, request: TokenLabel): number | null {
  const offerIsAda = isAdaUnit(offer.unit);
  const requestIsAda = isAdaUnit(request.unit);
  if (offerIsAda === requestIsAda) return null;
  const adaRaw = offerIsAda ? order.offerAmount : order.requestAmount;
  const tokenRaw = offerIsAda ? order.requestAmount : order.offerAmount;
  const tokenDecimals = offerIsAda ? request.decimals : offer.decimals;
  if (tokenDecimals == null || !(tokenRaw > 0) || !(adaRaw > 0)) return null;
  return (adaRaw / Math.pow(10, ADA_DECIMALS)) / (tokenRaw / Math.pow(10, tokenDecimals));
}

/** The payment key hash the Swap page's widget reads orders with, or '' (never throws). */
export function ownerKeyHash(): string {
  const address = walletStore.loggedWallet?.baseAddress;
  if (!address) return '';
  try {
    return resolvePaymentKeyHash(address).toString();
  } catch {
    return '';
  }
}

export function useMarketViewOrders() {
  const orders = ref<DexOrder[]>([]);
  const loading = ref(false);
  const failed = ref(false);
  const unavailable = ref(false);
  const page = ref(0);
  const totalPages = ref(1);
  const pagingSupported = ref(true);
  let seq = 0;

  const owner = computed(() => (isMarketViewWallet() ? ownerKeyHash() : ''));

  async function load(target = page.value) {
    const pkh = owner.value;
    const mine = ++seq;
    if (!pkh) {
      orders.value = [];
      totalPages.value = 1;
      return;
    }
    loading.value = true;
    failed.value = false;
    try {
      const [open, history] = await Promise.all([
        terminalApi.getOwnerOrders(pkh, { status: 'OPEN', page: 0, size: OPEN_ORDERS_LIMIT }),
        terminalApi.getOwnerOrders(pkh, { page: target, size: ORDERS_PAGE_SIZE }),
      ]);
      if (mine !== seq) return;
      if (open.state === 'unavailable' || history.state === 'unavailable') {
        unavailable.value = true;
        orders.value = [];
        return;
      }
      unavailable.value = false;
      const honoured = pageHonoured(target, history.data);
      if (!honoured) pagingSupported.value = false;
      page.value = honoured ? target : 0;
      totalPages.value = pagingSupported.value ? Math.max(1, Number(history.data.totalPages) || 1) : 1;
      orders.value = mergeOrders(open.data.orders || [], history.data.orders || []);
    } catch {
      if (mine === seq) failed.value = true;
    } finally {
      if (mine === seq) loading.value = false;
    }
  }

  watch(owner, () => {
    page.value = 0;
    pagingSupported.value = true;
    void load(0);
  }, { immediate: true });

  return {
    orders,
    loading,
    failed,
    unavailable,
    page,
    totalPages,
    hasOwner: computed(() => !!owner.value),
    load,
  };
}
