// The card's headline is everything the wallet holds: unconfirmed coins (a send's change) are
// the user's too, only not spendable yet, which a line under it says.
import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { mockGlobalProperties } from '@test/helpers/globalProperties';

const state = vi.hoisted(() => ({ store: null as null | Record<string, unknown> }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  state.store = reactive({
    loggedWallet: { chain: 'Bitcoin', network: 'Testnet', baseAddress: 'tb1qaddress' },
    bitcoinBalance: null,
    config: { hideBalances: false },
  });
  return { walletStore: state.store };
});
vi.mock('@/stores/priceStore', async () => {
  const { reactive } = await import('vue');
  return { priceStore: reactive({ btcUsd: { lastPrice: 50_000 } }) };
});
vi.mock('@/chains/bitcoin/bitcoinKeyManager', () => ({
  DEFAULT_BITCOIN_GAP_LIMIT: 20,
  deriveBitcoinAddress: (_xpub: string, _network: string, type: string, chain: number, index: number) => `tb-${type}-${chain}-${index}`,
}));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
vi.mock('@/utils/networks', () => ({ default: { resolveCurrencyTicker: () => 'tBTC' } }));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (usd: number) => usd, getCurrencySymbol: () => '$' }),
}));
vi.mock('@/shared/components/CopyButton.vue', () => ({ default: { name: 'CopyButtonStub', render: () => null } }));

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import BitcoinBalanceCard from './BitcoinBalanceCard.vue';

function mountCard(balance: { available: bigint; total: bigint }, hideBalances = false) {
  state.store!['bitcoinBalance'] = balance;
  state.store!['config'] = { hideBalances };
  return mount(BitcoinBalanceCard, {
    global: {
      config: {
        globalProperties: mockGlobalProperties({
          $t: (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key),
        }),
      },
      stubs: { 'v-btn': true, 'v-icon': true },
    },
  });
}

describe('BitcoinBalanceCard', () => {
  it('shows the address Receive shows: the first one after the last used', async () => {
    const before = state.store!['loggedWallet'];
    state.store!['loggedWallet'] = { chain: 'Bitcoin', network: 'Testnet', baseAddress: 'tb-segwit-0-0', publicKey: 'xpub', addressType: 'segwit' };
    state.store!['transactions'] = [{ inputs: [], outputs: [{ address: 'tb-segwit-0-2' }] }];
    const wrapper = mountCard({ available: 0n, total: 0n });
    await vi.waitFor(() => expect(wrapper.find('.btc-balance__address-value').text()).toBe('tb-segwit-0-3'), { timeout: 5000 });
    wrapper.unmount();
    state.store!['loggedWallet'] = before;
  });

  it('shows everything held, unconfirmed change included, and says what cannot be sent yet', () => {
    const wrapper = mountCard({ available: 0n, total: 301_433n });
    const text = wrapper.text();
    expect(text).toContain('common.balance');
    expect(text).not.toContain('common.available');
    expect(text).toContain('0.00301433');
    expect(text).toContain('bitcoin.satsValue:{"value":"301,433"}');
    expect(text).toContain('bitcoin.unconfirmedSpendLater:{"amount":"0.00301433 tBTC"}');
    wrapper.unmount();
  });

  it('has no pending line when everything is confirmed', () => {
    const wrapper = mountCard({ available: 311_574n, total: 311_574n });
    expect(wrapper.text()).toContain('0.00311574');
    expect(wrapper.text()).not.toContain('bitcoin.unconfirmedSpendLater');
    wrapper.unmount();
  });

  it('hides the pending amount with the balances', () => {
    const wrapper = mountCard({ available: 0n, total: 301_433n }, true);
    expect(wrapper.text()).not.toContain('0.00301433');
    expect(wrapper.text()).not.toContain('bitcoin.unconfirmedSpendLater');
    expect(wrapper.find('.btc-balance__pending .g-num').text()).toBe('••••');
    wrapper.unmount();
  });
});
