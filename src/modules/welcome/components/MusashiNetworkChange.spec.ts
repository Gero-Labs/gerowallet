import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { expect, it, vi } from 'vitest';
import { Blockchain, Network } from '@/models/types';
import networks from '@/utils/networks';
import NetworkSelector from './NetworkSelector.vue';
import StepStart from './WalletOnboarding/steps/StepStart.vue';

vi.mock('@/utils/musashi', async original => ({
  ...await original<typeof import('@/utils/musashi')>(), MUSASHI_ENABLED: true,
}));
vi.mock('@/stores/featureFlagsStore', () => {
  const flags = {
    isBitcoinEnabled: () => false, isBitcoinMainnetEnabled: () => false, isSolanaEnabled: () => false,
    isGoogleWalletEnabled: () => false, isEternlImportEnabled: () => true,
  };
  return { default: flags, featureFlagsStore: flags };
});
vi.mock('@/stores/geroStore', () => ({ default: {}, geroStore: { wallets: {} } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: null, isLocked: false } }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));

it('clears the watch address and waits for onboarding to accept the network before offering imports', async () => {
  const main = networks.resolveNetwork(Blockchain.CARDANO, Network.MAINNET)!;
  const musashi = networks.resolveNetwork(Blockchain.CARDANO, Network.MUSASHI)!;
  const wrapper = mount(StepStart, {
    props: { network: musashi, devMode: true },
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } },
  });
  const select = async (network: typeof main) => {
    wrapper.getComponent(NetworkSelector).vm.$emit('change', network);
    await nextTick();
    expect(wrapper.find('.import-row').exists()).toBe(false);
    expect(wrapper.find('.method-card').exists()).toBe(false);
    expect(wrapper.find('.watch-dev').exists()).toBe(false);
    await wrapper.setProps({ network });
    expect(wrapper.get<HTMLInputElement>('.watch-dev input').element.value).toBe('');
  };
  try {
    expect(wrapper.find('.import-row').exists()).toBe(false);
    await wrapper.get('.watch-dev input').setValue('addr_test1example');
    await select(main);
    expect(wrapper.find('.other-wallets').exists()).toBe(true);
    expect(wrapper.find('.gero-archive').exists()).toBe(true);
    await wrapper.get('.watch-dev input').setValue('addr1example');
    await select(musashi);
    expect(wrapper.find('.method-card').exists()).toBe(false);
    expect(wrapper.find('.import-row').exists()).toBe(false);
  } finally {
    wrapper.unmount();
  }
});
