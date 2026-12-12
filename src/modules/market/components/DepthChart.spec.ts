// The Depth tab's chart in both themes: bids and asks drawn in the theme's tokens (dark exactly as
// before), and a live theme flip re-colouring the drawn chart in place, axes and both series.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { nextTick, type Ref } from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { i18nPlugin } from '@/plugins/i18n';
import type { OrderBook } from '@/api/market-api';

const lwc = vi.hoisted(() => {
  const series = () => ({ setData: vi.fn(), applyOptions: vi.fn() });
  const made: ReturnType<typeof series>[] = [];
  const chart = {
    addSeries: vi.fn(() => { const s = series(); made.push(s); return s; }),
    applyOptions: vi.fn(),
    timeScale: () => ({ fitContent: vi.fn() }),
    remove: vi.fn(),
  };
  return { chart, made, createChart: vi.fn(() => chart) };
});
vi.mock('lightweight-charts', () => ({ createChart: lwc.createChart, AreaSeries: {} }));
vi.mock('@/modules/market/composables/useNativeCurrency', async () => {
  const { ref } = await import('vue');
  return { useNativeCurrency: () => ({ currencySymbol: ref('₳'), currencyTicker: ref('ADA') }) };
});
vi.mock('@/shared/appearance/useAppearance', async () => {
  const { ref } = await import('vue');
  return { resolvedTheme: ref<'dark' | 'light'>('dark') };
});

import { resolvedTheme } from '@/shared/appearance/useAppearance';
import DepthChart from './DepthChart.vue';

enableAutoUnmount(afterEach);

const theme = resolvedTheme as unknown as Ref<'dark' | 'light'>;
const root = document.documentElement;
// What tokens.css gives each theme (the light block points both at the status colours).
const setTokens = (up: string, down: string) => {
  root.style.setProperty('--g-perps-up', up);
  root.style.setProperty('--g-error-bright', down);
};

const book: OrderBook = {
  poolId: 'p', dex: 'MINSWAP_V2', tokenA: '', tokenB: '', currentPrice: 1, tvlAda: 1,
  bids: [{ price: 0.99, size: 2e6, depthPercent: 1 }, { price: 0.98, size: 1e6, depthPercent: 1 }],
  asks: [{ price: 1.01, size: 1e6, depthPercent: 1 }, { price: 1.02, size: 3e6, depthPercent: 1 }],
};

async function render() {
  const wrapper = mount(DepthChart, {
    props: { orderBook: book, loading: false },
    global: { plugins: [createTestVuetify(), i18nPlugin] },
  });
  await flushPromises();
  return wrapper;
}

describe('DepthChart colours', () => {
  beforeEach(() => {
    lwc.made.length = 0;
    lwc.createChart.mockClear();
    lwc.chart.addSeries.mockClear();
    lwc.chart.applyOptions.mockClear();
    theme.value = 'dark';
    setTokens('#26FAB0', '#FF5252');
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0; });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 400 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    root.style.removeProperty('--g-perps-up');
    root.style.removeProperty('--g-error-bright');
  });

  it('draws bids and asks in the dark colours it always had', async () => {
    await render();
    expect(lwc.createChart).toHaveBeenCalledTimes(1);
    const [bid, ask] = lwc.chart.addSeries.mock.calls.map(call => (call as unknown[])[1]);
    expect(bid).toMatchObject({ lineColor: '#26FAB0', topColor: 'rgba(38,250,176,0.3)', bottomColor: 'rgba(38,250,176,0.02)' });
    expect(ask).toMatchObject({ lineColor: '#FF5252', topColor: 'rgba(255,82,82,0.3)', bottomColor: 'rgba(255,82,82,0.02)' });
  });

  it('opened in light, draws in the light status colours', async () => {
    theme.value = 'light';
    setTokens('#12703F', '#C4281C');
    await render();
    const [bid, ask] = lwc.chart.addSeries.mock.calls.map(call => (call as unknown[])[1]);
    expect(bid).toMatchObject({ lineColor: '#12703F', topColor: 'rgba(18,112,63,0.3)' });
    expect(ask).toMatchObject({ lineColor: '#C4281C', topColor: 'rgba(196,40,28,0.3)' });
  });

  it('re-colours the drawn chart in place when the theme flips', async () => {
    await render();
    const [bidSeries, askSeries] = lwc.made;
    setTokens('#12703F', '#C4281C');
    theme.value = 'light';
    await nextTick();
    expect(lwc.createChart).toHaveBeenCalledTimes(1);
    expect(lwc.chart.applyOptions).toHaveBeenCalledWith(expect.objectContaining({ layout: { textColor: '#3C4955' } }));
    expect(bidSeries.applyOptions).toHaveBeenLastCalledWith({
      lineColor: '#12703F', topColor: 'rgba(18,112,63,0.3)', bottomColor: 'rgba(18,112,63,0.02)',
    });
    expect(askSeries.applyOptions).toHaveBeenLastCalledWith({
      lineColor: '#C4281C', topColor: 'rgba(196,40,28,0.3)', bottomColor: 'rgba(196,40,28,0.02)',
    });

    setTokens('#26FAB0', '#FF5252');
    theme.value = 'dark';
    await nextTick();
    expect(lwc.chart.applyOptions).toHaveBeenLastCalledWith(expect.objectContaining({ layout: { textColor: '#D1D4DC' } }));
    expect(bidSeries.applyOptions).toHaveBeenLastCalledWith(expect.objectContaining({ lineColor: '#26FAB0' }));
    expect(askSeries.applyOptions).toHaveBeenLastCalledWith(expect.objectContaining({ lineColor: '#FF5252' }));
  });
});
