import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// useMarketData's side of the market-table work: fields mapped from the bulk price feed, the ADA
// row's changes, and the API-backed extras stamped on rows.

const marketApi = vi.hoisted(() => ({
  getAdaPrice: vi.fn(),
  getAllPrices: vi.fn(),
  getSparklines: vi.fn(),
  getSnekFunTokens: vi.fn(),
  getSoladaTokens: vi.fn(),
  getCandles: vi.fn(),
}));
const terminalApi = vi.hoisted(() => ({
  getRsi: vi.fn(),
  getFlows: vi.fn(),
  getCurrencyRate: vi.fn(),
  getRecentSwaps: vi.fn(),
}));
const wallet = vi.hoisted(() => ({
  loggedWallet: { chain: 'Cardano', network: 'Mainnet' } as { chain: string; network: string } | null,
  programmableTokens: {},
}));

vi.mock('@/api/market-api', () => ({ default: marketApi }));
vi.mock('@/api/market-terminal-api', () => ({ default: terminalApi }));
vi.mock('@/stores/walletStore', () => ({ walletStore: wallet }));
vi.mock('@/stores/tokenMetadataStore', () => ({ tokenMetadataStore: { tokens: {} } }));
vi.mock('@/utils/networks', () => ({
  default: { resolveCurrencyName: () => 'Cardano', resolveCurrencyTicker: () => 'ADA', resolveCurrencyImage: () => '' },
}));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({ useCurrencyConverter: () => ({ loadExchangeRate: vi.fn() }) }));
vi.mock('@/shared/utils/resolver', () => ({ applyTokenImageOverride: () => '' }));

import { useMarketData, decorateMarketTokens, type MarketToken } from './useMarketData';
import { refreshMarketTableExtras, resetMarketTableExtras } from './useMarketTableData';

const ready = <T>(data: T) => ({ state: 'ready' as const, data });
const unavailable = { state: 'unavailable' as const, status: 404 };

function priceRow(assetId: string, over: Record<string, unknown> = {}) {
  return {
    assetId, dex: null, source: null, assetNameAscii: assetId, priceAda: 1, priceUsd: 0.5, priceEur: 0.45,
    priceChange1h: 1, priceChange24h: 2, priceChange7d: 3, priceChange30d: 4, tvl: 0, volume24h: 1000, volume7d: null,
    organicVolume24h: 400, txnCount24h: null, makerCount24h: null, totalSupply: null, marketCap: null, liquidity: null,
    holders: null, name: assetId, ticker: assetId.toUpperCase(), logo: null, fingerprint: null, decimals: 0,
    verified: true, isNew: false, updatedAt: '', ...over,
  };
}

async function loadTokens(): Promise<MarketToken[]> {
  const { fetchAllTokens, allTokens, cleanup } = useMarketData();
  await fetchAllTokens(true);
  cleanup();
  return allTokens.value;
}

describe('useMarketData: market-table fields', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    resetMarketTableExtras();
    wallet.loggedWallet = { chain: 'Cardano', network: 'Mainnet' };
    marketApi.getAdaPrice.mockResolvedValue({ priceUsd: 0.6, priceEur: 0.55, priceChange24h: 1.5, marketCap: 1, volume24h: 2, updatedAt: '' });
    marketApi.getAllPrices.mockResolvedValue([
      priceRow('locked', { policyLocked: true }),
      priceRow('open', { policyLocked: false }),
      priceRow('unknown', { volume24h: 0, organicVolume24h: 0 }),
    ]);
    marketApi.getSparklines.mockResolvedValue({ data: {} });
    marketApi.getSnekFunTokens.mockResolvedValue([]);
    marketApi.getSoladaTokens.mockResolvedValue([]);
    marketApi.getCandles.mockResolvedValue([]);
    terminalApi.getRsi.mockResolvedValue(unavailable);
    terminalApi.getFlows.mockResolvedValue(unavailable);
    terminalApi.getCurrencyRate.mockResolvedValue(unavailable);
    terminalApi.getRecentSwaps.mockResolvedValue(unavailable);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('maps policyLocked from the feed and says when it is unknown', async () => {
    const tokens = await loadTokens();
    const byUnit = (unit: string) => tokens.find(t => t.unit === unit)!;
    expect(byUnit('locked')).toMatchObject({ policyLocked: true, policyLockKnown: true });
    expect(byUnit('open')).toMatchObject({ policyLocked: false, policyLockKnown: true });
    expect(byUnit('unknown')).toMatchObject({ policyLocked: false, policyLockKnown: false });
  });

  it('computes the organic share, unknown on zero volume', async () => {
    const tokens = await loadTokens();
    expect(tokens.find(t => t.unit === 'locked')!.organicShare24h).toBe(0.4);
    expect(tokens.find(t => t.unit === 'unknown')!.organicShare24h).toBeNull();
  });

  it('leaves ADA\'s 1h/7d/30d unknown, never 0, while the rate route is unavailable', async () => {
    const native = (await loadTokens()).find(t => t.isNative)!;
    expect(native.change1h).toBeNull();
    expect(native.change7d).toBeNull();
    expect(native.change30d).toBeNull();
    expect(native.change24h).toBe(1.5);
  });

  it('draws ADA\'s 7-day line, which the sparkline feed does not carry, and keeps it on the next poll', async () => {
    marketApi.getCandles.mockResolvedValue([{ close: 0.5 }, { close: 0.6 }]);
    const { fetchAllTokens, allTokens, cleanup } = useMarketData();
    const native = () => allTokens.value.find(t => t.isNative)!;
    await fetchAllTokens(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(native().sparkline).toEqual([0.5, 0.6]);
    await fetchAllTokens(true);
    expect(native().sparkline).toEqual([0.5, 0.6]);
    cleanup();
  });

  it('adds nothing to rows while every new route is unavailable', async () => {
    const tokens = await loadTokens();
    for (const token of tokens.filter(t => !t.isNative)) {
      expect(token).not.toHaveProperty('rsi1h');
      expect(token).not.toHaveProperty('netFlowAda24h');
    }
  });

  it('stamps RSI, flows and ADA\'s past-price changes once the routes answer', async () => {
    terminalApi.getRsi.mockResolvedValue(ready([{ assetId: 'locked', rsi: 25 }]));
    terminalApi.getFlows.mockResolvedValue(ready({
      window: '24h', from: 0, to: 1, sort: 'volume', total: null,
      tokens: [{ assetId: 'open', netFlowAda: -1200, buyVolumeAda: 1, sellVolumeAda: 2, buys: 1, sells: 2, buyers: 7, sellers: 9, bySize: [] }],
    }));
    terminalApi.getCurrencyRate.mockResolvedValue(ready({ adaUsd: 0.6, adaUsd24H: 0.6, adaUsd7D: 0.5, adaUsd30D: 0.8, rates: {} }));
    await refreshMarketTableExtras(Date.now());
    const tokens = decorateMarketTokens([
      { unit: 'lovelace', isNative: true, change1h: null, change7d: null, change30d: null } as MarketToken,
      { unit: 'locked' } as MarketToken,
      { unit: 'open', rsi1h: 50 } as MarketToken,
    ]);
    expect(tokens[0]!.change7d).toBeCloseTo(20);
    expect(tokens[0]!.change30d).toBeCloseTo(-25);
    expect(tokens[0]!.change1h).toBeNull();
    expect(tokens[1]).toMatchObject({ rsi1h: 25 });
    expect(tokens[1]).not.toHaveProperty('netFlowAda24h');
    // A stamp the route no longer gives is removed, not kept stale.
    expect(tokens[2]).not.toHaveProperty('rsi1h');
    expect(tokens[2]).toMatchObject({ netFlowAda24h: -1200, flowBuyers24h: 7, flowSellers24h: 9 });
  });
});
