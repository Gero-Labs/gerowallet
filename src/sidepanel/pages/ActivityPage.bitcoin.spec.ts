// Side-panel activity for a Bitcoin wallet: its rows share walletStore.transactions with Cardano,
// but count satoshis. They were shown as lovelace, so 0.0025 BTC read "₳0.25".
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import * as Vue from 'vue';
import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/walletStore', () => ({
  walletStore: Vue.reactive({ transactions: [] as unknown[], loggedWallet: { chain: 'Bitcoin', network: 'Testnet' } }),
}));
vi.mock('@/stores/midnightStore', () => ({ midnightStore: Vue.reactive({ transactions: [] }) }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../components/flows/TxDetailSheet.vue', () => ({ default: Vue.defineComponent({ render() { return Vue.h('div'); } }) }));

import ActivityPageSfc from './ActivityPage.vue';
import { walletStore } from '@/stores/walletStore';

const ActivityPage = ActivityPageSfc as unknown as Parameters<typeof mount>[0];
const store = walletStore as unknown as { transactions: unknown[]; loggedWallet: { chain: string; network: string } };

const rowOf = (overrides: Record<string, unknown>) => {
  store.transactions = [{ id: 'aa', tx_timestamp: 1_758_000_000, ada: 0, assets: [], pending: false, ...overrides }];
  return mount(ActivityPage, {
    global: { config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) }, stubs: { 'v-icon': true } },
  }).find('.tx-item');
};

describe('side-panel activity: Bitcoin rows', () => {
  beforeEach(() => { store.loggedWallet = { chain: 'Bitcoin', network: 'Testnet' }; });

  it('shows a received amount in bitcoin, to the satoshi', () => {
    const row = rowOf({ ada: 250_000, type: 'receive' });
    expect(row.find('.tx-amount-col').text()).toBe('+0.00250000 tBTC');
    expect(row.text()).toContain('transactions.receivedFunds');
  });

  it('shows a small send, which had rounded to 0', () => {
    const row = rowOf({ ada: -1_141, type: 'send' });
    expect(row.find('.tx-amount-col').text()).toBe('−0.00001141 tBTC');
    expect(row.text()).toContain('transactions.sentFunds');
  });

  it('names the mainnet coin BTC', () => {
    store.loggedWallet = { chain: 'Bitcoin', network: 'Mainnet' };
    expect(rowOf({ ada: 100_000_000, type: 'receive' }).find('.tx-amount-col').text()).toBe('+1.00000000 BTC');
  });

  it('calls a transfer to itself what the dashboard calls it', () => {
    const row = rowOf({ ada: -141, type: 'self' });
    expect(row.text()).toContain('transactions.selfTransfer');
    expect(row.find('.tx-icon-wrapper').classes()).toContain('icon-neutral');
  });

  it('leaves Cardano rows in ada', () => {
    store.loggedWallet = { chain: 'Cardano', network: 'Mainnet' };
    expect(rowOf({ ada: 2_500_000 }).find('.tx-amount-col').text()).toBe('+₳2.5');
  });
});
