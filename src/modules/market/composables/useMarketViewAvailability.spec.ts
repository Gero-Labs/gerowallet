// Which market views the dashboard card offers. A route answering "unavailable" (403/404/405/501)
// hides its view; a real failure shows it (the view renders its own error); each is asked once a
// page session, with one row, and never off Cardano mainnet.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, type EffectScope } from 'vue';

const PKH = 'ab'.repeat(28);
const api = vi.hoisted(() => ({ getOwnerOrders: vi.fn(), getPoolStats: vi.fn(), getRecentSwaps: vi.fn() }));
const getWalletHoldings = vi.hoisted(() => vi.fn());
vi.mock('@/api/market-terminal-api', () => ({ default: api, MARKET_UNAVAILABLE_STATUSES: [403, 404, 405, 501] }));
vi.mock('@/api/market-api', () => ({ default: { getWalletHoldings } }));
vi.mock('@/shared/utils/resolver', () => ({ resolvePaymentKeyHash: () => ({ toString: () => PKH }) }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return { walletStore: reactive({ loggedWallet: null as unknown, config: {} }) };
});
vi.mock('@/modules/market/composables/useMarketData', async () => {
  const { ref } = await import('vue');
  return { marketTokensRef: ref([]) };
});

import { walletStore } from '@/stores/walletStore';
import { resetMarketViewAvailability, useMarketViewAvailability } from './useMarketViewAvailability';
import { resetMarketViewLiquidity } from './useMarketViewLiquidity';

const ready = (data: unknown) => ({ state: 'ready', data });
const unavailable = { state: 'unavailable', status: 404 };
const mainnet = { chain: 'Cardano', network: 'Mainnet', baseAddress: 'addr1', stakeAddress: 'stake1u' };
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const scopes: EffectScope[] = [];
function mountViews() {
  const scope = effectScope();
  scopes.push(scope);
  return scope.run(() => useMarketViewAvailability())!;
}
afterEach(() => scopes.splice(0).forEach(scope => scope.stop()));

beforeEach(() => {
  resetMarketViewAvailability();
  resetMarketViewLiquidity();
  Object.values(api).forEach(fn => fn.mockReset());
  getWalletHoldings.mockReset();
  walletStore.loggedWallet = { ...mainnet } as never;
});

describe('useMarketViewAvailability', () => {
  it('asks each route for one row and shows what answers', async () => {
    api.getOwnerOrders.mockResolvedValue(ready({ orders: [] }));
    api.getPoolStats.mockResolvedValue(unavailable);
    api.getRecentSwaps.mockResolvedValue(ready([]));
    getWalletHoldings.mockResolvedValue({ lpPositions: [{ poolId: 'p' }], lpValueAda: 1 });

    const views = mountViews();
    expect(views.orders.value).toBe(false); // hidden until the probe answers
    await flush();

    expect(api.getOwnerOrders).toHaveBeenCalledWith(PKH, { page: 0, size: 1 });
    expect(api.getPoolStats).toHaveBeenCalledWith({ window: '24h', limit: 1 });
    expect(api.getRecentSwaps).toHaveBeenCalledWith({ minAda: 1_000, limit: 1 });
    expect(views.orders.value).toBe(true);
    expect(views.pools.value).toBe(false);
    expect(views.largeTrades.value).toBe(true);
    expect(views.liquidity.value).toBe(true);
  });

  it('shows a view whose probe failed (the view renders its own error)', async () => {
    api.getOwnerOrders.mockRejectedValue(new Error('500'));
    api.getPoolStats.mockResolvedValue(unavailable);
    api.getRecentSwaps.mockResolvedValue(unavailable);
    getWalletHoldings.mockResolvedValue({ lpPositions: [], lpValueAda: 0 });

    const views = mountViews();
    await flush();
    expect(views.orders.value).toBe(true);
    expect(views.liquidity.value).toBe(false); // ready, but nothing to show
  });

  it('asks once a page session, however many callers', async () => {
    api.getOwnerOrders.mockResolvedValue(ready({ orders: [] }));
    api.getPoolStats.mockResolvedValue(ready({ pools: [] }));
    api.getRecentSwaps.mockResolvedValue(ready([]));
    getWalletHoldings.mockResolvedValue({ lpPositions: [], lpValueAda: 0 });

    mountViews();
    await flush();
    const again = mountViews();
    await flush();
    expect(api.getPoolStats).toHaveBeenCalledTimes(1);
    expect(api.getOwnerOrders).toHaveBeenCalledTimes(1);
    expect(getWalletHoldings).toHaveBeenCalledTimes(1);
    expect(again.pools.value).toBe(true);
  });

  it('never probes off Cardano mainnet, and probes once the wallet switches to it', async () => {
    api.getOwnerOrders.mockResolvedValue(ready({ orders: [] }));
    api.getPoolStats.mockResolvedValue(ready({ pools: [] }));
    api.getRecentSwaps.mockResolvedValue(ready([]));
    getWalletHoldings.mockResolvedValue({ lpPositions: [], lpValueAda: 0 });
    walletStore.loggedWallet = { ...mainnet, network: 'Preprod' } as never;

    const views = mountViews();
    await flush();
    walletStore.loggedWallet = { chain: 'Bitcoin', network: 'Mainnet' } as never;
    await nextTick();
    await flush();
    expect(api.getPoolStats).not.toHaveBeenCalled();
    expect(api.getOwnerOrders).not.toHaveBeenCalled();
    expect(getWalletHoldings).not.toHaveBeenCalled();
    expect(views.pools.value).toBe(false);

    walletStore.loggedWallet = { ...mainnet } as never;
    await nextTick();
    await flush();
    expect(views.pools.value).toBe(true);
  });
});
