import * as Vue from 'vue';
import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The real counter module, with only the network queue and the gate replaced: what is pushed is what would be sent.
const pushed = vi.hoisted(() => [] as Array<{ type: string; subject?: string }>);
vi.mock('@/services/usageCounters/beaconQueue', () => ({
  createBeaconQueue: () => ({ push: (event: { type: string; subject?: string }) => pushed.push(event) }),
}));
vi.mock('@/services/usageCounters/usageSwitch', () => ({
  browserPrivacySignal: () => false,
  usageEndpoint: () => 'https://backend.test',
  usageAllowed: async () => true,
}));
vi.mock('@/services/usageCounters/usagePageContext', () => ({
  usagePageContext: () => ({ surface: 'dashboard', chain: 'cardano', network: 'mainnet', locale: 'en-US', version: '2.9.0', browser: 'chrome', os: 'windows' }),
  setUsageSurface: () => undefined,
}));
vi.mock('@/modules/swap/components/GeroSwapEmbed.vue', () => ({
  default: { name: 'GeroSwapEmbed', props: ['context'], render: () => Vue.h('div') },
}));

const opens = (): number => pushed.filter((e) => e.type === 'feature_open' && e.subject === 'swap').length;

beforeEach(() => { pushed.length = 0; });

describe('Swap page usage counters', () => {
  it('counts an open on every visit of the kept-alive page, and none for a re-render', async () => {
    vi.resetModules();
    const Swap = (await import('./Swap.vue')).default;
    const Other = { name: 'OtherPage', render: () => Vue.h('div') };
    // The router's <keep-alive> (RouteContent.vue): leaving the page deactivates it, coming back activates it.
    const Host = Vue.defineComponent({
      props: { page: { type: String, required: true } },
      setup(props) {
        return () => Vue.h(Vue.KeepAlive, null, [props.page === 'swap' ? Vue.h(Swap) : Vue.h(Other)]);
      },
    });
    const wrapper = mount(Host, { props: { page: 'swap' }, global: { mocks: { $t: (key: string) => key }, stubs: ['v-row', 'v-col', 'v-card', 'v-card-title', 'v-card-text'] } });
    await Vue.nextTick();
    expect(opens()).toBe(1);
    wrapper.findComponent(Swap).vm.$forceUpdate();
    await Vue.nextTick();
    expect(opens()).toBe(1);
    await wrapper.setProps({ page: 'other' });
    await wrapper.setProps({ page: 'swap' });
    await Vue.nextTick();
    expect(opens()).toBe(2);
  });
});
