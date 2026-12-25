// The Testnet Networks switch and the network it leaves selected, through the real start step.
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { createTestVuetify } from '@test/helpers/vuetify';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import networks, { type NetworkInfo } from '@/utils/networks';
import { Blockchain, Network } from '@/models/types';
import WalletOnboarding from './WalletOnboarding.vue';

const flags = vi.hoisted(() => ({ bitcoinMainnet: false }));
vi.mock('@/plugins/i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('@/plugins/vuetify', () => ({ updateVuetifyTheme: vi.fn() }));
vi.mock('@/shared/utils/webauthn-prf', () => ({ isPrfSupported: async () => false }));
vi.mock('@/stores/featureFlagsStore', () => {
  const store = {
    isBitcoinEnabled: () => true,
    isBitcoinMainnetEnabled: () => flags.bitcoinMainnet,
    isSolanaEnabled: () => true,
    isSolanaMainnetEnabled: () => false,
    isMultiAccountEnabled: () => false,
    isGoogleWalletEnabled: () => false,
    isEternlImportEnabled: () => false,
  };
  return { default: store, featureFlagsStore: store };
});

enableAutoUnmount(afterEach);
beforeEach(() => { flags.bitcoinMainnet = false; });

// Holds the choice the way Welcome.vue does.
function welcome(chain: string, network: string, testnets = true) {
  const selected = ref<NetworkInfo>(networks.resolveNetwork(chain, network));
  const devMode = ref(testnets);
  const wrapper = mount(defineComponent({
    components: { WalletOnboarding },
    setup: () => ({ selected, devMode }),
    template: '<WalletOnboarding :network="selected" :dev-mode="devMode" @network-change="selected = $event" @update:dev-mode="devMode = $event" />',
  }), { global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } } });
  const toggle = async () => {
    const box = wrapper.get<HTMLInputElement>('.dev-switch input');
    await box.setValue(!box.element.checked);
    await flushPromises();
  };
  return { wrapper, selected, devMode, toggle };
}

describe('turning Testnet Networks off', () => {
  it.each([
    [Blockchain.CARDANO, Network.PREPROD, Blockchain.CARDANO],
    [Blockchain.CARDANO, Network.PREVIEW, Blockchain.CARDANO],
    [Blockchain.MIDNIGHT, Network.PREPROD, Blockchain.MIDNIGHT],
    [Blockchain.MIDNIGHT, Network.PREVIEW, Blockchain.MIDNIGHT],
    // No live mainnet of their own yet.
    [Blockchain.BITCOIN, Network.TESTNET, Blockchain.CARDANO],
    [Blockchain.SOLANA, Network.DEVNET, Blockchain.CARDANO],
  ])('%s %s goes to %s Mainnet', async (chain, network, expected) => {
    const { wrapper, selected, devMode, toggle } = welcome(chain, network);
    await toggle();
    expect(devMode.value).toBe(false);
    expect(selected.value).toMatchObject({ blockchain: expected, network: Network.MAINNET });
    await toggle();
    expect(wrapper.get('.chain-tile--active').text()).toContain(expected);
    expect(wrapper.get('.net-pill--active').text()).toBe('Mainnet');
  });
});

// Hovering a wallet in the sign-in list previews its network, so onboarding can open on a testnet
// that the switch, off, does not even show.
describe('opening with Testnet Networks off', () => {
  it.each([
    [Blockchain.CARDANO, Network.PREPROD, Blockchain.CARDANO],
    [Blockchain.MIDNIGHT, Network.PREVIEW, Blockchain.MIDNIGHT],
    [Blockchain.BITCOIN, Network.TESTNET, Blockchain.CARDANO],
  ])('%s %s goes to %s Mainnet', async (chain, network, expected) => {
    const { selected } = welcome(chain, network, false);
    await flushPromises();
    expect(selected.value).toMatchObject({ blockchain: expected, network: Network.MAINNET });
  });

  it('keeps a testnet while the switch is on', async () => {
    const { selected } = welcome(Blockchain.CARDANO, Network.PREPROD);
    await flushPromises();
    expect(selected.value.network).toBe(Network.PREPROD);
  });
});
