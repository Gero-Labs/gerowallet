import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import networks from '@/utils/networks';
import { Blockchain, Network } from '@/models/types';

const h = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('@/stores/featureFlagsStore', () => {
  const flags = {
    isBitcoinEnabled: () => false, isBitcoinMainnetEnabled: () => false, isSolanaEnabled: () => false,
    isGoogleWalletEnabled: () => false,
  };
  return { default: flags, featureFlagsStore: flags };
});
vi.mock('@/stores/geroStore', () => ({ default: {}, geroStore: { wallets: {} } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: null } }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: h.send } }));

import StepStart from './StepStart.vue';
import NetworkSelector from '@/modules/welcome/components/NetworkSelector.vue';

const mountStep = () => mount(StepStart, {
  props: { network: networks.resolveNetwork(Blockchain.CARDANO, Network.MAINNET)! },
  global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } },
});

/** The network_chosen steps sent to the worker. */
const networkChosen = (): unknown[] => h.send.mock.calls
  .map((c) => (c[0] as { method: string; data: { event: { type: string } } }))
  .filter((m) => m.method === 'USAGE_FUNNEL' && m.data.event.type === 'network_chosen')
  .map((m) => m.data.event);

async function continueWithCreate(wrapper: ReturnType<typeof mountStep>): Promise<void> {
  await wrapper.findAll('button.method-card')[0]!.trigger('click');
  await wrapper.find('.step-next').trigger('click');
}

beforeEach(() => {
  h.send.mockReset().mockResolvedValue({ data: { success: true } });
  vi.stubGlobal('chrome', { runtime: { getManifest: () => ({ version: '2.9.0' }) } });
});

describe('StepStart funnel', () => {
  it('keeping the default network and continuing sends network_chosen cardano', async () => {
    const wrapper = mountStep();
    await continueWithCreate(wrapper);
    expect(networkChosen()).toEqual([{ type: 'network_chosen', subject: 'cardano' }]);
    expect(wrapper.emitted('select')).toEqual([['create']]);
  });

  it('changing the network and continuing sends exactly one network_chosen, for the new chain', async () => {
    const wrapper = mountStep();
    const selector = wrapper.findComponent(NetworkSelector);
    selector.vm.$emit('change', networks.resolveNetwork(Blockchain.CARDANO, Network.PREPROD));
    selector.vm.$emit('change', networks.resolveNetwork(Blockchain.MIDNIGHT, Network.MAINNET));
    await wrapper.vm.$nextTick();
    expect(networkChosen()).toEqual([]);
    await continueWithCreate(wrapper);
    expect(networkChosen()).toEqual([{ type: 'network_chosen', subject: 'midnight' }]);
  });
});
