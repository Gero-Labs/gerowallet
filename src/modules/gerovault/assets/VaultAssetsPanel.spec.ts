// The vault's Assets tab (GV-97): every state the design canvas draws, from the holdings the
// valuation gives it. The valuation itself is tested in vaultHoldings.spec.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { I18nTStub } from '@test/helpers/i18nT';
import type { MarketToken } from '@/modules/market/composables/useMarketData';
import type { VaultBalance } from '@/modules/gerovault/detail/balance';
import type { VaultHoldings, VaultValueTotals } from './vaultHoldings';

const state = vi.hoisted(() => ({
  holdings: null as unknown,
  totals: null as unknown,
  hide: false,
  floors: new Map<string, number | null>(),
}));

vi.mock('./useVaultHoldings', async () => {
  const { computed: c } = await import('vue');
  return {
    useVaultHoldings: () => ({
      holdings: c(() => state.holdings),
      totals: c(() => state.totals),
      floorOf: (policy: string) => state.floors.get(policy) ?? null,
      hideBalances: c(() => state.hide),
      convertFiat: (usd: number) => usd,
      currencySymbol: () => '$',
    }),
  };
});

import VaultAssetsPanel from './VaultAssetsPanel.vue';

enableAutoUnmount(afterEach);

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const global = { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) }, components: { 'i18n-t': I18nTStub }, stubs: { RouterLink: true } };

const row = (over: Partial<MarketToken>): MarketToken => ({
  unit: 'lovelace', name: 'Cardano', ticker: 'ADA', img: '', verified: true, price: 0.45, priceAda: 1, priceEur: 0,
  change1h: 0, change24h: 2.1, change7d: 0, volume24h: 0, mcap: null, tvl: null, liquidity: 0, holders: null,
  isNew: false, policyLocked: true, fingerprint: '', decimals: 6, balance: 100, value: 45, isNative: true, ...over,
});

const POLICY = 'bb'.repeat(28);
const TOKEN = `${'aa'.repeat(28)}4f505342`;
const priced: VaultValueTotals = { usd: 45, ada: 100, change24hUsd: 1, change24hPercent: 2.1, unpriced: 1, priced: true };
const full: VaultHoldings = {
  tokens: [row({}), row({ unit: TOKEN, name: 'Ops budget', ticker: 'OPSB', verified: false, price: 0, value: 0, isNative: false, decimals: 0, balance: 5000 })],
  nfts: [{ policyId: POLICY, name: 'Harbor Keys', isHandle: false, count: 1, items: [{ unit: `${POLICY}01`, policyId: POLICY, assetNameHex: '01', name: 'Harbor Keys #0142', quantity: 1n, isScam: false }] }],
  nftCount: 1,
};
const balance = { lovelace: 100_000_000n, assets: [], utxoCount: 2, locked: [] } as unknown as VaultBalance;

function mountPanel(props: Record<string, unknown> = {}) {
  return mount(VaultAssetsPanel, { props: { state: 'ready', balance, detailsVisible: false, ...props }, global });
}

describe('the Assets tab', () => {
  beforeEach(() => {
    state.holdings = full;
    state.totals = priced;
    state.hide = false;
    state.floors = new Map([[POLICY, 120_000_000]]);
  });

  it('shows a skeleton while the coins are read, and a retry when they could not be', async () => {
    expect(mountPanel({ state: 'loading' }).find('[data-test="vault-assets-loading"]').exists()).toBe(true);
    const failed = mountPanel({ state: 'error' });
    expect(failed.find('[data-test="vault-assets-error"]').exists()).toBe(true);
    await failed.get('button').trigger('click');
    expect(failed.emitted('retry')).toHaveLength(1);
    expect(mountPanel({ state: 'unavailable' }).find('[data-test="vault-assets-unavailable"]').exists()).toBe(true);
  });

  it('values the vault, marks the unverified token and says what the total leaves out', () => {
    const wrapper = mountPanel();
    expect(wrapper.get('[data-test="vault-assets-total"]').text()).toBe('$45.00');
    expect(wrapper.findAll('[data-test="vault-assets-token"]')).toHaveLength(2);
    expect(wrapper.findAll('[data-test="vault-assets-unverified"]')).toHaveLength(1);
    // Built in the script, so the real English strings.
    expect(wrapper.get('[data-test="vault-assets-not-counted"]').text()).toContain('Tokens without a market price are not counted (1).');
    expect(wrapper.get('[data-test="vault-assets-not-counted"]').text()).toContain('NFTs are not included in the total');
  });

  it('keeps exact amounts and shows no value while prices are down', () => {
    state.totals = { usd: 0, ada: null, change24hUsd: null, change24hPercent: null, unpriced: 1, priced: false };
    const wrapper = mountPanel();
    expect(wrapper.get('[data-test="vault-assets-total"]').text()).toBe('—');
    expect(wrapper.find('[data-test="vault-assets-prices-down"]').exists()).toBe(true);
    // No row says "Not counted" when nothing could be priced: the value is unknown, not left out.
    expect(wrapper.text()).not.toContain('gerovault.assets.notCounted');
  });

  it('says the vault takes tokens and NFTs when it holds only ADA', () => {
    state.holdings = { tokens: [row({})], nfts: [], nftCount: 0 };
    expect(mountPanel().find('[data-test="vault-assets-ada-only"]').exists()).toBe(true);
  });

  it('shows NFTs by collection with the whole policy ID and the floor', async () => {
    const wrapper = mountPanel();
    await wrapper.get('[data-test="vault-assets-view-nfts"]').trigger('click');
    const collection = wrapper.get('[data-test="vault-assets-collection"]');
    expect(collection.text()).toContain('Harbor Keys');
    expect(collection.text()).toContain(POLICY);
    expect(wrapper.get('[data-test="vault-assets-floor"]').text()).toBe('Floor 120 ADA');
    expect(wrapper.findAll('[data-test="vault-assets-nft"]')).toHaveLength(1);
  });

  it('hides every value and quantity with the wallet\'s Hide balances', () => {
    state.hide = true;
    const wrapper = mountPanel();
    expect(wrapper.get('[data-test="vault-assets-total"]').text()).toBe('••••••');
    expect(wrapper.text()).not.toContain('$45.00');
  });

  it('lists coins locked by a datum apart from the holdings', () => {
    const locked = { ...balance, locked: [{ txId: 'a'.repeat(64), index: 0, lovelace: 4_200_000n, assets: [], datumHash: 'd'.repeat(64) }] } as unknown as VaultBalance;
    expect(mountPanel({ balance: locked }).get('[data-test="vault-assets-locked"]').text()).toContain('"count":1,"amount":"4.2"');
  });

  it('filters tokens by name or policy', async () => {
    const wrapper = mountPanel();
    await wrapper.get('[data-test="vault-assets-search"] input').setValue('opsb');
    expect(wrapper.findAll('[data-test="vault-assets-token"]')).toHaveLength(1);
  });
});

