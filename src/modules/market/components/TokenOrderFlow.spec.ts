import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach } from 'vitest';
import { createTestVuetify } from '@test/helpers/vuetify';

const api = vi.hoisted(() => ({ getFlows: vi.fn() }));
vi.mock('@/api/market-terminal-api', () => ({ default: api }));
vi.mock('./BuySellVolume.vue', () => ({ default: { props: ['policyId', 'assetName'], template: '<div data-test="buy-sell-volume" />' } }));
vi.mock('@/modules/market/composables/useNativeCurrency', async () => {
  const { ref } = await import('vue');
  return { useNativeCurrency: () => ({ currencySymbol: ref('₳'), currencyTicker: ref('ADA') }) };
});

import TokenOrderFlow from './TokenOrderFlow.vue';
import { resetTokenRouteAvailability } from '@/modules/market/composables/useTokenRouteAvailability';

const POLICY = 'a'.repeat(56);
const NAME = '4e';

enableAutoUnmount(afterEach);
beforeEach(() => {
  api.getFlows.mockReset();
  resetTokenRouteAvailability();
});

function render() {
  return mount(TokenOrderFlow, {
    props: { policyId: POLICY, assetName: NAME },
    global: { plugins: [createTestVuetify()], mocks: { $t: (key: string) => key } },
  });
}

describe('TokenOrderFlow', () => {
  it("keeps today's buy-vs-sell bar, untouched, while the flows route is unavailable", async () => {
    api.getFlows.mockResolvedValue({ state: 'unavailable', status: 404 });
    const wrapper = render();
    await flushPromises();
    const bar = wrapper.get('[data-test="buy-sell-volume"]');
    expect(bar.attributes()).not.toHaveProperty('class');
    expect(wrapper.find('[data-test="token-order-flow"]').exists()).toBe(false);
  });

  it('replaces the bar with the order flow once the route answers', async () => {
    api.getFlows.mockResolvedValue({
      state: 'ready',
      data: {
        window: '24h', from: 0, to: 1, sort: 'net', total: null,
        tokens: [{
          assetId: POLICY + NAME, buyVolumeAda: 750, sellVolumeAda: 250, netFlowAda: 500, buys: 9, sells: 3, buyers: 7, sellers: 2,
          bySize: [{ bucket: '<1k', buyVolumeAda: 750, sellVolumeAda: 250, netFlowAda: 500, trades: 12 }],
        }],
      },
    });
    const wrapper = render();
    await flushPromises();
    expect(wrapper.find('[data-test="buy-sell-volume"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="flow-buy-pct"]').text()).toBe('75%');
    expect(wrapper.get('[data-test="flow-sell-pct"]').text()).toBe('25%');
    const net = wrapper.get('[data-test="flow-net"]');
    expect(net.text()).toBe('▲ 50.0%');
    expect(net.classes()).toContain('delta-up');
    expect(wrapper.findAll('[data-test="flow-size-row"]')).toHaveLength(1);

    await wrapper.get('[data-test="flow-window-30d"]').trigger('click');
    await flushPromises();
    expect(api.getFlows).toHaveBeenLastCalledWith({ assetId: POLICY + NAME, window: '30d' });
  });
});
