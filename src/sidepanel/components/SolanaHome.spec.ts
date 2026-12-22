// The panel's Solana home: Gero Sync's SOL balance (never a made-up 0), SOL pinned
// above the SPL tokens it holds, Send/Receive passed up, and hidden balances masked.
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import * as Vue from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/walletStore', () => ({
  walletStore: Vue.reactive({
    loggedWallet: { chain: 'Solana', network: 'Devnet', publicKey: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk' },
    config: { hideBalances: false },
    solana: { lamports: null as string | null, tokens: null as unknown[] | null },
  }),
}));
vi.mock('@/utils/networks', () => ({ default: { resolveCurrencyTicker: () => 'SOL' } }));
vi.mock('@/assets/svg/solana.svg', () => ({ default: 'solana.svg' }));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (usd: number) => usd, getCurrencySymbol: () => '$' }),
}));
vi.mock('./QuickActions.vue', () => ({
  default: Vue.defineComponent({
    emits: ['action'],
    setup(_props, { emit }) {
      return () => Vue.h('button', { 'data-test': 'qa-send', onClick: () => emit('action', 'send') });
    },
  }),
}));

// Staking reads Nexus: its own spec covers it.
vi.mock('./SolanaStakingSection.vue', () => ({ default: Vue.defineComponent({ render: () => Vue.h('div') }) }));

import SolanaHomeSfc from './SolanaHome.vue';
import { walletStore } from '@/stores/walletStore';
import { resetSolanaTokenInfoForTests, setSolanaTokenInfoApiForTests } from '@/shared/composables/useSolanaTokenInfo';
import { SOLANA_WRAPPED_SOL_MINT, type SolanaTokenInfo } from '@/chains/solana/solanaTokenInfo';

const SolanaHome = SolanaHomeSfc as unknown as Parameters<typeof mount>[0];
const store = walletStore as unknown as {
  loggedWallet: { network: string };
  config: { hideBalances: boolean };
  solana: { lamports: string | null; tokens: unknown[] | null };
};
const MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const FAKE = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const tokenInfo = (mint: string, extra: Partial<SolanaTokenInfo>): SolanaTokenInfo => ({
  mint, symbol: null, name: null, decimals: 6, image: null, priceUsd: null, stale: false, ...extra,
});
const answers: Record<string, SolanaTokenInfo> = {
  [SOLANA_WRAPPED_SOL_MINT]: tokenInfo(SOLANA_WRAPPED_SOL_MINT, { symbol: 'SOL', decimals: 9, priceUsd: 100 }),
  [MINT]: tokenInfo(MINT, { symbol: 'USDC', name: 'USD Coin', image: 'https://example.com/usdc.png', priceUsd: 1 }),
  [FAKE]: tokenInfo(FAKE, { symbol: 'USDC', name: 'USD Coin', priceUsd: 1 }),
};
const getTokenInfo = vi.fn(async (mints: string[]) => mints.map((m) => answers[m] ?? null));

function render() {
  return mount(SolanaHome, {
    global: { config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) }, stubs: { 'v-icon': true } },
  });
}

enableAutoUnmount(afterEach);

describe('SolanaHome', () => {
  beforeEach(() => {
    resetSolanaTokenInfoForTests();
    localStorage.clear();
    getTokenInfo.mockClear();
    setSolanaTokenInfoApiForTests(() => ({ getTokenInfo }));
    store.loggedWallet.network = 'Devnet';
    store.config.hideBalances = false;
    store.solana = { lamports: null, tokens: null };
  });

  it('says the balance is loading until Gero Sync reports, never 0', () => {
    const wrapper = render();
    expect(wrapper.text()).toContain('solana.balanceLoading');
    expect(wrapper.find('[data-test="sol-home-balance-value"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('solana.devnetNotice');
  });

  it('shows SOL pinned first, then only the tokens it holds', () => {
    store.solana = {
      lamports: '1500000000',
      tokens: [
        { mint: MINT, amount: '2500000', decimals: 6 },
        { mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', amount: '0', decimals: 6 },
      ],
    };
    const wrapper = render();
    expect(wrapper.get('[data-test="sol-home-balance-value"]').text()).toBe('1.5');
    const rows = wrapper.findAll('[data-test="sol-home-tokens"] li');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain('assets.solana');
    expect(rows[1].text()).toContain('2.5');
    expect(rows[1].get('a').attributes('href')).toBe(`https://solscan.io/account/${MINT}?cluster=devnet`);
    expect(wrapper.text()).not.toContain('solana.noTokens');
  });

  it('masks every amount when balances are hidden, and drops the devnet notice on mainnet', () => {
    store.loggedWallet.network = 'Mainnet';
    store.config.hideBalances = true;
    store.solana = { lamports: '1500000000', tokens: [{ mint: MINT, amount: '2500000', decimals: 6 }] };
    const wrapper = render();
    expect(wrapper.text()).not.toContain('1.5');
    expect(wrapper.text()).not.toContain('2.5');
    expect(wrapper.text()).not.toContain('$');
    expect(wrapper.text()).not.toContain('solana.devnetNotice');
  });

  it('on Mainnet names each token, shows its logo and value, and marks a lookalike', async () => {
    store.loggedWallet.network = 'Mainnet';
    store.solana = {
      lamports: '1500000000',
      tokens: [{ mint: MINT, amount: '2500000', decimals: 6 }, { mint: FAKE, amount: '1000000', decimals: 6 }],
    };
    const wrapper = render();
    await flushPromises();
    expect(getTokenInfo).toHaveBeenCalledTimes(1);

    const rows = wrapper.findAll('[data-test="sol-home-token"]');
    expect(rows).toHaveLength(2);
    const real = rows.find((r) => r.find('a').attributes('href')?.includes(MINT))!;
    const fake = rows.find((r) => r.find('a').attributes('href')?.includes(FAKE))!;
    expect(real.get('[data-test="sol-token-name"]').text()).toBe('USD Coin');
    expect(real.find('img').exists()).toBe(true);
    expect(real.text()).toContain('$2.50');
    expect(real.find('[data-test="sol-token-lookalike"]').exists()).toBe(false);
    expect(fake.get('[data-test="sol-token-lookalike"]').text()).toContain('solana.token.lookalike');
    // The mint stays on screen beside the name.
    expect(fake.text()).toContain('9WzD…AWWM');
    // SOL 1.5 × $100 + $2.50 + $1.00
    expect(wrapper.get('[data-test="sol-home-fiat"]').text()).toBe('$153.50');
  });

  it('on Devnet asks for no token info and shows no value', async () => {
    store.solana = { lamports: '1500000000', tokens: [{ mint: MINT, amount: '2500000', decimals: 6 }] };
    const wrapper = render();
    await flushPromises();
    expect(getTokenInfo).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="sol-home-fiat"]').exists()).toBe(false);
  });

  it('passes the quick actions up to the page', async () => {
    const wrapper = render();
    await wrapper.get('[data-test="qa-send"]').trigger('click');
    expect(wrapper.emitted('action')).toEqual([['send']]);
  });
});
