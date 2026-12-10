// The card's market views as rendered: the Orders table (open first, a row opens its token, the
// wallet's amounts masked with hidden balances, "Manage orders in Swap" opens the Swap dialog) and
// the Liquidity view (nothing without positions, dust left out and counted, the share as a
// percent, everything masked with hidden balances). Real English copy.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { i18nPlugin } from '@/plugins/i18n';
import type { DexOrder } from '@/api/market-terminal-api';

const { PKH, POLICY, SNEK } = vi.hoisted(() => {
  const policy = 'cd'.repeat(28);
  return { PKH: 'ab'.repeat(28), POLICY: policy, SNEK: `${policy}534e454b` };
});

const getOwnerOrders = vi.hoisted(() => vi.fn());
const getWalletHoldings = vi.hoisted(() => vi.fn());
vi.mock('@/api/market-terminal-api', () => ({ default: { getOwnerOrders }, MARKET_UNAVAILABLE_STATUSES: [403, 404, 405, 501] }));
vi.mock('@/api/market-api', () => ({ default: { getWalletHoldings } }));
vi.mock('@/shared/utils/resolver', () => ({ resolvePaymentKeyHash: () => ({ toString: () => PKH }) }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return {
    walletStore: reactive({
      loggedWallet: { chain: 'Cardano', network: 'Mainnet', baseAddress: 'addr1', stakeAddress: 'stake1u' },
      config: { hideBalances: false },
    }),
  };
});
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isSwapEnabled: () => true } }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/modules/market/composables/useMarketData', async () => {
  const { ref } = await import('vue');
  return { marketTokensRef: ref([{ unit: SNEK, ticker: 'SNEK', name: 'Snek', img: '', decimals: 0, price: 0 }]) };
});
vi.mock('@/modules/market/composables/useNativeCurrency', async () => {
  const { ref } = await import('vue');
  return { useNativeCurrency: () => ({ currencySymbol: ref('₳') }) };
});
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (v: number) => v, getCurrencySymbol: () => '$' }),
}));

import { walletStore } from '@/stores/walletStore';
import { resetMarketViewLiquidity } from '@/modules/market/composables/useMarketViewLiquidity';
import { useQuickActionDialogs } from '@/shared/composables/useQuickActionDialogs';
import MarketOrdersView from './MarketOrdersView.vue';
import MarketLiquidityView from './MarketLiquidityView.vue';

const quickActions = useQuickActionDialogs();

enableAutoUnmount(afterEach);

const global = { plugins: [createTestVuetify(), i18nPlugin], stubs: { ExplorerLink: true } };

function order(extra: Partial<DexOrder>): DexOrder {
  return {
    txHash: 'aa'.repeat(32), outputIndex: 0, dex: 'MINSWAP_V2', orderType: 'BUY', status: 'FILLED',
    executionType: 'LIMIT', offerPolicyId: '', offerAssetName: '', offerAmount: 10_000_000,
    requestPolicyId: POLICY, requestAssetName: '534e454b', requestAmount: 2_000, price: null,
    ownerPkh: null, destinationPaymentPkh: null, ownerAddress: null, ownerStakeAddress: null,
    contractAddress: null, slot: 1, blockNumber: 1, blockTime: 1_000, spentTxHash: null, spentSlot: null,
    spentBlockTime: null, aggregator: null, closedBy: null, cancellable: false,
    ...extra,
  };
}
const orderPage = (orders: DexOrder[]) => ({ state: 'ready', data: { orders, page: 0, size: 25, totalElements: orders.length, totalPages: 1 } });

beforeEach(() => {
  getOwnerOrders.mockReset();
  getWalletHoldings.mockReset();
  resetMarketViewLiquidity();
  walletStore.config.hideBalances = false;
  quickActions.closeDialog();
});

describe('MarketOrdersView', () => {
  async function render() {
    const wrapper = mount(MarketOrdersView, { global });
    await flushPromises();
    return wrapper;
  }

  it('lists open orders first and opens the token of a clicked row', async () => {
    getOwnerOrders.mockResolvedValue(orderPage([
      order({ txHash: 'f'.repeat(64), status: 'FILLED', blockTime: 900 }),
      order({ txHash: 'e'.repeat(64), status: 'OPEN', blockTime: 100 }),
    ]));
    const wrapper = await render();
    const rows = wrapper.findAll('tbody tr');
    expect(rows[0].text()).toContain('Open');
    expect(rows[1].text()).toContain('Filled');
    expect(rows[0].text()).toContain('ADA');
    expect(rows[0].text()).toContain('SNEK');
    expect(rows[0].text()).toContain('10 ADA');
    expect(rows[0].text()).toContain('2.0K SNEK');

    await rows[0].trigger('click');
    expect(wrapper.emitted('token-click')?.[0]).toEqual([SNEK]);
    expect(wrapper.find('[data-testid="orders-manage-link"]').text()).toContain('Manage orders in Swap');
  });

  it('opens the Swap dialog (the header quick action), not the Swap page', async () => {
    getOwnerOrders.mockResolvedValue(orderPage([order({ status: 'OPEN' })]));
    const wrapper = await render();
    expect(quickActions.state.activeDialog).toBeNull();
    await wrapper.get('[data-testid="orders-manage-link"]').trigger('click');
    expect(quickActions.state.activeDialog).toBe('SWAP');
  });

  it('masks the wallet\'s amounts while balances are hidden', async () => {
    walletStore.config.hideBalances = true;
    getOwnerOrders.mockResolvedValue(orderPage([order({ status: 'OPEN' })]));
    const wrapper = await render();
    expect(wrapper.get('[data-testid="orders-gives"]').text()).toBe('••••••');
  });

  it('renders nothing when the route is not served', async () => {
    getOwnerOrders.mockResolvedValue({ state: 'unavailable', status: 404 });
    const wrapper = await render();
    expect(wrapper.find('.market-view').exists()).toBe(false);
  });

  it('shows the empty state for a wallet without orders, filtered by the search box', async () => {
    getOwnerOrders.mockResolvedValue(orderPage([order({ status: 'OPEN' })]));
    const wrapper = mount(MarketOrdersView, { global, props: { searchTerm: 'hosky' } });
    await flushPromises();
    expect(wrapper.find('[data-testid="orders-empty"]').text()).toContain('This wallet has no DEX orders yet.');
  });
});

describe('MarketLiquidityView', () => {
  const position = { poolId: 'p1', dex: 'MINSWAP_V2', tokenAName: 'ADA', tokenBName: 'SNEK', lpHeld: 1, lpShare: 0.0125, underlyingA: 100, underlyingB: 5_000, valueAda: 200 };
  const dust = (poolId: string, valueAda: number | null) => ({
    ...position, poolId, tokenBName: poolId.toUpperCase(), lpShare: 0.00000001, underlyingA: 0.00001, underlyingB: 0.00001, valueAda,
  });

  it('renders nothing without positions, with only dust, or when the read fails', async () => {
    getWalletHoldings.mockResolvedValueOnce({ lpPositions: [], lpValueAda: 0 });
    const empty = mount(MarketLiquidityView, { global });
    await flushPromises();
    expect(empty.find('[data-testid="liquidity-view"]').exists()).toBe(false);

    resetMarketViewLiquidity();
    getWalletHoldings.mockResolvedValueOnce({ lpPositions: [dust('a', 0.0001), dust('b', null)], lpValueAda: 0.0001 });
    const onlyDust = mount(MarketLiquidityView, { global });
    await flushPromises();
    expect(onlyDust.find('[data-testid="liquidity-view"]').exists()).toBe(false);

    resetMarketViewLiquidity();
    getWalletHoldings.mockRejectedValueOnce(new Error('500'));
    const failed = mount(MarketLiquidityView, { global });
    await flushPromises();
    expect(failed.find('[data-testid="liquidity-view"]').exists()).toBe(false);
  });

  it('lists only positions worth 1 ADA or more, biggest first, and says how many dust ones it left out', async () => {
    getWalletHoldings.mockResolvedValue({
      lpPositions: [dust('d1', 0), { ...position, poolId: 'small', tokenBName: 'HOSKY', valueAda: 1.5 }, dust('d2', 0.0001), position, dust('d3', null)],
      lpValueAda: 201.5,
    });
    const wrapper = mount(MarketLiquidityView, { global });
    await flushPromises();
    const rows = wrapper.findAll('[data-testid="liquidity-row"]');
    expect(rows.map(r => r.find('td').text())).toEqual(['ADA / SNEK', 'ADA / HOSKY']);
    expect(wrapper.get('[data-testid="liquidity-dust-note"]').text()).toBe('3 positions under 1 ₳ not shown');
    // The listed rows only (200 + 1.5), compact-formatted: the dust is not in the total.
    expect(wrapper.get('[data-testid="liquidity-total"]').text()).toBe('Total: 202 ₳');
  });

  it('filters by the card\'s search box', async () => {
    getWalletHoldings.mockResolvedValue({ lpPositions: [position, { ...position, poolId: 'p2', tokenBName: 'HOSKY', valueAda: 5 }], lpValueAda: 205 });
    const wrapper = mount(MarketLiquidityView, { global, props: { searchTerm: 'hosky' } });
    await flushPromises();
    expect(wrapper.findAll('[data-testid="liquidity-row"]')).toHaveLength(1);
    expect(wrapper.get('[data-testid="liquidity-row"]').text()).toContain('HOSKY');
  });

  it('shows the pool share as a percent, the pooled tokens and the value, and says it is outside the total', async () => {
    getWalletHoldings.mockResolvedValue({ lpPositions: [position], lpValueAda: 200 });
    const wrapper = mount(MarketLiquidityView, { global });
    await flushPromises();
    expect(wrapper.get('[data-testid="liquidity-share"]').text()).toBe('1.25%');
    expect(wrapper.get('[data-testid="liquidity-pooled"]').text()).toBe('100 ADA + 5.0K SNEK');
    expect(wrapper.get('[data-testid="liquidity-value"]').text()).toBe('200 ₳');
    expect(wrapper.text()).toContain('not added to your portfolio total');
    expect(wrapper.find('[data-testid="liquidity-dust-note"]').exists()).toBe(false);
  });

  it('masks share, amounts, value and total while balances are hidden', async () => {
    walletStore.config.hideBalances = true;
    getWalletHoldings.mockResolvedValue({ lpPositions: [position], lpValueAda: 200 });
    const wrapper = mount(MarketLiquidityView, { global });
    await flushPromises();
    for (const id of ['liquidity-share', 'liquidity-pooled', 'liquidity-value']) {
      expect(wrapper.get(`[data-testid="${id}"]`).text()).toBe('••••••');
    }
    expect(wrapper.get('[data-testid="liquidity-total"]').text()).not.toContain('200');
  });
});
