import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import type { LiquidityPool, OrderBook } from '@/api/market-api';

const api = vi.hoisted(() => ({ getPoolsByToken: vi.fn(), getOrderBook: vi.fn(), getSimulatedOrderBook: vi.fn() }));
vi.mock('@/api/market-api', () => ({ default: api }));

import { ORDER_BOOK_LEVELS, fetchPoolBook, hasLevels, sortPoolsByTvl, useTokenOrderBook } from './useTokenOrderBook';

const pool = (poolId: string, tvlAda: number, dex = 'MINSWAP_V2'): LiquidityPool => ({
  poolId, dex, tvlAda, tokenAPolicyId: '', tokenAAssetName: '', tokenAReserve: 0, tokenBPolicyId: 'p', tokenBAssetName: 'n',
  tokenBReserve: 0, price: 1, feePercent: 0.3, updatedAt: '',
});
const book = (poolId: string, levels: number): OrderBook => ({
  poolId, dex: 'MINSWAP_V2', tokenA: '', tokenB: '', currentPrice: 1, tvlAda: 1,
  bids: Array.from({ length: levels }, (_, i) => ({ price: 1 - i / 100, size: 1e6, depthPercent: 1 })),
  asks: [],
});

beforeEach(() => { Object.values(api).forEach(fn => fn.mockReset()); });

describe('pool order and book choice', () => {
  it('orders pools by TVL, largest first, without touching the input', () => {
    const pools = [pool('a', 10), pool('b', 500), pool('c', 0)];
    expect(sortPoolsByTvl(pools).map(p => p.poolId)).toEqual(['b', 'a', 'c']);
    expect(pools.map(p => p.poolId)).toEqual(['a', 'b', 'c']);
  });

  it('defaults to the real limit-order book when the pool has resting orders', async () => {
    api.getOrderBook.mockResolvedValue(book('p1', 3));
    const result = await fetchPoolBook('p1', null);
    expect(result.source).toBe('real');
    expect(result.book?.bids).toHaveLength(3);
    expect(api.getSimulatedOrderBook).not.toHaveBeenCalled();
    // Crossed and outlier orders stay filtered: no options object is sent.
    expect(api.getOrderBook).toHaveBeenCalledWith('p1', ORDER_BOOK_LEVELS);
  });

  it('falls back to the simulated AMM book when the pool has no resting orders, or the real one fails', async () => {
    api.getOrderBook.mockResolvedValueOnce(book('p1', 0)).mockRejectedValueOnce(new Error('500'));
    api.getSimulatedOrderBook.mockResolvedValue(book('p1', 5));
    expect((await fetchPoolBook('p1', null)).source).toBe('simulated');
    expect((await fetchPoolBook('p1', null)).source).toBe('simulated');
    expect(api.getSimulatedOrderBook).toHaveBeenCalledTimes(2);
  });

  it('keeps a source the user picked, even when that book is empty', async () => {
    api.getOrderBook.mockResolvedValue(book('p1', 0));
    const result = await fetchPoolBook('p1', 'real');
    expect(result).toEqual({ source: 'real', book: null });
    expect(api.getSimulatedOrderBook).not.toHaveBeenCalled();
    expect(hasLevels(null)).toBe(false);
  });
});

describe('useTokenOrderBook', () => {
  afterEach(() => { vi.useRealTimers(); });

  function host() {
    let state!: ReturnType<typeof useTokenOrderBook>;
    const wrapper = mount(defineComponent({
      setup() {
        state = useTokenOrderBook(ref('p'.repeat(56)), ref('4e'));
        return () => null;
      },
    }));
    return { wrapper, state: () => state };
  }

  it('opens on the largest pool and lets the picker switch pools for the chart and table alike', async () => {
    api.getPoolsByToken.mockResolvedValue([pool('small', 10), pool('big', 900, 'SUNDAESWAP_V3')]);
    api.getOrderBook.mockImplementation(async (poolId: string) => book(poolId, poolId === 'big' ? 2 : 0));
    api.getSimulatedOrderBook.mockImplementation(async (poolId: string) => book(poolId, 4));
    const { wrapper, state } = host();
    await flushPromises();

    expect(state().pools.value.map(p => p.poolId)).toEqual(['big', 'small']);
    expect(state().selectedPoolId.value).toBe('big');
    expect(state().source.value).toBe('real');

    state().selectPool('small');
    await flushPromises();
    expect(state().selectedPool.value?.poolId).toBe('small');
    expect(state().source.value).toBe('simulated');
    expect(state().orderBook.value?.poolId).toBe('small');

    state().setSource('real');
    await flushPromises();
    expect(state().source.value).toBe('real');
    expect(state().orderBook.value).toBeNull();
    wrapper.unmount();
  });

  it('refreshes the shared book every 30 s while mounted, and stops on unmount', async () => {
    vi.useFakeTimers();
    api.getPoolsByToken.mockResolvedValue([pool('big', 900)]);
    api.getOrderBook.mockResolvedValue(book('big', 1));
    const { wrapper } = host();
    await flushPromises();
    expect(api.getOrderBook).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(api.getOrderBook).toHaveBeenCalledTimes(2);
    wrapper.unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.getOrderBook).toHaveBeenCalledTimes(2);
  });
});
