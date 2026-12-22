// The chart ends on a live point taken from the portfolio value. When the value history arrives
// before the token prices, that value is still the ADA-only part, so the chart was drawn ending
// on a cliff and stayed so until a timeframe or currency was picked. A jump in the value must
// redraw it; small drift must not re-fit the chart on every price poll.
import { mount, flushPromises } from '@vue/test-utils';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const setData = vi.fn();
  const chart = {
    applyOptions: vi.fn(),
    addSeries: vi.fn(() => ({ setData, applyOptions: vi.fn() })),
    timeScale: () => ({ fitContent: vi.fn() }),
    priceScale: () => ({ applyOptions: vi.fn() }),
    subscribeCrosshairMove: vi.fn(),
    remove: vi.fn(),
  };
  return { setData, chart };
});

vi.mock('lightweight-charts', () => ({ createChart: vi.fn(() => h.chart), AreaSeries: {} }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return { walletStore: reactive({ loggedWallet: { id: 1, chain: 'Cardano', network: 'Mainnet', baseAddress: 'addr1' }, config: {} }) };
});
vi.mock('@/utils/networks', () => ({ default: { resolveCurrencySymbol: () => '₳' } }));
vi.mock('@/utils/assets', () => ({ default: { walletSvg: '' } }));
vi.mock('@/shared/utils/filters', () => ({ default: { shortenStringWithEllipsis: (s: string) => s } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/components/CopyButton.vue', () => ({ default: { name: 'CopyButton', render: () => null } }));
vi.mock('@/shared/components/OdometerCounter.vue', () => ({ default: { name: 'OdometerCounter', render: () => null } }));

import PortfolioChart from './PortfolioChart.vue';
import { walletStore } from '@/stores/walletStore';

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

beforeEach(() => {
  vi.useFakeTimers();
  h.setData.mockClear();
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1100);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A week of hourly values around 26,000 ADA, the newest an hour old (so a live point is added). */
function history(): [number, number][] {
  const now = Date.now();
  return Array.from({ length: 24 }, (_, i) => [now - (24 - i) * 3_600_000, 26_000 + i] as [number, number]);
}

async function renderChart(portfolioValueAda: number, overrides: Record<string, unknown> = {}) {
  const series = history();
  const wrapper = mount(PortfolioChart, {
    props: {
      chartData: series, chartDataUsd: series, chartDataFiat: series, fiatSymbol: '¥', loading: false, progressiveLoading: true,
      portfolioValueAda, portfolioValueUsd: portfolioValueAda / 2, portfolioValueFiat: portfolioValueAda * 80, ...overrides,
    },
    global: {
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
      stubs: { 'v-icon': true, 'v-tooltip': true, 'v-progress-circular': true, 'v-btn': true, 'v-menu': true, 'v-list': true, 'v-list-item': true, 'v-chip': true },
    },
    attachTo: document.body,
  });
  await flushPromises();
  await vi.advanceTimersByTimeAsync(200);
  await flushPromises();
  return wrapper;
}

const drawnTail = () => {
  const data = h.setData.mock.calls.at(-1)?.[0] as { value: number }[] | undefined;
  return data?.at(-1)?.value;
};

describe('PortfolioChart live tail', () => {
  it('redraws when the portfolio value jumps after the history was drawn', async () => {
    const wrapper = await renderChart(771); // ADA only: the token prices are not in yet
    expect(drawnTail()).toBe(771);

    await wrapper.setProps({ portfolioValueAda: 26_176 });
    await flushPromises();

    expect(drawnTail()).toBe(26_176);
    wrapper.unmount();
  });

  it('does not redraw for small drift', async () => {
    const wrapper = await renderChart(26_176);
    const draws = h.setData.mock.calls.length;

    await wrapper.setProps({ portfolioValueAda: 26_200 });
    await flushPromises();

    expect(h.setData.mock.calls.length).toBe(draws);
    wrapper.unmount();
  });
});

describe('PortfolioChart currencies', () => {
  const symbol = (wrapper: Awaited<ReturnType<typeof renderChart>>) => wrapper.find('.currency-symbol').text();
  const counter = (wrapper: Awaited<ReturnType<typeof renderChart>>) => wrapper.findComponent({ name: 'OdometerCounter' }).vm.$attrs;
  afterEach(() => { walletStore.config = {} as typeof walletStore.config; });

  it('cycles through ADA, USD and the chosen fiat, yen without decimals', async () => {
    const wrapper = await renderChart(1000);
    const seen = [symbol(wrapper)];
    for (let i = 0; i < 3; i++) {
      await wrapper.find('.portfolio-amount').trigger('click');
      seen.push(symbol(wrapper));
      if (symbol(wrapper) === '¥') expect(counter(wrapper)).toMatchObject({ value: 80_000, format: 'int' });
    }

    expect(seen).toEqual(['₳', '$', '¥', '₳']);
    wrapper.unmount();
  });

  it('leaves the fiat out while its rate is unknown: no series, no value', async () => {
    const wrapper = await renderChart(1000, { chartDataFiat: [], portfolioValueFiat: 0, fiatSymbol: undefined });
    const seen = [symbol(wrapper)];
    for (let i = 0; i < 2; i++) {
      await wrapper.find('.portfolio-amount').trigger('click');
      seen.push(symbol(wrapper));
    }

    expect(seen).toEqual(['₳', '$', '₳']);
    wrapper.unmount();
  });

  it('has only ADA in plain ADA, also when chosen while another currency is shown', async () => {
    const wrapper = await renderChart(1000);
    await wrapper.find('.portfolio-amount').trigger('click');
    expect(symbol(wrapper)).toBe('$');

    walletStore.config = { currency: 'ada' } as typeof walletStore.config;
    await flushPromises();
    expect(symbol(wrapper)).toBe('₳');
    await wrapper.find('.portfolio-amount').trigger('click');
    expect(symbol(wrapper)).toBe('₳');
    expect(wrapper.find('.portfolio-amount').classes()).not.toContain('clickable');
    wrapper.unmount();
  });
});
