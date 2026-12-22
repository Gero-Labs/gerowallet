import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// How useMarketData loads the market table: a refused or failed price list never wipes the rows
// already shown, the API-backed extras wait for the price list, a page with nothing to show asks
// again soon, and a page shown again does not wait for the next poll. Also candles built from the
// price history when the candle service has none.

const marketApi = vi.hoisted(() => ({
  getAdaPrice: vi.fn(),
  getAllPrices: vi.fn(),
  getSparklines: vi.fn(),
  getSnekFunTokens: vi.fn(),
  getSoladaTokens: vi.fn(),
  getCandles: vi.fn(),
  getPriceHistory: vi.fn(),
}));
const converter = vi.hoisted(() => ({ usdToEurRate: { value: 0.9 } }));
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
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ loadExchangeRate: vi.fn(), usdToEurRate: converter.usdToEurRate }),
}));
vi.mock('@/shared/utils/resolver', () => ({ applyTokenImageOverride: () => '' }));

type MarketDataModule = typeof import('./useMarketData');

const unavailable = { state: 'unavailable' as const, status: 404 };
const refused = Object.assign(new Error('Request failed with status code 429'), { response: { status: 429 } });

function priceRow(assetId: string, priceUsd: number) {
  return {
    assetId, dex: null, source: null, assetNameAscii: assetId, priceAda: priceUsd * 2, priceUsd, priceEur: priceUsd,
    priceChange1h: 0, priceChange24h: 0, priceChange7d: 0, priceChange30d: 0, tvl: 0, volume24h: 1000, volume7d: null,
    organicVolume24h: 0, txnCount24h: null, makerCount24h: null, totalSupply: null, marketCap: null, liquidity: null,
    holders: null, name: assetId, ticker: assetId.toUpperCase(), logo: null, fingerprint: null, decimals: 0,
    verified: true, isNew: false, updatedAt: '',
  };
}

let hidden = false;
let market: MarketDataModule;
let active: ReturnType<MarketDataModule['useMarketData']> | null = null;

/** A fresh module per test: the market cache is module state. */
async function freshModule(): Promise<MarketDataModule> {
  vi.resetModules();
  market = await import('./useMarketData');
  return market;
}

function start(): ReturnType<MarketDataModule['useMarketData']> {
  active = market.useMarketData();
  return active;
}

const settle = () => vi.advanceTimersByTimeAsync(0);
const tokenUnits = () => market.marketTokensRef.value.filter(t => !t.isNative).map(t => t.unit);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  wallet.loggedWallet = { chain: 'Cardano', network: 'Mainnet' };
  marketApi.getAdaPrice.mockResolvedValue({ priceUsd: 0.6, priceEur: 0.55, priceChange24h: 1, marketCap: 1, volume24h: 2, updatedAt: '' });
  marketApi.getAllPrices.mockResolvedValue([priceRow('snek', 0.01), priceRow('gero', 0.002)]);
  marketApi.getSparklines.mockResolvedValue({ data: { snek: [1, 2, 3] } });
  marketApi.getSnekFunTokens.mockResolvedValue([]);
  marketApi.getSoladaTokens.mockResolvedValue([]);
  terminalApi.getRsi.mockResolvedValue(unavailable);
  terminalApi.getFlows.mockResolvedValue(unavailable);
  terminalApi.getCurrencyRate.mockResolvedValue(unavailable);
  terminalApi.getRecentSwaps.mockResolvedValue(unavailable);
  await freshModule();
});

afterEach(() => {
  active?.cleanup();
  active = null;
  vi.useRealTimers();
});

describe('useMarketData: a failed price list', () => {
  it('keeps the rows already shown, at their last prices, while the native price moves on', async () => {
    const { fetchAllTokens } = start();
    await settle();
    expect(tokenUnits()).toEqual(['snek', 'gero']);

    marketApi.getAllPrices.mockRejectedValue(refused);
    marketApi.getAdaPrice.mockResolvedValue({ priceUsd: 0.7, priceEur: 0.65, priceChange24h: 2, marketCap: 1, volume24h: 2, updatedAt: '' });
    await fetchAllTokens(true);

    expect(tokenUnits()).toEqual(['snek', 'gero']);
    expect(market.getTokenByUnit('snek')!.price).toBe(0.01);
    expect(market.getTokenByUnit('lovelace')!.price).toBe(0.7);
  });

  it('keeps the shown sparklines when the sparkline route fails', async () => {
    const { fetchAllTokens } = start();
    await settle();
    marketApi.getSparklines.mockRejectedValue(refused);
    marketApi.getAllPrices.mockResolvedValue([priceRow('snek', 0.02), priceRow('gero', 0.002)]);
    await fetchAllTokens(true);

    expect(market.getTokenByUnit('snek')).toMatchObject({ price: 0.02, sparkline: [1, 2, 3] });
  });

  it('asks again once, soon, when there is nothing to show, and not again until the list loads', async () => {
    marketApi.getAllPrices.mockRejectedValue(refused);
    start();
    await settle();
    expect(marketApi.getAllPrices).toHaveBeenCalledTimes(1);
    expect(tokenUnits()).toEqual([]);

    await vi.advanceTimersByTimeAsync(market.MARKET_LIST_RETRY_MS);
    expect(marketApi.getAllPrices).toHaveBeenCalledTimes(2);

    // The quick retry failed too: the next ask is the regular poll.
    await vi.advanceTimersByTimeAsync(market.MARKET_LIST_RETRY_MS);
    expect(marketApi.getAllPrices).toHaveBeenCalledTimes(2);

    marketApi.getAllPrices.mockResolvedValue([priceRow('snek', 0.01)]);
    await vi.advanceTimersByTimeAsync(market.MARKET_POLL_MS - 2 * market.MARKET_LIST_RETRY_MS);
    expect(marketApi.getAllPrices).toHaveBeenCalledTimes(3);
    expect(tokenUnits()).toEqual(['snek']);
  });
});

describe('useMarketData: request order', () => {
  it('asks for the table extras only after the price list answered', async () => {
    let answer: (rows: unknown[]) => void = () => undefined;
    marketApi.getAllPrices.mockReturnValue(new Promise(resolve => { answer = resolve; }));
    start();
    await settle();
    expect(marketApi.getAllPrices).toHaveBeenCalledTimes(1);
    expect(terminalApi.getRsi).not.toHaveBeenCalled();
    expect(terminalApi.getFlows).not.toHaveBeenCalled();
    expect(terminalApi.getCurrencyRate).not.toHaveBeenCalled();
    expect(terminalApi.getRecentSwaps).not.toHaveBeenCalled();

    answer([priceRow('snek', 0.01)]);
    await settle();
    expect(terminalApi.getRsi).toHaveBeenCalledTimes(1);
    expect(terminalApi.getCurrencyRate).toHaveBeenCalledTimes(1);
  });
});

describe('useMarketData: a page shown again', () => {
  const show = () => {
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
  };

  it('fetches at once when the last poll is older than the interval', async () => {
    start();
    await settle();
    hidden = true;
    await vi.advanceTimersByTimeAsync(market.MARKET_POLL_MS * 3);
    expect(marketApi.getAllPrices).toHaveBeenCalledTimes(1); // hidden: the poll skipped

    show();
    await settle();
    expect(marketApi.getAllPrices).toHaveBeenCalledTimes(2);
  });

  it('does not fetch again when the rows are fresh', async () => {
    start();
    await settle();
    hidden = true;
    await vi.advanceTimersByTimeAsync(1_000);
    show();
    await settle();
    expect(marketApi.getAllPrices).toHaveBeenCalledTimes(1);
  });

  it('fetches a list that never loaded without waiting for the interval', async () => {
    marketApi.getAllPrices.mockRejectedValue(refused);
    hidden = true;
    start();
    await settle();
    await vi.advanceTimersByTimeAsync(market.MARKET_LIST_RETRY_MS); // the quick retry skips a hidden page
    expect(marketApi.getAllPrices).toHaveBeenCalledTimes(1);

    marketApi.getAllPrices.mockResolvedValue([priceRow('snek', 0.01)]);
    show();
    await settle();
    expect(marketApi.getAllPrices).toHaveBeenCalledTimes(2);
    expect(tokenUnits()).toEqual(['snek']);
  });

  it('stops listening once cleaned up', async () => {
    const { cleanup } = start();
    await settle();
    cleanup();
    active = null;
    hidden = true;
    await vi.advanceTimersByTimeAsync(market.MARKET_POLL_MS * 2);
    show();
    await settle();
    expect(marketApi.getAllPrices).toHaveBeenCalledTimes(1);
  });
});

describe('useMarketData: candles from the price history', () => {
  const closes = async (currency?: string) => (await start().getTokenCandles('snek', '1h', currency)).map(c => c.close);
  beforeEach(() => {
    converter.usdToEurRate.value = 0.9;
    marketApi.getCandles.mockResolvedValue([]);
    marketApi.getPriceHistory.mockResolvedValue([{ priceAda: 20, priceUsd: 10, volume: 1, timestamp: '2026-12-01T00:00:00Z' }]);
  });

  it('answers in the currency asked for: the history has ADA and USD prices, EUR is USD at the rate', async () => {
    expect(await closes('ada')).toEqual([20]);
    expect(await closes('usd')).toEqual([10]);
    expect(await closes('eur')).toEqual([9]);
  });

  it('answers no EUR candles while the EUR rate is unknown', async () => {
    converter.usdToEurRate.value = 0;
    expect(await closes('eur')).toEqual([]);
  });
});
