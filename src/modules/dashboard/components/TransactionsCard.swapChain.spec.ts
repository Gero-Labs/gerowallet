import { mockGlobalProperties } from '@test/helpers/globalProperties';
vi.mock('@/modules/market/composables/useMarketData', () => ({ getTokenByUnit: () => undefined }));
vi.mock('vue-router', () => ({ useRoute: () => ({ path: '/transactions', query: {} }), useRouter: () => ({ push: vi.fn() }) }));
import * as Vue from 'vue';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({
  transactions: [], loggedWallet: { chain: 'Cardano', network: 'Mainnet' }, keys: {}, contacts: {}, config: {},
}) }));
vi.mock('@/stores/networkStore', () => ({ networkStore: Vue.reactive({ assets: {} }) }));
vi.mock('@/stores/loading', () => ({ loadingState: Vue.reactive({ loadingTxs: false }) }));
vi.mock('@/stores/priceStore', () => ({ priceStore: Vue.reactive({ adaUsd: null }) }));
vi.mock('@/api/blockchain-api', () => ({ default: { getPoolById: vi.fn() } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({ useCurrencyConverter: () => ({ convertFiat: (n: number) => n, getCurrencySymbol: () => '$' }) }));
vi.mock('@/modules/dashboard/dialogs/TransactionDetailsDialog.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/modules/dashboard/dialogs/BitcoinTransactionDetailsDialog.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/modules/dashboard/components/StackedTokens.vue', () => ({ default: { template: '<div />' } }));

import TransactionsCard from './TransactionsCard.vue';
import { walletStore } from '@/stores/walletStore';

// Mainnet: Minswap's Forward Adapter order and a SundaeSwap V4 order with the owner's stake.
const ADAPTER = 'addr1wy89d4r2fru4clh4zpwjxqq5992r47kd9yl9cnhcal5lmkqj79n85';
const SUNDAE_V4 = 'addr1zyr7ktasnkwavcpcwr8xlpxglpgxyjg4y9eamux80u0s0mr7ma82zsm3cr8wwdpqd88sktlgjx4944uj6qw8ynt4694qampjyz';
const OWN = 'addr1qownaddress';
const BATCHER = 'addr1qbatcher';

const spend = (hash: string, address: string) => ({
  address, tx_hash: hash, output_index: 0, collateral: false, reference: false,
  amount: [{ unit: 'lovelace', quantity: '2000000' }],
});
const out = (address: string) => ({ address, amount: [{ unit: 'lovelace', quantity: '2000000' }] });

const now = Math.floor(Date.now() / 1000);
const step = (hash: string, ago: number, inputs: ReturnType<typeof spend>[], outputs: string[], ada: number) => ({
  id: hash, tx_hash: hash, pending: false, tx_timestamp: now - ago, ada, sentAmount: 0, receivedAmount: 0,
  assets: [], sentAssets: [], receivedAssets: [],
  utxo: { inputs, outputs: outputs.map(out) },
  body: { inputs: [], outputs: [] },
});

function mountHistory() {
  return mount(TransactionsCard, { global: { config: { globalProperties: mockGlobalProperties({ $route: { path: '/transactions' }, $t: (key: string) => key }) }, stubs: {
      'v-tooltip': { template: '<span><slot name="activator" :on="{}" :attrs="{}" /></span>' },
      'v-menu': true, 'v-select': true, 'v-text-field': true, 'v-pagination': true,
    } } });
}

describe('swap chains in History', () => {
  it('shows the steps of one order as one row that opens to them', async () => {
    walletStore.transactions = [
      step('fill', 10, [spend('forward', SUNDAE_V4), spend('x1', BATCHER)], [OWN, BATCHER], 13.5),
      step('forward', 20, [spend('place', ADAPTER), spend('x2', BATCHER)], [SUNDAE_V4, BATCHER], 0),
      step('place', 30, [spend('w0', OWN)], [ADAPTER, OWN], -8.2),
    ] as never;
    const wrapper = mountHistory();
    try {
      await vi.waitFor(() => expect(wrapper.find('.tx-row--chain').exists()).toBe(true));
      const chain = wrapper.find('.tx-row--chain');
      expect(chain.text()).toContain('transactions.swap');
      expect(chain.text()).toContain('transactions.swapSteps');
      expect(wrapper.find('[data-id="forward"]').exists()).toBe(false);

      await chain.find('button').trigger('click');
      await vi.waitFor(() => expect(wrapper.findAll('.tx-row--step')).toHaveLength(3));
      expect(chain.find('button').attributes('aria-expanded')).toBe('true');
    } finally {
      wrapper.unmount();
    }
  });
});
