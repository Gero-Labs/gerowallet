import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';

const api = vi.hoisted(() => ({
  getAdaPrice: vi.fn(), getAllPrices: vi.fn(), getSparklines: vi.fn(),
  getSnekFunTokens: vi.fn(), getSoladaTokens: vi.fn(),
}));
vi.mock('@/api/market-api', () => ({ default: api }));
vi.mock('@/stores/walletStore', () => ({ walletStore: wallet }));
vi.mock('@/stores/tokenMetadataStore', () => ({ tokenMetadataStore: { tokens: {} } }));
vi.mock('@/utils/networks', () => ({
  default: { resolveCurrencyName: () => 'Cardano', resolveCurrencyTicker: () => 'ADA', resolveCurrencyImage: () => '' },
}));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({ useCurrencyConverter: () => ({ loadExchangeRate: vi.fn() }) }));
vi.mock('@/shared/utils/resolver', () => ({ applyTokenImageOverride: () => '' }));
vi.mock('@/api/market-terminal-api', () => ({ default: {} }));

const wallet = reactive({ loggedWallet: { id: 1, chain: 'Cardano', network: 'Preview' }, programmableTokens: {} });
type Market = typeof import('./useMarketData');
let market: Market;
let active: ReturnType<Market['useMarketData']>;
const row = (assetId: string) => ({ assetId, name: assetId, ticker: assetId, priceUsd: 1, priceAda: 2 });
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.resetAllMocks();
  wallet.loggedWallet = { id: 1, chain: 'Cardano', network: 'Preview' };
  wallet.programmableTokens = {};
  api.getAdaPrice.mockResolvedValue({ priceUsd: 1 });
  api.getAllPrices.mockResolvedValue([row('first')]);
  api.getSparklines.mockResolvedValue({ data: {} });
  api.getSnekFunTokens.mockResolvedValue([]);
  api.getSoladaTokens.mockResolvedValue([]);
  market = await import('./useMarketData');
});
afterEach(() => {
  active?.cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('market refresh scheduling', () => {
  it('publishes 20-second replies with a 15-second interval and never overlaps requests', async () => {
    api.getAllPrices.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve([row('slow')]), 20_000)));
    active = market.useMarketData();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(market.getTokenByUnit('slow')).toBeDefined();
    expect(active.loading.value).toBe(false);
    expect(api.getAllPrices).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(api.getAllPrices).toHaveBeenCalledTimes(2);
  });

  it('publishes prices without waiting for the optional sparkline response', async () => {
    let finish!: (value: unknown) => void;
    api.getSparklines.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    active = market.useMarketData();
    await settle();
    expect(market.getTokenByUnit('first')).toBeDefined();
    expect(active.loading.value).toBe(false);
    finish({ data: { first: [1, 2] } });
    await settle();
    expect(market.getTokenByUnit('first')?.sparkline).toEqual([1, 2]);
  });

  it('shows a chart that answers after the next poll has started', async () => {
    const charts: ((value: unknown) => void)[] = [];
    api.getSparklines.mockImplementation(() => new Promise(resolve => { charts.push(resolve); }));
    active = market.useMarketData();
    await settle();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(api.getAllPrices).toHaveBeenCalledTimes(2);
    charts[0]({ data: { first: [1, 2] } });
    await settle();
    expect(market.getTokenByUnit('first')?.sparkline).toEqual([1, 2]);
    charts[1]({ data: { first: [3] } });
    await settle();
    expect(market.getTokenByUnit('first')?.sparkline).toEqual([3]);
  });

  it('never replaces a launchpad list with an older reply', async () => {
    let finish!: (value: unknown) => void;
    api.getSnekFunTokens.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    active = market.useMarketData();
    await settle();
    api.getSnekFunTokens.mockResolvedValue([row('newer')]);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(active.snekTokens.value.map(token => token.unit)).toEqual(['newer']);
    finish([row('older')]);
    await settle();
    expect(active.snekTokens.value.map(token => token.unit)).toEqual(['newer']);
  });

  it('keeps the prices for another account on the same network', async () => {
    active = market.useMarketData();
    await settle();
    wallet.loggedWallet = { id: 2, chain: 'Cardano', network: 'Preview' };
    await settle();
    expect(market.getTokenByUnit('first')?.price).toBe(1);
    expect(market.getTokenByUnit('lovelace')?.price).toBe(1);
    expect(active.loading.value).toBe(false);
    expect(api.getAllPrices).toHaveBeenCalledTimes(1);
  });

  it('follows the CIP-113 holdings of the wallet without asking for prices again', async () => {
    active = market.useMarketData();
    await settle();
    expect(market.getTokenByUnit('first')?.isProgrammable).toBe(false);
    wallet.programmableTokens = { first: {} };
    await settle();
    expect(market.getTokenByUnit('first')?.isProgrammable).toBe(true);
    wallet.programmableTokens = {};
    await settle();
    expect(market.getTokenByUnit('first')?.isProgrammable).toBe(false);
    expect(api.getAllPrices).toHaveBeenCalledTimes(1);
  });

  it('ignores late launchpad and chart data of another market', async () => {
    let finish!: (value: unknown) => void;
    const pending = new Promise(resolve => { finish = resolve; });
    let finishChart!: (value: unknown) => void;
    api.getSparklines.mockReturnValueOnce(new Promise(resolve => { finishChart = resolve; }));
    api.getSnekFunTokens.mockReturnValueOnce(pending);
    api.getSoladaTokens.mockReturnValueOnce(pending);
    active = market.useMarketData();
    await settle();
    api.getAllPrices.mockResolvedValue([row('second')]);
    wallet.loggedWallet.network = 'Preprod';
    await settle();
    finish([row('old')]);
    finishChart({ data: { second: [9, 9] } });
    await settle();
    expect(market.getTokenByUnit('second')?.sparkline).toEqual([]);
    expect(active.snekTokens.value).toEqual([]);
    expect(active.soladaTokens.value).toEqual([]);
  });

  it('starts a fresh poll after switching to Bitcoin and back during a request', async () => {
    let finish!: (value: unknown) => void;
    api.getAllPrices.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    active = market.useMarketData();
    await settle();
    wallet.loggedWallet.chain = 'Bitcoin';
    await settle();
    expect(active.loading.value).toBe(false);
    expect(api.getAllPrices).toHaveBeenCalledTimes(1);
    wallet.loggedWallet.chain = 'Cardano';
    await settle();
    finish([row('late')]);
    await settle();
    expect(market.getTokenByUnit('first')).toBeDefined();
    expect(market.getTokenByUnit('late')).toBeUndefined();
  });

  it('skips hidden ticks and shares a refresh with explicit requests', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    active = market.useMarketData();
    await Promise.all([active.fetchAllTokens(), active.fetchAllTokens(true)]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(api.getAllPrices).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(api.getAllPrices).toHaveBeenCalledTimes(2);
  });

  it('stops pending results and polling on cleanup', async () => {
    let finish!: (value: unknown) => void;
    api.getAllPrices.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    active = market.useMarketData();
    await settle();
    active.cleanup();
    finish([row('late')]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(market.getTokenByUnit('late')).toBeUndefined();
    expect(active.loading.value).toBe(false);
    expect(api.getAllPrices).toHaveBeenCalledTimes(1);
  });

  it('releases a failed request and ignores late prices after switching network', async () => {
    let finish!: (value: unknown) => void;
    api.getAllPrices.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    active = market.useMarketData();
    await settle();
    wallet.loggedWallet.network = 'Preprod';
    await settle();
    finish([row('stale')]);
    await settle();
    expect(market.getTokenByUnit('stale')).toBeUndefined();
    expect(market.getTokenByUnit('first')).toBeDefined();
    api.getAllPrices.mockRejectedValueOnce(new Error('temporarily unavailable'));
    await active.fetchAllTokens(true);
    expect(market.getTokenByUnit('first')).toBeDefined();
    api.getAllPrices.mockResolvedValue([row('new')]);
    await active.fetchAllTokens(true);
    expect(market.getTokenByUnit('new')).toBeDefined();
  });
});

describe('passive market lookups', () => {
  it('reads 1,000 units with one index per snapshot and preserves first matches', async () => {
    let reads = 0;
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      get unit() { ++reads; return String(i); },
      price: i,
    }));
    // Publish a fixture directly so there is no active polling consumer.
    type Token = import('./useMarketData').MarketToken;
    const cache = market.marketTokensRef as import('vue').Ref<Token[]>;
    cache.value = [...rows, { unit: '0', price: -1 }] as Token[];
    expect(reads).toBe(0);
    for (let i = 0; i < rows.length; i++) expect(market.getTokenByUnit(String(i))?.price).toBe(i);
    expect(market.getTokenByUnit('missing')).toBeUndefined();
    expect(reads).toBe(1000);
    cache.value[0].price = 123;
    expect(market.getTokenByUnit('0')?.price).toBe(123);
    expect(reads).toBe(1000);
    cache.value = [{ unit: 'new', price: 1 }] as Token[];
    expect(market.getTokenByUnit('0')).toBeUndefined();
    expect(market.getTokenByUnit('new')?.price).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(api.getAllPrices).not.toHaveBeenCalled();
  });
});
