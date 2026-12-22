import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mount } from '@vue/test-utils';
import { expect, it, vi } from 'vitest';
import networks from '@/utils/networks';
import { Blockchain, Network, Provider } from '@/models/types';
import StepStart from './WalletOnboarding/steps/StepStart.vue';

vi.mock('@/utils/musashi', async (original) => ({
  ...await original<typeof import('@/utils/musashi')>(), MUSASHI_ENABLED: true,
}));
vi.mock('@/stores/featureFlagsStore', () => {
  const flags = {
    isBitcoinEnabled: () => false, isBitcoinMainnetEnabled: () => false, isSolanaEnabled: () => false,
    isGoogleWalletEnabled: () => false,
  };
  return { default: flags, featureFlagsStore: flags };
});
vi.mock('@/stores/geroStore', () => ({ default: {}, geroStore: { wallets: {} } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: null } }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));

it('only offers watch mode for the experimental network and hides it outside developer mode', async () => {
  const network = networks.resolveNetwork(Blockchain.CARDANO, Network.MUSASHI);
  expect(network).toMatchObject({
    networkId: 0, defaultProvider: Provider.NEXUS, transactionSupport: false,
    networkParams: { networkMagic: 164, slotTiming: { slotsPerEpoch: 21600, slotLengthMs: 1000 } },
  });
  const wrapper = mount(StepStart, {
    props: { network, devMode: true },
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } },
  });
  expect(wrapper.text()).toContain('Musashi');
  expect(wrapper.find('.watch-dev').exists()).toBe(true);
  expect(wrapper.find('.method-card').exists()).toBe(false);
  expect(wrapper.find('.step-next').exists()).toBe(false);
  const input = wrapper.get('.watch-dev input');
  const watchButton = wrapper.get('.watch-dev button');
  await input.setValue('addr_test1malformed');
  expect(watchButton.attributes('disabled')).toBeDefined();
  await input.setValue('stake_test1uqu8gnsdfc3j90eke7ehqeaf3a3jrn8etw5tay8njjcu4nseknwlp');
  expect(watchButton.attributes('disabled')).toBeDefined();
  await input.setValue('addr_test1qqvq0d69gzk2yzs93sf548x96xxk3twh7rgev0qcgmn4jcecw38q6n3ry2lndnanwpn6nrmry8x0jkagh6g08993et8qsc45wf');
  expect(watchButton.attributes('disabled')).toBeUndefined();
  await wrapper.setProps({ devMode: false });
  expect(wrapper.find('.watch-dev').exists()).toBe(false);
  expect(wrapper.find('.net-pill').exists()).toBe(false);
  wrapper.unmount();
});
