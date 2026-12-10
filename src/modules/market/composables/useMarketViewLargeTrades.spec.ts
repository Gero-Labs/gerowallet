// The Large trades view: trades of at least the chosen size, newest first, even when the server
// ignored minAda or sent them in another order.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import type { DexSwap } from '@/api/market-terminal-api';

const getRecentSwaps = vi.hoisted(() => vi.fn());
vi.mock('@/api/market-terminal-api', () => ({ default: { getRecentSwaps } }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return { walletStore: reactive({ loggedWallet: { chain: 'Cardano', network: 'Mainnet' }, config: {} }) };
});
vi.mock('@/modules/market/composables/useMarketData', async () => {
  const { ref } = await import('vue');
  return { marketTokensRef: ref([]) };
});
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (v: number) => v, getCurrencySymbol: () => '$' }),
}));

import { walletStore } from '@/stores/walletStore';
import {
  DEFAULT_LARGE_TRADE_THRESHOLD, LARGE_TRADE_THRESHOLDS, filterLargeTrades, useMarketViewLargeTrades,
} from './useMarketViewLargeTrades';

let nextId = 1;
const swap = (volumeAda: number | null, blockTime: number, extra: Partial<DexSwap> = {}): DexSwap => ({
  id: nextId++, txHash: 'aa'.repeat(32), assetId: 'cd'.repeat(28), dex: 'MINSWAP_V2', type: 'BUY',
  priceAda: 1, volumeAda, slot: 1, blockTime, aggregator: null, splitSwap: false, status: 'SUCCESS',
  ownerPkh: null, arbitrage: false, priceBasis: null, offerAssetId: null, requestAssetId: null,
  offerAmount: null, requestAmount: null, offerTicker: null, requestTicker: null, offerDecimals: null,
  requestDecimals: null, ...extra,
});

describe('filterLargeTrades', () => {
  it('keeps only trades at or above the threshold, newest first', () => {
    const rows = filterLargeTrades([swap(999, 3), swap(1_000, 1), swap(25_000, 2), swap(null, 9)], 1_000);
    expect(rows.map(r => r.volumeAda)).toEqual([25_000, 1_000]);
  });

  it('drops a row sent twice', () => {
    const one = swap(5_000, 1);
    expect(filterLargeTrades([one, { ...one }], 1_000)).toHaveLength(1);
  });

  it('offers 1k, 10k and 50k ADA, 10k by default', () => {
    expect(LARGE_TRADE_THRESHOLDS).toEqual([1_000, 10_000, 50_000]);
    expect(DEFAULT_LARGE_TRADE_THRESHOLD).toBe(10_000);
  });
});

describe('useMarketViewLargeTrades', () => {
  beforeEach(() => {
    getRecentSwaps.mockReset();
    walletStore.loggedWallet = { chain: 'Cardano', network: 'Mainnet' } as never;
  });

  it('asks with the threshold and filters what comes back', async () => {
    getRecentSwaps.mockResolvedValue({ state: 'ready', data: [swap(500, 1), swap(12_000, 2)] });
    const view = effectScope().run(() => useMarketViewLargeTrades())!;
    await vi.waitFor(() => expect(view.trades.value).toHaveLength(1));
    expect(getRecentSwaps).toHaveBeenCalledWith({ minAda: 10_000, limit: 100 });

    view.minAda.value = 50_000;
    await vi.waitFor(() => expect(getRecentSwaps).toHaveBeenLastCalledWith({ minAda: 50_000, limit: 100 }));
    await vi.waitFor(() => expect(view.loading.value).toBe(false));
    expect(view.trades.value).toHaveLength(0);
  });

  it('asks nothing for a Bitcoin wallet', async () => {
    walletStore.loggedWallet = { chain: 'Bitcoin', network: 'Mainnet' } as never;
    effectScope().run(() => useMarketViewLargeTrades());
    await Promise.resolve();
    expect(getRecentSwaps).not.toHaveBeenCalled();
  });
});
