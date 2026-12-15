import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getRsi: vi.fn(),
  getFlows: vi.fn(),
  getCurrencyRate: vi.fn(),
  getRecentSwaps: vi.fn(),
}));
const wallet = vi.hoisted(() => ({ loggedWallet: { chain: 'Cardano', network: 'Mainnet' } as { chain: string; network: string } | null }));

vi.mock('@/api/market-terminal-api', () => ({ default: api }));
vi.mock('@/stores/walletStore', () => ({ walletStore: wallet }));

import {
  EXTRAS_MIN_INTERVAL_MS,
  FLOWS_LIMIT,
  LARGEST_TRADE_MIN_ADA,
  currencyRateOrNull,
  flowOf,
  refreshMarketTableExtras,
  resetMarketTableExtras,
  rsiOf,
  useMarketTableData,
} from './useMarketTableData';

const ready = <T>(data: T) => ({ state: 'ready' as const, data });
const unavailable = { state: 'unavailable' as const, status: 404 };
const flowRow = (assetId: string, netFlowAda: number) => ({
  assetId, netFlowAda, buyVolumeAda: 0, sellVolumeAda: 0, buys: 1, sells: 1, buyers: 4, sellers: 2, bySize: [],
});

function allReady() {
  api.getRsi.mockResolvedValue(ready([{ assetId: 'a', rsi: 72 }]));
  api.getFlows.mockResolvedValue(ready({ window: '24h', from: 0, to: 1, sort: 'volume', total: flowRow('x', 0), tokens: [flowRow('a', 500), flowRow('b', -20)] }));
  api.getCurrencyRate.mockResolvedValue(ready({ adaUsd: 0.6, adaUsd24H: 0.6, adaUsd7D: 0.5, adaUsd30D: 0.5, rates: {} }));
  api.getRecentSwaps.mockResolvedValue(ready([{ assetId: 'a', volumeAda: 40_000 }, { assetId: 'b', volumeAda: 90_000 }]));
}

function allUnavailable() {
  api.getRsi.mockResolvedValue(unavailable);
  api.getFlows.mockResolvedValue(unavailable);
  api.getCurrencyRate.mockResolvedValue(unavailable);
  api.getRecentSwaps.mockResolvedValue(unavailable);
}

describe('useMarketTableData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    wallet.loggedWallet = { chain: 'Cardano', network: 'Mainnet' };
    resetMarketTableExtras();
  });

  it('asks each route once, with the documented parameters, and exposes the data', async () => {
    allReady();
    await expect(refreshMarketTableExtras(1_000)).resolves.toBe(true);
    expect(api.getRsi).toHaveBeenCalledWith('1h');
    expect(api.getFlows).toHaveBeenCalledWith({ window: '24h', sort: 'volume', limit: FLOWS_LIMIT });
    expect(api.getRecentSwaps).toHaveBeenCalledWith({ minAda: LARGEST_TRADE_MIN_ADA, limit: 500 });
    expect(rsiOf('a')).toBe(72);
    expect(flowOf('a')?.buyers).toBe(4);
    expect(flowOf('missing')).toBeUndefined();
    expect(currencyRateOrNull()?.adaUsd7D).toBe(0.5);
    const { rsiReady, flowsReady, inflows, largeTrades } = useMarketTableData();
    expect(rsiReady.value).toBe(true);
    expect(flowsReady.value).toBe(true);
    expect(inflows.value.map(f => f.assetId)).toEqual(['a']);
    expect(largeTrades.value.map(s => s.assetId)).toEqual(['b', 'a']);
  });

  it('asks again only after the minimum interval', async () => {
    allReady();
    await refreshMarketTableExtras(1_000);
    await expect(refreshMarketTableExtras(1_000 + EXTRAS_MIN_INTERVAL_MS - 1)).resolves.toBe(false);
    expect(api.getRsi).toHaveBeenCalledTimes(1);
    await refreshMarketTableExtras(1_000 + EXTRAS_MIN_INTERVAL_MS);
    expect(api.getRsi).toHaveBeenCalledTimes(2);
  });

  it('hides a route that is not deployed and never asks it again', async () => {
    allUnavailable();
    await expect(refreshMarketTableExtras(1_000)).resolves.toBe(false);
    const { rsiReady, flowsReady, inflows, largeTrades } = useMarketTableData();
    expect(rsiReady.value).toBe(false);
    expect(flowsReady.value).toBe(false);
    expect(inflows.value).toEqual([]);
    expect(largeTrades.value).toEqual([]);
    expect(currencyRateOrNull()).toBeNull();
    allReady();
    await refreshMarketTableExtras(1_000 + 10 * EXTRAS_MIN_INTERVAL_MS);
    expect(api.getRsi).toHaveBeenCalledTimes(1);
    expect(api.getFlows).toHaveBeenCalledTimes(1);
    expect(rsiReady.value).toBe(false);
  });

  it('keeps the last good data through a failure', async () => {
    allReady();
    await refreshMarketTableExtras(1_000);
    api.getRsi.mockRejectedValue(new Error('502'));
    await refreshMarketTableExtras(1_000 + EXTRAS_MIN_INTERVAL_MS);
    expect(rsiOf('a')).toBe(72);
    expect(useMarketTableData().rsiReady.value).toBe(true);
  });

  it('fetches nothing off Cardano mainnet and forgets what it had', async () => {
    allReady();
    await refreshMarketTableExtras(1_000);
    wallet.loggedWallet = { chain: 'Cardano', network: 'Preprod' };
    await expect(refreshMarketTableExtras(1_000 + EXTRAS_MIN_INTERVAL_MS)).resolves.toBe(true);
    expect(useMarketTableData().flowsReady.value).toBe(false);
    expect(rsiOf('a')).toBeUndefined();
    wallet.loggedWallet = { chain: 'Midnight', network: 'Mainnet' };
    vi.clearAllMocks();
    await refreshMarketTableExtras(1_000 + 2 * EXTRAS_MIN_INTERVAL_MS);
    expect(api.getRsi).not.toHaveBeenCalled();
    expect(api.getFlows).not.toHaveBeenCalled();
    expect(api.getCurrencyRate).not.toHaveBeenCalled();
    expect(api.getRecentSwaps).not.toHaveBeenCalled();
  });
});
