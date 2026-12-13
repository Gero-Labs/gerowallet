import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { ref } from 'vue';
import { createTestVuetify } from '../../../../test/helpers/vuetify';
import i18n, { i18nPlugin } from '@/plugins/i18n';
import type { MarketToken } from '../composables/useMarketData';

// The market table's extra columns (organic share, RSI, net flow), the new-listing chip and the
// "no value" dash for unknown changes.

vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: { chain: 'Cardano', network: 'Mainnet', stakeAddress: 'stake_fixture' }, config: {}, tokens: {} } }));
vi.mock('@/modules/market/composables/useWatchlist', () => ({ useWatchlist: () => ({ isWatched: () => false, toggleWatchlist: vi.fn() }) }));
const columns = vi.hoisted(() => ({ visible: [] as string[] }));
vi.mock('@/modules/market/composables/useColumnPreferences', () => ({ useColumnPreferences: () => ({ isColumnVisible: (key: string) => columns.visible.includes(key) }) }));
const readiness = vi.hoisted(() => ({ rsi: false, flows: false }));
vi.mock('@/modules/market/composables/useMarketTableData', () => ({
  useMarketTableData: () => ({ rsiReady: ref(readiness.rsi), flowsReady: ref(readiness.flows) }),
}));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({ useCurrencyConverter: () => ({ convertFiat: (value: number) => value, getCurrencySymbol: () => '$' }) }));
vi.mock('@/modules/market/composables/useNativeCurrency', () => ({ useNativeCurrency: () => ({ currencySymbol: 'ADA' }) }));
vi.mock('@/utils/networks', () => ({ default: { resolveCurrencyImage: () => '' } }));
vi.mock('@/shared/composables/useCnightDustRegistration', () => ({ CNIGHT_ASSETS: {}, isDustLineDismissed: () => false, dismissDustLineFor: vi.fn() }));
vi.mock('@/modules/dashboard/components/DustGenerationLine.vue', () => ({ default: { template: '<div />' } }));

import MarketTokenTable from './MarketTokenTable.vue';

enableAutoUnmount(afterEach);

function token(ticker: string, mcap: number, overrides: Partial<MarketToken> = {}): MarketToken {
  return { unit: ticker, rowKey: ticker, name: ticker, ticker, img: '', verified: false, price: 1, priceAda: 1, priceEur: 1,
    change1h: 0, change24h: 0, change7d: 0, volume24h: 0, mcap, tvl: null, liquidity: 0, holders: 0,
    isNew: false, policyLocked: false, fingerprint: '', decimals: 6, ...overrides };
}
const render = (tokens: MarketToken[], showHoldingsColumns = false) => mount(MarketTokenTable, {
  props: { tokens, showHoldingsColumns },
  global: { plugins: [createTestVuetify(), i18nPlugin] },
});
const headerTitles = (wrapper: ReturnType<typeof render>) => wrapper.findAll('thead th').map(th => th.text());
const row = (wrapper: ReturnType<typeof render>, ticker: string) =>
  wrapper.findAll('tbody tr').find(tr => tr.find('.token-ticker').text() === ticker)!;
const cell = (wrapper: ReturnType<typeof render>, ticker: string, title: string) => {
  const index = headerTitles(wrapper).indexOf(title);
  expect(index).toBeGreaterThanOrEqual(0);
  return row(wrapper, ticker).findAll('td')[index]!;
};

describe('market table: market-data columns', () => {
  beforeEach(() => {
    columns.visible = [];
    readiness.rsi = false;
    readiness.flows = false;
  });

  it('shows the dash, not 0.0%, for an unknown change', () => {
    columns.visible = ['change1h', 'change7d', 'change30d'];
    const wrapper = render([
      token('ADA', 0, { isNative: true, change1h: null, change7d: null, change30d: null }),
      token('KNOWN', 1, { change1h: 0, change7d: 2.5, change30d: -1 }),
    ]);
    for (const title of [i18n.t('market.change1h'), i18n.t('market.change7d'), i18n.t('market.change30d')]) {
      expect(cell(wrapper, 'ADA', title).text()).toBe('—');
    }
    expect(cell(wrapper, 'KNOWN', i18n.t('market.change1h')).text()).toBe('0.0%');
    expect(cell(wrapper, 'KNOWN', i18n.t('market.change7d')).text()).toBe('2.5%');
  });

  it('marks new listings in the market views only', () => {
    const market = render([token('FRESH', 2, { isNew: true }), token('OLD', 1)]);
    expect(row(market, 'FRESH').find('[data-testid="market-new-badge"]').text()).toBe(i18n.t('common.new'));
    expect(row(market, 'OLD').find('[data-testid="market-new-badge"]').exists()).toBe(false);
    const holdings = render([token('FRESH', 2, { isNew: true })], true);
    expect(holdings.find('[data-testid="market-new-badge"]').exists()).toBe(false);
  });

  it('shows the organic share as a percent, the dash when unknown, and sorts by it', async () => {
    columns.visible = ['organicShare24h'];
    const wrapper = render([
      token('HALF', 3, { organicShare24h: 0.5 }),
      token('NONE', 2, { organicShare24h: null }),
      token('MOST', 1, { organicShare24h: 0.875 }),
    ]);
    const title = i18n.t('market.organicShare');
    expect(cell(wrapper, 'HALF', title).text()).toBe('50%');
    expect(cell(wrapper, 'MOST', title).text()).toBe('87.5%');
    expect(cell(wrapper, 'NONE', title).text()).toBe('—');
    const header = wrapper.findAll('thead th').find(th => th.text() === title)!;
    await header.trigger('click');
    await header.trigger('click');
    expect(wrapper.findAll('.token-ticker').map(t => t.text())).toEqual(['MOST', 'HALF', 'NONE']);
  });

  it('keeps market-only columns out of the holdings view', () => {
    columns.visible = ['organicShare24h', 'rsi1h', 'netFlowAda24h'];
    readiness.rsi = true;
    readiness.flows = true;
    const titles = headerTitles(render([token('A', 1)], true));
    expect(titles).not.toContain(i18n.t('market.organicShare'));
    expect(titles).not.toContain(i18n.t('market.rsi'));
    expect(titles).not.toContain(i18n.t('market.netFlow24h'));
  });

  it('adds RSI and net flow only once their routes are ready', () => {
    columns.visible = ['rsi1h', 'netFlowAda24h'];
    const hidden = headerTitles(render([token('A', 1)]));
    expect(hidden).not.toContain(i18n.t('market.rsi'));
    expect(hidden).not.toContain(i18n.t('market.netFlow24h'));

    readiness.rsi = true;
    readiness.flows = true;
    const wrapper = render([
      token('HOT', 3, { rsi1h: 74.6, netFlowAda24h: 12_345, flowBuyers24h: 40, flowSellers24h: 12 }),
      token('MID', 2, { rsi1h: 50, netFlowAda24h: -800 }),
      token('OUT', 1),
    ]);
    const rsi = i18n.t('market.rsi');
    const flow = i18n.t('market.netFlow24h');
    expect(cell(wrapper, 'HOT', rsi).text()).toBe('75');
    expect(cell(wrapper, 'HOT', rsi).find('.market-rsi--extreme').exists()).toBe(true);
    expect(cell(wrapper, 'MID', rsi).find('.market-rsi--extreme').exists()).toBe(false);
    expect(cell(wrapper, 'OUT', rsi).text()).toBe('—');
    expect(cell(wrapper, 'HOT', flow).text()).toBe('+12.3K ADA');
    expect(cell(wrapper, 'HOT', flow).find('.delta-up').exists()).toBe(true);
    expect(cell(wrapper, 'MID', flow).text()).toBe('-800 ADA');
    expect(cell(wrapper, 'MID', flow).find('.delta-down').exists()).toBe(true);
    expect(cell(wrapper, 'OUT', flow).text()).toBe('—');
  });
});
