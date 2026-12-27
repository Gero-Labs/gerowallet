// A Bitcoin wallet's coins are in walletStore.bitcoinBalance, not in the Cardano UTxOs the panel
// counts ADA from: the panel showed "$0.00", "0 tBTC" and "No tokens yet" for a funded wallet.
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Vue from 'vue';
import { mockGlobalProperties } from '@test/helpers/globalProperties';

vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({}) }));
vi.mock('@/stores/priceStore', () => ({ priceStore: Vue.reactive({}) }));
vi.mock('@/stores/midnightStore', () => ({ midnightStore: Vue.reactive({ balances: {}, utxos: [] }) }));
vi.mock('@/modules/market/composables/useMarketData', () => ({
  getTokenByUnit: () => undefined,
  // ADA's own price and change: a Bitcoin wallet must show neither
  useMarketData: () => ({ adaData: Vue.ref({ priceUsd: 0.5, priceChange24h: 9.99 }) }),
}));
vi.mock('@/shared/composables/useHoldingsValuation', () => ({
  useHoldingsValuation: () => ({ totals: Vue.ref({ ada: 0, usd: 0, eur: 0 }), adaBalance: Vue.ref(0), nativePriceUsd: Vue.ref(0.5) }),
}));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (usd: number) => usd, getCurrencySymbol: () => '$' }),
}));
vi.mock('@/shared/composables/useMidnightLoading', () => ({ useMidnightLoading: () => Vue.ref(false) }));
vi.mock('@/shared/composables/useMidnightRefresh', () => ({ useMidnightRefresh: () => ({ refreshing: Vue.ref(false), snapshotTip: Vue.ref(null) }) }));
vi.mock('@/shared/composables/useMidnightDataFreshness', () => ({
  useMidnightDataFreshness: () => ({ height: Vue.ref(0), heightLabel: Vue.ref(''), ageLabel: Vue.ref('') }),
}));
vi.mock('@/shared/composables/useNightFiat', () => ({ useNightFiat: () => ({ refresh: vi.fn(), hasPrice: Vue.ref(false), usd: Vue.ref(null), change24h: Vue.ref(null) }) }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import BalanceSection from './BalanceSection.vue';
import TokenList from './TokenList.vue';
import { walletStore } from '@/stores/walletStore';
import { priceStore } from '@/stores/priceStore';

enableAutoUnmount(afterEach);

const COINS = [{ txid: 'aa', vout: 0, value: 247_197n }];
beforeEach(() => {
  Object.assign(walletStore, {
    loggedWallet: { chain: 'Bitcoin', network: 'Testnet' }, config: {}, tokens: {}, programmableTokens: {}, collateral: null,
    utxos: COINS, bitcoinBalance: { available: 247_197n, total: 247_197n, locked: 0n },
  });
  Object.assign(priceStore, { adaUsd: null, btcUsd: { lastPrice: 100_000, priceChangePercentage: -1.5 } });
});

const global = {
  config: { globalProperties: mockGlobalProperties({ $t: (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key) }) },
  stubs: { 'v-icon': true, 'v-btn': true, 'v-avatar': true, 'v-tooltip': true, 'v-skeleton-loader': true, transition: false },
};

describe('side panel balance of a Bitcoin wallet', () => {
  it('shows the value, the coins to the satoshi and Bitcoin\'s own 24 h change', () => {
    const view = mount(BalanceSection, { global });

    expect(view.find('.balance-amount').text()).toBe('$247.20');
    expect(view.find('.balance-sub').text()).toContain('0.00247197 tBTC');
    expect(view.find('.balance-sub').text()).toContain('1.50%');
    expect(view.find('.balance-sub').text()).not.toContain('9.99');
  });

  it('counts unconfirmed coins and says they cannot be sent yet', () => {
    walletStore.bitcoinBalance = { available: 0n, total: 247_197n, locked: 0n };
    const view = mount(BalanceSection, { global });

    expect(view.find('.balance-sub').text()).toContain('0.00247197 tBTC');
    expect(view.text()).toContain('bitcoin.unconfirmedSpendLater:{"amount":"0.00247197 tBTC"}');
  });

  it('shows a dash, never $0.00, while the price is unknown, and no change of ADA\'s', () => {
    priceStore.btcUsd = null;
    const view = mount(BalanceSection, { global });

    expect(view.find('.balance-amount').text()).toBe('—');
    expect(view.text()).not.toContain('9.99');
  });

  it('hides every amount with the balances', () => {
    walletStore.config = { hideBalances: true } as typeof walletStore.config;
    walletStore.bitcoinBalance = { available: 0n, total: 247_197n, locked: 0n };

    expect(mount(BalanceSection, { global }).text()).not.toMatch(/247/);
  });
});

describe('side panel holdings of a Bitcoin wallet', () => {
  it('lists the coins as one row, with their value, and hands it to the token sheet', async () => {
    const view = mount(TokenList, { global });
    const row = view.get('.token-item');

    expect(view.text()).not.toContain('miniGero.noTokens');
    expect(row.get('.token-name').text()).toContain('tBTC');
    expect(row.get('.token-amount').text()).toBe('0.00247197');
    expect(row.get('.token-value').text()).toBe('$247.20');
    expect(row.get('.token-change').text()).toBe('-1.50%');

    await row.trigger('click');
    expect(view.emitted('select')?.[0]?.[0]).toMatchObject({ unit: 'bitcoin', ticker: 'tBTC', quantity: 247_197, decimals: 8, price: 100_000 });
  });

  it('still values the coins with plain ADA as the display currency', () => {
    walletStore.config = { currency: 'ada' } as typeof walletStore.config;

    expect(mount(TokenList, { global }).find('.token-value').text()).toBe('$247.20');
  });

  it('says there is nothing yet only for an empty wallet', () => {
    walletStore.bitcoinBalance = { available: 0n, total: 0n, locked: 0n };
    const view = mount(TokenList, { global });

    expect(view.find('.token-item').exists()).toBe(false);
    expect(view.text()).toContain('miniGero.noTokens');
  });
});
