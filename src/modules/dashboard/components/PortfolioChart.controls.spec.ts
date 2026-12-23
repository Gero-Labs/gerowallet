// The chart's two segmented controls (GSegmented): the timeframe and the ADA-only / All mode.
// They keep what the old pills did: the same labels, the saved choice, and the same events.
import * as Vue from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  chart: {
    applyOptions: () => undefined,
    addSeries: () => ({ setData: () => undefined, applyOptions: () => undefined }),
    timeScale: () => ({ fitContent: () => undefined }),
    priceScale: () => ({ applyOptions: () => undefined }),
    subscribeCrosshairMove: () => undefined,
    remove: () => undefined,
  },
}));

vi.mock('lightweight-charts', () => ({ createChart: vi.fn(() => h.chart), AreaSeries: {} }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return { walletStore: reactive({ loggedWallet: { id: 7, chain: 'Cardano', network: 'Mainnet', baseAddress: 'addr1' }, config: {} }) };
});
vi.mock('@/utils/networks', () => ({ default: { resolveCurrencySymbol: () => '₳' } }));
vi.mock('@/utils/assets', () => ({ default: { walletSvg: '' } }));
vi.mock('@/shared/utils/filters', () => ({ default: { shortenStringWithEllipsis: (s: string) => s } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/components/CopyButton.vue', () => ({ default: { name: 'CopyButton', render: () => null } }));
vi.mock('@/shared/components/OdometerCounter.vue', () => ({ default: { name: 'OdometerCounter', render: () => null } }));

import PortfolioChart from './PortfolioChart.vue';

// Renders the tooltip's activator, so the mode control it wraps is on the page.
const TooltipWithActivator = { setup(_: unknown, { slots }: Vue.SetupContext) { return () => slots['activator']?.({ props: {} }); } };

async function renderChart(props: Record<string, unknown> = {}) {
  const wrapper = mount(PortfolioChart, {
    props: { chartData: [], chartDataUsd: [], chartDataEur: [], loading: false, ...props },
    global: {
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
      stubs: { 'v-icon': true, 'v-tooltip': TooltipWithActivator, 'v-progress-circular': true, 'v-btn': true, 'v-menu': true, 'v-list': true, 'v-list-item': true, 'v-chip': true, 'v-spacer': true },
    },
    attachTo: document.body,
  });
  await flushPromises();
  return wrapper;
}

type Wrapper = Awaited<ReturnType<typeof renderChart>>;
const group = (wrapper: Wrapper, label: string) => wrapper.get(`[role="radiogroup"][aria-label="${label}"]`);
const radio = (wrapper: Wrapper, label: string, text: string) => {
  const found = group(wrapper, label).findAll('[role="radio"]').find((r) => r.text() === text || r.attributes('aria-label') === text);
  if (!found) throw new Error(`no radio ${text}`);
  return found;
};

beforeEach(() => { localStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('PortfolioChart controls', () => {
  it('offers the five timeframes as one radio group, the saved one checked', async () => {
    localStorage.setItem('portfolioTab_7', 'MONTH');
    const wrapper = await renderChart();
    const radios = group(wrapper, 'transactions.dateRange').findAll('[role="radio"]');
    expect(radios.map((r) => r.text())).toEqual(['24H', '7D', '1M', '3M', '1Y']);
    expect(radios.map((r) => r.attributes('aria-checked'))).toEqual(['false', 'false', 'true', 'false', 'false']);
    wrapper.unmount();
  });

  it('asks for the chosen timeframe and remembers it', async () => {
    const wrapper = await renderChart();
    expect(radio(wrapper, 'transactions.dateRange', '7D').attributes('aria-checked')).toBe('true');
    await radio(wrapper, 'transactions.dateRange', '1Y').trigger('click');
    expect(wrapper.emitted('timeframe-change')).toEqual([['1y']]);
    expect(localStorage.getItem('portfolioTab_7')).toBe('YEAR');
    expect(radio(wrapper, 'transactions.dateRange', '1Y').attributes('aria-checked')).toBe('true');
    wrapper.unmount();
  });

  it('switches to ADA only from the ₳ option, named for what it shows', async () => {
    const wrapper = await renderChart();
    const ada = radio(wrapper, 'dashboard.portfolio', 'dashboard.adaOnly');
    expect(ada.text()).toBe('₳');
    expect(radio(wrapper, 'dashboard.portfolio', 'dashboard.all').attributes('aria-checked')).toBe('true');
    await ada.trigger('click');
    expect(wrapper.emitted('mode-change')).toEqual([[true]]);
    expect(localStorage.getItem('portfolioMode_7')).toBe('ada-only');
    expect(ada.attributes('aria-checked')).toBe('true');
    wrapper.unmount();
  });

  it('shows no mode control when the chart is locked to ADA', async () => {
    const wrapper = await renderChart({ adaOnly: true });
    expect(wrapper.find('[role="radiogroup"][aria-label="dashboard.portfolio"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
