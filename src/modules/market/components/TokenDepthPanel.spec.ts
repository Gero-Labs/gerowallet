// The drawer's Depth tab: ONE AMM / Orders toggle, beside the pool picker (or alone when the
// token has one pool), drives the source shared by the depth chart and the order book table.
// Neither the chart nor the table renders a toggle of its own. Real English copy.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { i18nPlugin } from '@/plugins/i18n';
import type { LiquidityPool, OrderBook } from '@/api/market-api';

const api = vi.hoisted(() => ({ getPoolsByToken: vi.fn(), getOrderBook: vi.fn(), getSimulatedOrderBook: vi.fn() }));
vi.mock('@/api/market-api', () => ({ default: api }));
vi.mock('lightweight-charts', () => ({ createChart: vi.fn(), AreaSeries: {} }));
vi.mock('@/modules/market/composables/useNativeCurrency', async () => {
  const { ref } = await import('vue');
  return { useNativeCurrency: () => ({ currencySymbol: ref('₳'), currencyTicker: ref('ADA') }) };
});

import TokenDepthPanel from './TokenDepthPanel.vue';
import DepthChart from './DepthChart.vue';
import OrderBookTable from './OrderBookTable.vue';

enableAutoUnmount(afterEach);

const pool = (poolId: string, tvlAda: number): LiquidityPool => ({
  poolId, dex: 'MINSWAP_V2', tvlAda, tokenAPolicyId: '', tokenAAssetName: '', tokenAReserve: 0, tokenBPolicyId: 'p',
  tokenBAssetName: 'n', tokenBReserve: 0, price: 1, feePercent: 0.3, updatedAt: '',
});
const book = (poolId: string, levels: number): OrderBook => ({
  poolId, dex: 'MINSWAP_V2', tokenA: '', tokenB: '', currentPrice: 1, tvlAda: 1,
  bids: Array.from({ length: levels }, (_, i) => ({ price: 1 - i / 100, size: 1e6, depthPercent: 1 })),
  asks: [],
});

beforeEach(() => {
  Object.values(api).forEach(fn => fn.mockReset());
  api.getOrderBook.mockImplementation(async (poolId: string) => book(poolId, 2));
  api.getSimulatedOrderBook.mockImplementation(async (poolId: string) => book(poolId, 4));
});

async function render() {
  const wrapper = mount(TokenDepthPanel, {
    props: { policyId: 'p'.repeat(56), assetName: '4e' },
    global: { plugins: [createTestVuetify(), i18nPlugin] },
  });
  await flushPromises();
  return wrapper;
}

describe('TokenDepthPanel source toggle', () => {
  it('renders exactly one toggle, none inside the chart or the table, with translated labels', async () => {
    api.getPoolsByToken.mockResolvedValue([pool('big', 900), pool('small', 10)]);
    const wrapper = await render();

    expect(wrapper.findAll('.v-btn-toggle, [role="radiogroup"]')).toHaveLength(1);
    expect(wrapper.getComponent(DepthChart).find('.v-btn-toggle, [role="radiogroup"]').exists()).toBe(false);
    expect(wrapper.getComponent(OrderBookTable).find('.v-btn-toggle, [role="radiogroup"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="token-depth-source"]').attributes('aria-label')).toBe('Depth');
    expect(wrapper.get('[data-test="token-depth-source-amm"]').text()).toBe('AMM');
    expect(wrapper.get('[data-test="token-depth-source-orders"]').text()).toBe('Orders');
    // It sits in the same row as the pool picker.
    const controls = wrapper.get('[data-test="token-depth-controls"]');
    expect(controls.find('[data-test="token-depth-pool"]').exists()).toBe(true);
    expect(controls.find('[data-test="token-depth-source"]').exists()).toBe(true);
  });

  it('still shows the toggle for a token with one pool (no picker)', async () => {
    api.getPoolsByToken.mockResolvedValue([pool('only', 900)]);
    const wrapper = await render();
    expect(wrapper.find('[data-test="token-depth-pool"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="token-depth-source"]')).toHaveLength(1);
  });

  it('drives the book shared by the chart and the table: real by default, simulated once picked', async () => {
    api.getPoolsByToken.mockResolvedValue([pool('only', 900)]);
    const wrapper = await render();
    // Resting orders: the real book first.
    expect(api.getOrderBook).toHaveBeenCalledTimes(1);
    expect(api.getSimulatedOrderBook).not.toHaveBeenCalled();
    expect(wrapper.getComponent(OrderBookTable).props('orderBook')?.bids).toHaveLength(2);

    await wrapper.get('[data-test="token-depth-source-amm"]').trigger('click');
    await flushPromises();
    expect(api.getSimulatedOrderBook).toHaveBeenCalledWith('only', expect.any(Number));
    expect(wrapper.getComponent(OrderBookTable).props('orderBook')?.bids).toHaveLength(4);
    expect(wrapper.getComponent(DepthChart).props('orderBook')?.bids).toHaveLength(4);
  });
});
