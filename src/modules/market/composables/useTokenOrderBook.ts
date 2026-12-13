import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import marketApi, { type LiquidityPool, type OrderBook } from '@/api/market-api';

/** 'real': resting limit orders of the pool; 'simulated': the AMM curve as a book. */
export type BookSource = 'real' | 'simulated';

/** Levels per side asked for. The table shows 15 of them, the depth chart all. */
export const ORDER_BOOK_LEVELS = 20;
export const ORDER_BOOK_REFRESH_MS = 30_000;

type BookApi = Pick<typeof marketApi, 'getOrderBook' | 'getSimulatedOrderBook'>;

/** The token's pools, largest TVL first (a pool without a TVL last). Does not mutate. */
export function sortPoolsByTvl(pools: readonly LiquidityPool[]): LiquidityPool[] {
  return [...pools].sort((a, b) => (b.tvlAda || 0) - (a.tvlAda || 0));
}

export function hasLevels(book: OrderBook | null | undefined): book is OrderBook {
  return !!book && (!!book.bids?.length || !!book.asks?.length);
}

/**
 * The book to show for a pool. With a source the user picked, that one. Otherwise the real
 * limit-order book whenever it has resting orders, else the simulated AMM book; a real book that
 * fails to load also falls back. Crossed and outlier orders stay filtered out (the server's
 * default): with them on, live data shows bids at absurd prices. book is null when the chosen
 * source has no level on either side.
 */
export async function fetchPoolBook(
  poolId: string,
  chosen: BookSource | null,
  api: BookApi = marketApi,
): Promise<{ source: BookSource; book: OrderBook | null }> {
  if (chosen === 'simulated') {
    const book = await api.getSimulatedOrderBook(poolId, ORDER_BOOK_LEVELS);
    return { source: 'simulated', book: hasLevels(book) ? book : null };
  }
  if (chosen === 'real') {
    const book = await api.getOrderBook(poolId, ORDER_BOOK_LEVELS);
    return { source: 'real', book: hasLevels(book) ? book : null };
  }
  let real: OrderBook | null = null;
  try {
    real = await api.getOrderBook(poolId, ORDER_BOOK_LEVELS);
  } catch {
    real = null;
  }
  if (hasLevels(real)) return { source: 'real', book: real };
  const simulated = await api.getSimulatedOrderBook(poolId, ORDER_BOOK_LEVELS);
  return { source: 'simulated', book: hasLevels(simulated) ? simulated : null };
}

/**
 * One order book for the drawer's Depth tab, shared by the depth chart and the table: the
 * token's pools by TVL, the chosen pool (the largest by default), and its book, refreshed every
 * 30 s while mounted.
 */
export function useTokenOrderBook(policyId: Ref<string>, assetName: Ref<string>) {
  const pools = ref<LiquidityPool[]>([]);
  const selectedPoolId = ref('');
  /** The source the user picked for the selected pool; null = automatic. */
  const chosenSource = ref<BookSource | null>(null);
  const source = ref<BookSource>('simulated');
  const orderBook = ref<OrderBook | null>(null);
  const loading = ref(false);
  const failed = ref(false);

  const selectedPool = computed(() => pools.value.find(p => p.poolId === selectedPoolId.value) ?? null);

  let requestId = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  async function loadBook(silent = false) {
    const id = ++requestId;
    const poolId = selectedPoolId.value;
    if (!poolId) { orderBook.value = null; loading.value = false; return; }
    if (!silent) loading.value = true;
    try {
      const result = await fetchPoolBook(poolId, chosenSource.value);
      if (id !== requestId) return;
      source.value = result.source;
      orderBook.value = result.book;
      failed.value = false;
    } catch (err) {
      if (id !== requestId) return;
      console.warn('useTokenOrderBook: failed to load the order book', err);
      orderBook.value = null;
      failed.value = true;
    } finally {
      if (id === requestId) loading.value = false;
    }
  }

  async function loadPools() {
    const id = ++requestId;
    pools.value = [];
    selectedPoolId.value = '';
    chosenSource.value = null;
    orderBook.value = null;
    failed.value = false;
    if (!policyId.value || !assetName.value) { loading.value = false; return; }
    loading.value = true;
    try {
      const list = sortPoolsByTvl(await marketApi.getPoolsByToken(policyId.value, assetName.value));
      if (id !== requestId) return;
      pools.value = list;
      selectedPoolId.value = list[0]?.poolId ?? '';
    } catch (err) {
      if (id !== requestId) return;
      console.warn('useTokenOrderBook: failed to load pools', err);
      failed.value = true;
      loading.value = false;
      return;
    }
    await loadBook();
  }

  function selectPool(poolId: string) {
    if (poolId === selectedPoolId.value) return;
    selectedPoolId.value = poolId;
    chosenSource.value = null;
    void loadBook();
  }

  function setSource(next: BookSource) {
    if (next === source.value && chosenSource.value === next) return;
    chosenSource.value = next;
    source.value = next;
    void loadBook();
  }

  function startRefresh() {
    stopRefresh();
    timer = setInterval(() => { void loadBook(true); }, ORDER_BOOK_REFRESH_MS);
  }

  function stopRefresh() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  watch([policyId, assetName], () => { void loadPools(); startRefresh(); });
  onMounted(() => { void loadPools(); startRefresh(); });
  onBeforeUnmount(() => { stopRefresh(); requestId++; });

  return { pools, selectedPoolId, selectedPool, source, orderBook, loading, failed, selectPool, setSource };
}
