// History's Ledger / Tax switch on the account Transactions page: behind `isTaxViewEnabled`
// (off: no switch, and `?view=tax` shows the ledger), Cardano accounts only, `?view=tax` naming the
// view, and a live flip of the flag taking the page back to the ledger.
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import * as Vue from 'vue';
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils';
import { createRouter, createMemoryHistory } from 'vue-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/walletStore', () => ({
  walletStore: Vue.reactive({ loggedWallet: { id: 1, chain: 'Cardano', network: 'Mainnet' } as Record<string, unknown>, transactions: [], utxos: [] }),
}));
vi.mock('@/stores/midnightStore', () => ({ midnightStore: Vue.reactive({ transactions: [] as unknown[], utxos: [] }) }));
vi.mock('@/stores/featureFlagsStore', () => {
  const flags = Vue.reactive({ isTaxViewEnabled: false });
  return { featureFlagsStore: { state: { flags }, isTaxViewEnabled: () => flags.isTaxViewEnabled === true } };
});
vi.mock('@/shared/composables/useFeatureNotifications', () => ({ isFeatureNew: () => false, markFeatureAsSeen: () => {} }));

const { blank } = vi.hoisted(() => ({ blank: { render: () => Vue.h('div') } }));
vi.mock('@/modules/tax/AccountTaxPanel.vue', () => ({
  default: { name: 'AccountTaxPanelStub', emits: ['view'], render: () => Vue.h('div', { 'data-test': 'account-tax' }) },
}));
vi.mock('@/modules/dashboard/components/TransactionsCard.vue', () => ({ default: { render: () => Vue.h('div', { class: 'tx-card' }) } }));
vi.mock('@/shared/components/TransactionDetails.vue', () => ({ default: blank }));
vi.mock('@/modules/transactions/components/UtxosTable.vue', () => ({ default: blank }));
vi.mock('@/modules/transactions/components/UtxoDetail.vue', () => ({ default: blank }));
vi.mock('@/shared/dialogs/ReportDialog.vue', () => ({ default: blank }));
vi.mock('@/modules/transactions/components/MidnightTransactionsList.vue', () => ({ default: blank }));
vi.mock('@/modules/transactions/components/MidnightUtxosTable.vue', () => ({ default: blank }));
vi.mock('@/modules/transactions/components/MidnightUtxoDetail.vue', () => ({ default: blank }));
vi.mock('@/modules/transactions/components/MidnightTransactionDetails.vue', () => ({ default: blank }));
vi.mock('@/modules/transactions/components/BitcoinTransactionDetails.vue', () => ({ default: blank }));
vi.mock('@/modules/transactions/components/BitcoinUtxosTable.vue', () => ({ default: blank }));
vi.mock('@/modules/transactions/components/BitcoinUtxoDetail.vue', () => ({ default: blank }));
vi.mock('@/modules/transactions/components/SolanaTransactionsList.vue', () => ({ default: blank }));
vi.mock('@/modules/transactions/components/SolanaTransactionDetails.vue', () => ({ default: blank }));
vi.mock('@/shared/components/NotificationDot.vue', () => ({
  default: { render(this: Vue.ComponentPublicInstance) { return Vue.h('span', this.$slots['default']?.()); } },
}));

import TransactionsSfc from './Transactions.vue';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';

enableAutoUnmount(afterEach);

async function mountPage(query: Record<string, string> = {}) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/transactions', component: TransactionsSfc }] });
  await router.push({ path: '/transactions', query });
  await router.isReady();
  const wrapper = mount({ render: () => Vue.h(Vue.resolveComponent('RouterView')) }, {
    global: { plugins: [router], config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) }, stubs: { 'v-icon': true } },
  });
  await flushPromises();
  return { wrapper, router };
}

const ledgerShown = (wrapper: ReturnType<typeof mount>) => (wrapper.find('.tx-split').element as HTMLElement).style.display !== 'none';

describe('Transactions page, History › Tax', () => {
  beforeEach(() => {
    featureFlagsStore.state.flags.isTaxViewEnabled = false;
    walletStore.loggedWallet = { id: 1, chain: 'Cardano', network: 'Mainnet' };
  });

  it('flag off: no switch, and ?view=tax shows the ledger', async () => {
    const { wrapper } = await mountPage({ view: 'tax' });
    expect(wrapper.find('[data-test="history-view-switch"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="account-tax"]').exists()).toBe(false);
    expect(ledgerShown(wrapper)).toBe(true);
  });

  it('flag on: the switch opens Tax by the route, and the panel\'s own switch comes back to the ledger', async () => {
    featureFlagsStore.state.flags.isTaxViewEnabled = true;
    const { wrapper, router } = await mountPage();
    expect(wrapper.find('[data-test="history-view-switch"]').exists()).toBe(true);
    await wrapper.find('[data-test="history-view-tax"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query['view']).toBe('tax');
    expect(wrapper.find('[data-test="account-tax"]').exists()).toBe(true);
    expect(ledgerShown(wrapper)).toBe(false);
    // In the Tax view the panel carries the switch.
    expect(wrapper.find('[data-test="history-view-switch"]').exists()).toBe(false);

    wrapper.findComponent({ name: 'AccountTaxPanelStub' }).vm.$emit('view', 'ledger');
    await flushPromises();
    expect(router.currentRoute.value.query['view']).toBeUndefined();
    expect(ledgerShown(wrapper)).toBe(true);
  });

  it('flag on: a Bitcoin wallet gets no switch, and ?view=tax shows its ledger', async () => {
    featureFlagsStore.state.flags.isTaxViewEnabled = true;
    walletStore.loggedWallet = { id: 2, chain: 'Bitcoin', network: 'Mainnet' };
    const { wrapper } = await mountPage({ view: 'tax' });
    expect(wrapper.find('[data-test="history-view-switch"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="account-tax"]').exists()).toBe(false);
  });

  it('a live flip off takes the Tax view back to the ledger', async () => {
    featureFlagsStore.state.flags.isTaxViewEnabled = true;
    const { wrapper } = await mountPage({ view: 'tax' });
    expect(wrapper.find('[data-test="account-tax"]').exists()).toBe(true);
    featureFlagsStore.state.flags.isTaxViewEnabled = false;
    await flushPromises();
    expect(wrapper.find('[data-test="account-tax"]').exists()).toBe(false);
    expect(ledgerShown(wrapper)).toBe(true);
  });
});
