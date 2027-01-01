// Amounts are kept in USD and shown in the wallet's currency (Settings, "Currency preference"). A
// figure must never carry another currency's symbol, so it stays in dollars until the rate is known.
import { Network } from '@/models/types';
import { flushPromises } from '@vue/test-utils';
import { computed, reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  fetchFiatRates: vi.fn(),
  walletStore: { loggedWallet: { id: 1, provider: 'p' } as object | null, config: {} as Record<string, unknown> },
  priceStore: { adaUsd: null as { lastPrice: number } | null },
}));
vi.mock('@/api/api', () => ({ Api: class { fetchFiatRates = h.fetchFiatRates; } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: reactive(h.walletStore) }));
vi.mock('@/stores/priceStore', () => ({ priceStore: reactive(h.priceStore) }));

const RATES = { usd: 1, eur: 0.9, jpy: 160, cad: 1.4, aud: 1.5, ada: 8 };

/** The rates live in the module: each test starts with a fresh one. */
async function setup(currency?: string, { load = true } = {}) {
  vi.resetModules();
  const { walletStore } = await import('@/stores/walletStore');
  const { priceStore } = await import('@/stores/priceStore');
  walletStore.config = currency ? { currency } : {};
  priceStore.adaUsd = null as never;
  const { useCurrencyConverter } = await import('./useCurrencyConverter');
  const converter = useCurrencyConverter();
  if (load) {
    await converter.loadExchangeRate();
    await flushPromises();
  }
  return { converter, walletStore, priceStore };
}

beforeEach(() => { h.fetchFiatRates.mockReset().mockResolvedValue(RATES); });
afterEach(() => { vi.useRealTimers(); });

describe('useCurrencyConverter', () => {
  it('skips fiat for a Musashi watch wallet without delaying rates when switching back', async () => {
    const { converter, walletStore } = await setup('eur', { load: false });
    const prior = walletStore.loggedWallet;
    try {
      walletStore.loggedWallet = { ...prior, network: Network.MUSASHI } as typeof prior;
      await converter.loadExchangeRate();
      converter.convertFiat(10);
      expect(h.fetchFiatRates).not.toHaveBeenCalled();

      walletStore.loggedWallet = { ...prior, network: Network.MAINNET } as typeof prior;
      await converter.loadExchangeRate();
      expect(h.fetchFiatRates).toHaveBeenCalledTimes(1);
    } finally {
      walletStore.loggedWallet = prior;
    }
  });

  it.each([
    [undefined, 10, '$'], ['usd', 10, '$'], ['eur', 9, '€'], ['jpy', 1600, '¥'], ['cad', 14, 'C$'], ['aud', 15, 'A$'],
  ])('shows a USD amount in %s', async (currency, expected, symbol) => {
    const { converter } = await setup(currency);

    expect(converter.convertFiat(10)).toBeCloseTo(expected, 8);
    expect(converter.getCurrencySymbol()).toBe(symbol);
  });

  it('stays in dollars until the rate is known', async () => {
    const { converter } = await setup('jpy', { load: false });
    const shown = computed(() => `${converter.getCurrencySymbol()}${converter.convertFiat(10)}`);

    expect(shown.value).toBe('$10');
    await flushPromises(); // the conversion itself asked for the rates
    expect(h.fetchFiatRates).toHaveBeenCalledTimes(1);
    expect(shown.value).toBe('¥1600');
  });

  it('stays in dollars when the rates cannot be read, and asks again only after a while', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    h.fetchFiatRates.mockRejectedValue(new Error('offline'));
    const { converter } = await setup('cad');

    expect(converter.getCurrencySymbol() + converter.convertFiat(10)).toBe('$10');
    await flushPromises();
    converter.convertFiat(10);
    await flushPromises();
    expect(h.fetchFiatRates).toHaveBeenCalledTimes(1);

    h.fetchFiatRates.mockResolvedValue(RATES);
    vi.setSystemTime(Date.now() + 61_000);
    converter.convertFiat(10);
    await flushPromises();
    expect(h.fetchFiatRates).toHaveBeenCalledTimes(2);
    expect(converter.getCurrencySymbol() + converter.convertFiat(10)).toBe('C$14');
  });

  it('asks again after a reset, also with a known rate, which stays in use meanwhile', async () => {
    const { converter, walletStore } = await setup('eur');
    h.fetchFiatRates.mockResolvedValue({ ...RATES, cad: 1.6 });
    walletStore.config = { currency: 'cad' };
    converter.resetRateLoaded();

    expect(converter.convertFiat(10)).toBeCloseTo(14, 8);
    await flushPromises();
    expect(h.fetchFiatRates).toHaveBeenCalledTimes(2);
    expect(converter.convertFiat(10)).toBeCloseTo(16, 8);
  });

  it('asks again after four hours, and keeps the rates it has when that fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { converter } = await setup('cad');
    vi.setSystemTime(Date.now() + 3.9 * 3600_000);
    converter.convertFiat(10);
    expect(h.fetchFiatRates).toHaveBeenCalledTimes(1);

    h.fetchFiatRates.mockRejectedValue(new Error('offline'));
    vi.setSystemTime(Date.now() + 0.2 * 3600_000);
    converter.convertFiat(10);
    await flushPromises();
    expect(h.fetchFiatRates).toHaveBeenCalledTimes(2);
    expect(converter.getCurrencySymbol() + converter.convertFiat(10)).toBe('C$14');
  });

  it.each([{ eur: 0.9 }, { eur: 0.9, cad: 0 }])('keeps cached CAD but retries a partial refresh after one minute (%j)', async (answer) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { converter } = await setup('cad');
    h.fetchFiatRates.mockResolvedValueOnce(answer).mockResolvedValue({ cad: 1.5 });
    vi.setSystemTime(Date.now() + 4 * 3600_000);
    await converter.loadExchangeRate();

    vi.setSystemTime(Date.now() + 59_999);
    expect(converter.convertFiat(10)).toBeCloseTo(14);
    expect(h.fetchFiatRates).toHaveBeenCalledTimes(2);

    vi.setSystemTime(Date.now() + 1);
    converter.convertFiat(10);
    await flushPromises();
    expect(h.fetchFiatRates).toHaveBeenCalledTimes(3);
    expect(converter.convertFiat(10)).toBeCloseTo(15);
  });

  it('sends one request for callers that ask at the same time', async () => {
    const { converter } = await setup('cad', { load: false });
    await Promise.all([converter.loadExchangeRate(), converter.loadExchangeRate()]);

    expect(h.fetchFiatRates).toHaveBeenCalledTimes(1);
    expect(converter.convertFiat(10)).toBeCloseTo(14, 8);
  });

  it('stays in dollars when the answer has no rate for the chosen currency, and asks again after a while', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    h.fetchFiatRates.mockResolvedValue({ eur: 0.9, jpy: 0 });
    const { converter } = await setup('jpy');

    expect(converter.getCurrencySymbol() + converter.convertFiat(10)).toBe('$10');
    await flushPromises();
    expect(h.fetchFiatRates).toHaveBeenCalledTimes(1);

    h.fetchFiatRates.mockResolvedValue(RATES);
    vi.setSystemTime(Date.now() + 61_000);
    converter.convertFiat(10);
    await flushPromises();
    expect(h.fetchFiatRates).toHaveBeenCalledTimes(2);
    expect(converter.getCurrencySymbol() + converter.convertFiat(10)).toBe('¥1600');
  });

  it('shows ADA with the live price, and with the daily table while there is none', async () => {
    const { converter, priceStore } = await setup('ada');
    expect(converter.getCurrencySymbol()).toBe('₳');
    expect(converter.convertFiat(10)).toBeCloseTo(80, 8);

    priceStore.adaUsd = { lastPrice: 0.5 } as never;
    expect(converter.convertFiat(10)).toBeCloseTo(20, 8);
  });

  it('gives one ADA price: the live one, else the daily table, 0 while neither is known', async () => {
    const { converter, priceStore } = await setup('usd', { load: false });
    expect(converter.adaUsdPrice.value).toBe(0);

    await converter.loadExchangeRate();
    expect(converter.adaUsdPrice.value).toBeCloseTo(0.125, 8);

    priceStore.adaUsd = { lastPrice: 0.5 } as never;
    expect(converter.adaUsdPrice.value).toBeCloseTo(0.5, 8);
  });

  it('keeps the digits of a very small price', async () => {
    const { converter } = await setup('eur');

    expect(converter.convertFiat(0.00000012)).toBeCloseTo(0.000000108, 15);
  });

  it('converts to EUR on request, whatever the setting', async () => {
    const { converter } = await setup('jpy');

    expect(converter.convertFiat(10, true)).toBeCloseTo(9, 8);
  });

  it('offers the chosen fiat next to USD, and EUR when that is USD or ADA', async () => {
    const { converter, walletStore } = await setup('aud');
    expect(converter.secondFiat.value).toEqual({ code: 'aud', symbol: 'A$', rate: 1.5 });

    for (const currency of ['usd', 'ada', 'eur']) {
      walletStore.config = { currency };
      expect(converter.secondFiat.value).toEqual({ code: 'eur', symbol: '€', rate: 0.9 });
    }
  });

  it.each(['usd', 'ada', 'eur', 'jpy'])('offers no second fiat in %s while no rate is known', async (currency) => {
    h.fetchFiatRates.mockRejectedValue(new Error('offline'));
    const { converter } = await setup(currency);

    expect(converter.secondFiat.value).toBeNull();
    expect(converter.usdToEurRate.value).toBe(0);
    expect(converter.convertFiat(10, true)).toBe(0);
  });
});
