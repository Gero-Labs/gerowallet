// "ADA" as the display currency means plain ADA: a row's amount is already in ADA, so the line with
// its value goes. Any other currency keeps that line.
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import * as Vue from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/modules/market/composables/useMarketData', () => ({ getTokenByUnit: () => undefined }));
vi.mock('vue-router', () => ({ useRoute: () => ({ path: '/transactions', query: {} }), useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({
  transactions: [], loggedWallet: { chain: 'Cardano', network: 'Mainnet' }, keys: {}, contacts: {}, config: {},
}) }));
vi.mock('@/stores/networkStore', () => ({ networkStore: Vue.reactive({ assets: {} }) }));
vi.mock('@/stores/loading', () => ({ loadingState: Vue.reactive({ loadingTxs: false }) }));
vi.mock('@/stores/priceStore', () => ({ priceStore: Vue.reactive({ adaUsd: { lastPrice: 0.5 } }) }));
vi.mock('@/api/blockchain-api', () => ({ default: { getPoolById: vi.fn() } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({ useCurrencyConverter: () => ({ convertFiat: (n: number) => n, getCurrencySymbol: () => '$' }) }));
vi.mock('@/shared/composables/useCnightDustRegistration', () => ({ DUST_MAPPING_VALIDATOR: {} }));
vi.mock('@/modules/dashboard/dialogs/TransactionDetailsDialog.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/modules/dashboard/dialogs/BitcoinTransactionDetailsDialog.vue', () => ({ default: { template: '<div />' } }));

import TransactionsCard from './TransactionsCard.vue';
import { walletStore } from '@/stores/walletStore';

enableAutoUnmount(afterEach);

async function renderRow(config: Record<string, unknown>) {
  walletStore.config = config as typeof walletStore.config;
  walletStore.transactions = [{
    id: 'received', pending: false, tx_timestamp: Math.floor(Date.now() / 1000) - 60,
    ada: 10_000_000, sentAmount: 0, receivedAmount: 10_000_000,
    assets: [], sentAssets: [], receivedAssets: [], utxo: { inputs: [], outputs: [] },
  }] as unknown as typeof walletStore.transactions;
  const wrapper = mount(TransactionsCard, { global: {
    config: { globalProperties: mockGlobalProperties({ $route: { path: '/transactions' }, $t: (key: string) => key }) },
    stubs: { 'v-tooltip': true, 'v-menu': true, 'v-pagination': true },
  } });
  await vi.waitFor(() => expect(wrapper.find('[data-id="received"]').exists()).toBe(true));
  return wrapper.find('[data-id="received"]');
}

describe('transaction row value', () => {
  it('shows the value under the amount', async () => {
    const row = await renderRow({ currency: 'usd' });

    expect(row.find('.tx-row__fiat').text()).toBe('+ $5');
  });

  it('leaves it out for plain ADA, balances hidden or not', async () => {
    const row = await renderRow({ currency: 'ada' });
    expect(row.find('.tx-row__amount').text()).toContain('10');
    expect(row.find('.tx-row__fiat').exists()).toBe(false);

    walletStore.config.hideBalances = true;
    await Vue.nextTick();
    expect(row.find('.tx-row__fiat').exists()).toBe(false);
  });
});
