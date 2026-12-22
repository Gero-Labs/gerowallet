// Amounts are kept in USD and shown in the wallet's currency (Settings, "Currency preference"). A
// figure must never carry another currency's symbol, so it stays in dollars until the rate is known.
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

  it('stays in dollars when the answer has no rate for the chosen currency', async () => {
    h.fetchFiatRates.mockResolvedValue({ eur: 0.9, jpy: 0 });
    const { converter } = await setup('jpy');

    expect(converter.getCurrencySymbol() + converter.convertFiat(10)).toBe('$10');
  });

  it('shows ADA with the live price, and with the daily table while there is none', async () => {
    const { converter, priceStore } = await setup('ada');
    expect(converter.getCurrencySymbol()).toBe('₳');
    expect(converter.convertFiat(10)).toBeCloseTo(80, 8);

    priceStore.adaUsd = { lastPrice: 0.5 } as never;
    expect(converter.convertFiat(10)).toBeCloseTo(20, 8);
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
});
