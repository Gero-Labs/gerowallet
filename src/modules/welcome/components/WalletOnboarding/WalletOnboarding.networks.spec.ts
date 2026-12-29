// The Mainnet or Testnet switch and the network it leaves selected, through the real start step.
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
function welcome(chain: string, network: string) {
  const selected = ref<NetworkInfo>(networks.resolveNetwork(chain, network));
  const wrapper = mount(defineComponent({
    components: { WalletOnboarding },
    setup: () => ({ selected }),
    template: '<WalletOnboarding :network="selected" @network-change="selected = $event" />',
  }), { global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } } });
  const pick = async (kind: 'mainnet' | 'testnet') => {
    await wrapper.get(`[data-test="network-${kind}"]`).trigger('click');
    await flushPromises();
  };
  return { wrapper, selected, pick };
}

describe('leaving Testnet for Mainnet', () => {
  it.each([
    [Blockchain.CARDANO, Network.PREPROD, Blockchain.CARDANO],
    [Blockchain.CARDANO, Network.PREVIEW, Blockchain.CARDANO],
    [Blockchain.MIDNIGHT, Network.PREPROD, Blockchain.MIDNIGHT],
    [Blockchain.MIDNIGHT, Network.PREVIEW, Blockchain.MIDNIGHT],
    // No live mainnet of their own yet.
    [Blockchain.BITCOIN, Network.TESTNET, Blockchain.CARDANO],
    [Blockchain.SOLANA, Network.DEVNET, Blockchain.CARDANO],
  ])('%s %s goes to %s Mainnet', async (chain, network, expected) => {
    const { wrapper, selected, pick } = welcome(chain, network);
    await pick('mainnet');
    expect(selected.value).toMatchObject({ blockchain: expected, network: Network.MAINNET });
    expect(wrapper.get('.chain-tile--active').text()).toContain(expected);
    expect(wrapper.get('[data-test="network-mainnet"]').attributes('aria-checked')).toBe('true');
    expect(wrapper.find('.net-names').exists()).toBe(false);
  });
});

describe('opening on a testnet', () => {
  // Which network onboarding opens on is Welcome.vue's to say (Welcome.network.spec.ts); a
  // testnet it was given, as after Back from a later step, is kept.
  it('keeps it', async () => {
    const { wrapper, selected } = welcome(Blockchain.CARDANO, Network.PREPROD);
    await flushPromises();
    expect(selected.value.network).toBe(Network.PREPROD);
    expect(wrapper.get('.net-pill--active').text()).toBe('Preprod');
  });
});
