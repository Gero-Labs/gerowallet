import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({ sign: vi.fn() }));
vi.mock('@/api/moonpay-api', () => ({ REGION_RESTRICTED: 'region-restricted', default: { moonPaySign: mocks.sign } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../composables/useChainContext', () => ({
  useChainContext: () => ({ themeColors: { value: { primary: '#fff' } } }),
}));
vi.mock('@/stores/walletStore', async () => ({
  walletStore: (await import('vue')).reactive({ loggedWallet: { chain: 'Cardano', baseAddress: 'fixture-address' } }),
}));

import BuySellSheet from './BuySellSheet.vue';

async function chooseBuy() {
  const wrapper = mount(BuySellSheet, {
    props: { modelValue: true },
    global: {
      mocks: { $t: (key: string) => key },
      stubs: { BottomSheet: { template: '<div><slot /></div>' }, 'v-icon': true, 'v-btn': true, 'v-progress-circular': true },
    },
  });
  await wrapper.findAll('.choice-card')[0]!.trigger('click');
  await flushPromises();
  return wrapper;
}

describe('BuySellSheet', () => {
  beforeEach(() => { mocks.sign.mockReset(); });

  it('opens no widget and says so when the region is restricted', async () => {
    mocks.sign.mockResolvedValue('region-restricted');
    const wrapper = await chooseBuy();
    expect(wrapper.find('iframe').exists()).toBe(false);
    expect(wrapper.findAll('.choice-card')).toHaveLength(2);
    expect(wrapper.get('[role="alert"]').text()).toBe('wallet.moonpayRegionRestricted');
  });

  it('still opens the unsigned widget, with a warning, on any other signing failure', async () => {
    mocks.sign.mockResolvedValue('{"status":500}');
    const wrapper = await chooseBuy();
    expect(wrapper.find('iframe').exists()).toBe(true);
    expect(wrapper.get('[role="alert"]').text()).toBe('wallet.moonpaySigningWarning');
  });
});
