// The side panel's portfolio value follows the wallet's display currency; in plain ADA it is the
// ADA total itself, without the same figure repeated under it.
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Vue from 'vue';
import { mockGlobalProperties } from '@test/helpers/globalProperties';

const money = vi.hoisted(() => ({ rate: 1, symbol: '$' }));
const totals = vi.hoisted(() => ({ ada: 2468.5, usd: 1234.25, eur: 0 }));
vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({ loggedWallet: { chain: 'Cardano', network: 'Mainnet' }, config: {} }) }));
vi.mock('@/stores/priceStore', () => ({ priceStore: Vue.reactive({ adaUsd: { lastPrice: 0.5, priceChangePercentage: 2 } }) }));
vi.mock('@/stores/midnightStore', () => ({ midnightStore: Vue.reactive({ balances: {} }) }));
vi.mock('@/modules/market/composables/useMarketData', () => ({ useMarketData: () => ({ adaData: Vue.ref(null) }) }));
vi.mock('@/shared/composables/useHoldingsValuation', () => ({
  useHoldingsValuation: () => ({ totals: Vue.computed(() => totals), adaBalance: Vue.ref(1), nativePriceUsd: Vue.ref(0.5) }),
}));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (usd: number) => usd * money.rate, getCurrencySymbol: () => money.symbol }),
}));
vi.mock('@/shared/composables/useMidnightLoading', () => ({ useMidnightLoading: () => Vue.ref(false) }));
vi.mock('@/shared/composables/useMidnightRefresh', () => ({ useMidnightRefresh: () => ({ refreshing: Vue.ref(false), snapshotTip: Vue.ref(null) }) }));
vi.mock('@/shared/composables/useMidnightDataFreshness', () => ({
  useMidnightDataFreshness: () => ({ height: Vue.ref(0), heightLabel: Vue.ref(''), ageLabel: Vue.ref('') }),
}));
vi.mock('@/shared/composables/useNightFiat', () => ({ useNightFiat: () => ({ refresh: vi.fn(), hasPrice: Vue.ref(false), usd: Vue.ref(null), change24h: Vue.ref(null) }) }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../composables/useChainContext', () => ({ useChainContext: () => ({ networkInfo: Vue.ref({ currencyTicker: 'ADA' }) }) }));

import BalanceSection from './BalanceSection.vue';
import { walletStore } from '@/stores/walletStore';

enableAutoUnmount(afterEach);
beforeEach(() => {
  Object.assign(money, { rate: 1, symbol: '$' });
  Object.assign(totals, { ada: 2468.5, usd: 1234.25 });
  walletStore.config = {} as typeof walletStore.config;
});

const render = () => mount(BalanceSection, { global: {
  config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
  stubs: { 'v-icon': true, 'v-btn': true, 'v-skeleton-loader': true, transition: false },
} });

describe('side panel portfolio value', () => {
  it('shows dollars, with the ADA total under them', () => {
    const view = render();

    expect(view.find('.balance-amount').text()).toBe('$1,234.25');
    expect(view.find('.balance-sub').text()).toContain('2,468.50 ADA');
  });

  it('shows the chosen currency, yen without decimals', () => {
    Object.assign(money, { rate: 160, symbol: '¥' });

    expect(render().find('.balance-amount').text()).toBe('¥197,480');
  });

  it('shows the ADA total once in plain ADA', () => {
    walletStore.config = { currency: 'ada' } as typeof walletStore.config;
    const view = render();

    expect(view.find('.balance-amount').text()).toBe('₳2,468.50');
    expect(view.find('.balance-sub').text()).not.toContain('ADA');
    expect(view.find('.balance-sub').text()).toContain('2.00%');
  });

  it('keeps an empty and a tiny balance apart', () => {
    Object.assign(totals, { ada: 0, usd: 0 });
    expect(render().find('.balance-amount').text()).toBe('$0.00');

    Object.assign(totals, { ada: 0.002, usd: 0.001 });
    expect(render().find('.balance-amount').text()).toBe('<$0.01');
  });
});
