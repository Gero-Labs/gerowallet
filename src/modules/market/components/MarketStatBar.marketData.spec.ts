import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { ref } from 'vue';
import { createTestVuetify } from '../../../../test/helpers/vuetify';
import { i18nPlugin } from '@/plugins/i18n';
import type { AssetFlow, DexSwap } from '@/api/market-terminal-api';
import type { MarketToken } from '../composables/useMarketData';

// The stat bar's Net inflow and Largest trade columns: shown only when their data is ready, and
// only for tokens the market list knows (so they have a ticker and open the drawer).

const extras = vi.hoisted(() => ({ inflows: [] as AssetFlow[], largeTrades: [] as DexSwap[] }));
vi.mock('@/modules/market/composables/useMarketTableData', () => ({
  useMarketTableData: () => ({ inflows: ref(extras.inflows), largeTrades: ref(extras.largeTrades) }),
}));
vi.mock('@/modules/market/composables/useNativeCurrency', () => ({ useNativeCurrency: () => ({ currencySymbol: 'ADA' }) }));

import MarketStatBar from './MarketStatBar.vue';

enableAutoUnmount(afterEach);

const token = (unit: string, change24h: number, volume24h: number): MarketToken => ({
  unit, rowKey: unit, name: unit, ticker: unit.toUpperCase(), img: '', verified: true, price: 1, priceAda: 1, priceEur: 1,
  change1h: 0, change24h, change7d: 0, volume24h, mcap: null, tvl: null, liquidity: 0, holders: null,
  isNew: false, policyLocked: false, fingerprint: '', decimals: 0,
});
const tokens = [token('snek', 5, 900), token('hosky', -3, 500), token('min', 1, 100)];
const flow = (assetId: string, netFlowAda: number): AssetFlow => ({
  assetId, netFlowAda, buyVolumeAda: 0, sellVolumeAda: 0, buys: 0, sells: 0, buyers: 0, sellers: 0, bySize: [],
});
const trade = (assetId: string, volumeAda: number): DexSwap => ({ assetId, volumeAda } as DexSwap);

const render = () => mount(MarketStatBar, {
  props: { tokens },
  global: { plugins: [createTestVuetify(), i18nPlugin] },
});

describe('MarketStatBar: market-data columns', () => {
  beforeEach(() => {
    extras.inflows = [];
    extras.largeTrades = [];
  });

  it('adds nothing while the routes are not ready', () => {
    const wrapper = render();
    expect(wrapper.find('[data-testid="stat-net-inflow"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="stat-largest-trade"]').exists()).toBe(false);
    expect(wrapper.findAll('.stat-divider')).toHaveLength(3);
  });

  it('shows the known token with the largest inflow, and opens it', async () => {
    extras.inflows = [flow('unlisted', 99_000), flow('hosky', 25_000), flow('min', 1_000)];
    const wrapper = render();
    const col = wrapper.get('[data-testid="stat-net-inflow"]');
    expect(col.get('.stat-ticker').text()).toBe('HOSKY');
    expect(col.get('.stat-value').text()).toBe('+25.0K ADA');
    await col.get('.stat-ticker').trigger('click');
    expect(wrapper.emitted('token-click')?.[0]).toEqual(['hosky']);
    await wrapper.get('.expand-btn').trigger('click');
    const rows = wrapper.get('[data-testid="stat-net-inflow"]').findAll('button.stat-expand-row');
    expect(rows.map(r => r.find('.ticker').text())).toEqual(['MIN']);
    await rows[0]!.trigger('click');
    expect(wrapper.emitted('token-click')?.[1]).toEqual(['min']);
  });

  it('shows the largest trade of a known token', () => {
    extras.largeTrades = [trade('unlisted', 500_000), trade('snek', 120_000), trade('min', 60_000)];
    const col = render().get('[data-testid="stat-largest-trade"]');
    expect(col.get('.stat-ticker').text()).toBe('SNEK');
    expect(col.get('.stat-value').text()).toBe('120.0K ADA');
  });

  it('hides a pick when none of its tokens is in the market list', () => {
    extras.inflows = [flow('unlisted', 99_000)];
    extras.largeTrades = [trade('unlisted', 500_000)];
    const wrapper = render();
    expect(wrapper.find('[data-testid="stat-net-inflow"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="stat-largest-trade"]').exists()).toBe(false);
  });
});
