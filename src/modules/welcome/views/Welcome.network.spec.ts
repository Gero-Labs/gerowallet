// Which network a new wallet opens on, from the sign-in page through Get Started.
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import * as Vue from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import networks from '@/utils/networks';
import { Blockchain, Network } from '@/models/types';

const h = vi.hoisted(() => ({
  stubChild: (name: string, props: string[] = [], emits: string[] = []) => ({ name, props, emits, render: () => null }),
}));
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('@/stores/featureFlagsStore', () => {
  const store = {
    isFestiveLookEnabled: () => false, isMultiAccountEnabled: () => false, isBitcoinUnderMaintenance: () => false,
    isSolanaEnabled: () => false, isSolanaMainnetEnabled: () => false,
  };
  return { default: store, featureFlagsStore: store };
});
vi.mock('@/shared/composables/useAvailableWallets', () => ({ useAvailableWallets: () => ({ hasWallets: Vue.computed(() => true), availableWallets: Vue.computed(() => []) }) }));
vi.mock('@/shared/composables/useChainAccent', () => ({ applyChainAccent: vi.fn() }));
vi.mock('@/plugins/i18n', () => ({ default: { locale: 'us', t: (key: string) => key } }));
vi.mock('@/plugins/vuetify', () => ({ updateVuetifyTheme: vi.fn() }));
vi.mock('@/modules/welcome/components/WalletOnboarding/WalletOnboarding.vue', () => ({ default: h.stubChild('WalletOnboarding', ['network'], ['network-change']) }));
vi.mock('@/modules/welcome/components/WalletCreation/WalletCreation.vue', () => ({ default: h.stubChild('WalletCreation', ['selectedNetwork'], ['network-change']) }));
vi.mock('@/modules/welcome/components/LegalFooter/LegalFooter.vue', () => ({ default: h.stubChild('LegalFooter') }));
vi.mock('@/modules/navigation/components/LanguageSelector.vue', () => ({ default: h.stubChild('LanguageSelector') }));
vi.mock('@/modules/welcome/components/onboarding/OnboardingHero.vue', () => ({ default: h.stubChild('OnboardingHero', [], ['get-started']) }));
vi.mock('@/modules/welcome/components/WelcomeHelp/WelcomeHelpPanel.vue', () => ({ default: h.stubChild('WelcomeHelpPanel') }));
vi.mock('@/shared/components/AppearanceSwitch.vue', () => ({ default: h.stubChild('AppearanceSwitch') }));
vi.mock('@/shared/components/GButton/GButton.vue', () => ({ default: h.stubChild('GButton') }));

import Welcome from './Welcome.vue';

enableAutoUnmount(afterEach);

/** Hovers a wallet of this network in the sign-in list, then presses Get Started. */
async function startAfterHovering(chain: string, network: string) {
  const wrapper = mount(Welcome, {
    global: { config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) }, stubs: { 'v-icon': true } },
  });
  wrapper.findComponent({ name: 'WalletCreation' }).vm.$emit('network-change', networks.resolveNetwork(chain, network));
  await Vue.nextTick();
  wrapper.findComponent({ name: 'OnboardingHero' }).vm.$emit('get-started');
  await Vue.nextTick();
  return wrapper.findComponent({ name: 'WalletOnboarding' });
}

describe('the network a new wallet opens on', () => {
  it.each([
    [Blockchain.CARDANO, Network.PREPROD, Blockchain.CARDANO],
    [Blockchain.MIDNIGHT, Network.PREVIEW, Blockchain.MIDNIGHT],
    [Blockchain.BITCOIN, Network.TESTNET, Blockchain.BITCOIN],
    // No live mainnet of its own yet.
    [Blockchain.SOLANA, Network.DEVNET, Blockchain.CARDANO],
    [Blockchain.MIDNIGHT, Network.MAINNET, Blockchain.MIDNIGHT],
  ])('after a %s %s wallet was hovered is %s Mainnet', async (chain, network, expected) => {
    const flow = await startAfterHovering(chain, network);
    expect(flow.props('network')).toMatchObject({ blockchain: expected, network: Network.MAINNET });
  });

  it('is the testnet chosen in the setup itself, once it is', async () => {
    const flow = await startAfterHovering(Blockchain.CARDANO, Network.MAINNET);
    flow.vm.$emit('network-change', networks.resolveNetwork(Blockchain.CARDANO, Network.PREPROD));
    await Vue.nextTick();
    expect(flow.props('network')).toMatchObject({ blockchain: Blockchain.CARDANO, network: Network.PREPROD });
  });
});
