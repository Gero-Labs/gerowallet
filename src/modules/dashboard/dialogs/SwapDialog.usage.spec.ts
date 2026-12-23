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
vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({
  default: {
    name: 'BaseDialog',
    props: ['isOpen'],
    render(this: Vue.ComponentPublicInstance) {
      return Vue.h('div', this.$slots['default']?.() || []);
    },
  },
}));
vi.mock('@/modules/swap/components/GeroSwapEmbed.vue', () => ({
  default: { name: 'GeroSwapEmbed', props: ['tokenIn', 'tokenOut', 'context'], render: () => Vue.h('div') },
}));

const opens = (): number => pushed.filter((e) => e.type === 'feature_open' && e.subject === 'swap').length;

async function mountDialog(isOpen: boolean) {
  vi.resetModules();
  const SwapDialog = (await import('./SwapDialog.vue')).default;
  return mount(SwapDialog, { props: { isOpen }, global: { stubs: { 'v-card-text': true } } });
}

beforeEach(() => { pushed.length = 0; });

describe('SwapDialog usage counters', () => {
  it('counts an open each time the dialog opens: open, close and reopen is two', async () => {
    const wrapper = await mountDialog(false);
    expect(opens()).toBe(0);
    await wrapper.setProps({ isOpen: true });
    await wrapper.setProps({ isOpen: false });
    await wrapper.setProps({ isOpen: true });
    expect(opens()).toBe(2);
  });

  it('counts one open for a dialog mounted already open', async () => {
    await mountDialog(true);
    await Vue.nextTick();
    expect(opens()).toBe(1);
  });

  it('counts nothing for a re-render while open', async () => {
    const wrapper = await mountDialog(true);
    await wrapper.setProps({ buyTokenUnit: 'token-unit' });
    await wrapper.setProps({ sellTokenUnit: 'lovelace' });
    wrapper.vm.$forceUpdate();
    await Vue.nextTick();
    expect(opens()).toBe(1);
  });
});
