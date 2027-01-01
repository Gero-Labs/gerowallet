// The market details of a token in the side panel. The backend sends volume, market cap and TVL in
// USD and liquidity in ADA (cardano-market-data, GET /prices/{assetId}).
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import type { MarketToken } from '@/modules/market/composables/useMarketData';

const h = vi.hoisted(() => ({ symbol: '$', rate: 1, token: {} as Record<string, unknown> }));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (usd: number) => usd * h.rate, getCurrencySymbol: () => h.symbol }),
}));
vi.mock('@/modules/market/composables/useMarketData', async () => {
  const { ref } = await import('vue');
  return { useMarketData: () => ({
    allTokens: ref([h.token]), marketTokens: ref([h.token]), loading: ref(false), cleanup: vi.fn(), searchTokens: () => [h.token],
  }) };
});
vi.mock('@/sidepanel/composables/useChainContext', () => ({
  useChainContext: () => ({ themeColors: { value: { primaryColor: 'black' } } }),
}));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import MarketPage from './MarketPage.vue';

const token = {
  unit: 'a'.repeat(56) + '01', name: 'Fixture', ticker: 'FIX', img: '', verified: true, price: 0.5, priceAda: 1, priceEur: 0.45,
  change1h: 0, change24h: 0, change7d: 0, volume24h: 200, mcap: 5000, tvl: 500, liquidity: 1000, holders: 0,
  isNew: false, policyLocked: false, fingerprint: '', decimals: 0,
} as MarketToken;

async function details(symbol: string, rate: number): Promise<string[]> {
  Object.assign(h, { symbol, rate, token });
  const wrapper = mount(MarketPage, { global: {
    mocks: { $t: (key: string) => key },
    stubs: {
      BottomSheet: { template: '<div><slot /></div>' }, VTextField: true, VAvatar: true, VIcon: true, VDivider: true,
      VProgressCircular: true,
    },
  } });
  await wrapper.get('.token-row').trigger('click');
  const rows = wrapper.findAll('.detail-row').map(row => row.text());
  wrapper.unmount();
  return rows;
}

describe('MarketPage token details', () => {
  // ADA at $0.50: the $500 TVL is the 1,000 ADA of liquidity.
  it.each([
    ['USD', '$', 1, 'miniGero.tvl$500'],
    ['EUR', '€', 0.9, 'miniGero.tvl€450'],
    ['ADA', '₳', 2, 'miniGero.tvl₳1.00K'],
  ])('shows liquidity in ADA, unconverted, with the setting on %s', async (_name, symbol, rate, tvl) => {
    const rows = await details(symbol, rate);

    expect(rows.find(row => row.startsWith('miniGero.liquidity'))).toBe('miniGero.liquidity₳1.00K');
    expect(rows.find(row => row.startsWith('miniGero.tvl'))).toContain(tvl);
  });
});
