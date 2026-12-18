// The 24h row is laid out before the ticker arrives, so the card keeps its height when it does.
import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import * as Vue from 'vue';
import { mockGlobalProperties } from '@test/helpers/globalProperties';

const prices = vi.hoisted(() => ({ store: null as null | { btcUsd: unknown } }));
vi.mock('@/stores/priceStore', async () => {
  const { reactive } = await import('vue');
  prices.store = reactive({ btcUsd: null });
  return { priceStore: prices.store };
});
vi.mock('@/api/kraken-api', () => ({
  default: { fetchBtcOhlc: vi.fn(async () => []), fetchBtcTicker: vi.fn(() => new Promise(() => undefined)) },
}));
vi.mock('@/modules/portfolio/components/PriceHeroCard.vue', () => ({
  default: { name: 'PriceHeroCardStub', setup: (_p: unknown, { slots }: { slots: Vue.Slots }) => () => Vue.h('div', slots['stats']?.()) },
}));

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import BitcoinPriceChart from './BitcoinPriceChart.vue';

function mountChart() {
  return mount(BitcoinPriceChart, {
    global: { config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } },
  });
}

describe('BitcoinPriceChart 24h row', () => {
  it('holds the row with placeholders while the ticker loads, then shows the values in their place', async () => {
    const wrapper = mountChart();
    expect(wrapper.findAll('.btc-stats__item')).toHaveLength(3);
    expect(wrapper.findAll('dd.btc-stats__pending')).toHaveLength(3);

    prices.store!.btcUsd = { lastPrice: 44_599, high24h: 46_455.4, low24h: 44_160.3, volume24h: 6_100, priceChangePercentage: -1.7 };
    await Vue.nextTick();
    expect(wrapper.findAll('.btc-stats__item')).toHaveLength(3);
    expect(wrapper.findAll('dd.btc-stats__pending')).toHaveLength(0);
    expect(wrapper.text()).toContain('BTC');
    wrapper.unmount();
  });
});
