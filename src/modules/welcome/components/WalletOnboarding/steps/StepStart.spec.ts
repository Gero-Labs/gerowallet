import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { createTestVuetify } from '@test/helpers/vuetify';
import { reactive } from 'vue';
import { walletStore } from '@/stores/walletStore';
import { mount, flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import networks from '@/utils/networks';
import { Blockchain, Network } from '@/models/types';

const h = vi.hoisted(() => ({ send: vi.fn(), eternl: false }));
vi.mock('@/stores/featureFlagsStore', () => {
  const flags = {
    isBitcoinEnabled: () => false, isBitcoinMainnetEnabled: () => false, isSolanaEnabled: () => false,
    isGoogleWalletEnabled: () => false,
    isEternlImportEnabled: () => h.eternl,
  };
  return { default: flags, featureFlagsStore: flags };
});
vi.mock('@/stores/geroStore', () => ({ default: {}, geroStore: { wallets: {} } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: reactive({ loggedWallet: null, isLocked: false }) }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: h.send } }));

vi.mock('@/modules/welcome/backup/WalletRestoreDialog.vue', () => ({
  __esModule: true,
  default: { props: ['eternl'], template: '<div class="archive-open" :data-source="eternl ? 1 : 0" />' },
}));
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
  await wrapper.find('.method-list button.method-card').trigger('click');
  await wrapper.find('.step-next').trigger('click');
}

beforeEach(() => {
  h.send.mockReset().mockResolvedValue({ data: { success: true } });
  h.eternl = false;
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

describe('Gero archive entry', () => {
  it('hides the Eternl import until the flag service says so; the Gero backup card stays', async () => {
    const ui = mountStep();
    await flushPromises();
    expect(ui.find('.eternl-hardware').exists()).toBe(false);
    expect(ui.find('.gero-archive').exists()).toBe(true);
    ui.unmount();
  });

  it('opens the Eternl hardware guide independently of the software experiment and hides it on lock', async () => {
    h.eternl = true;
    const ui = mountStep();
    await ui.get('.eternl-hardware').trigger('click');
    await ui.get('.step-next').trigger('click');
    await flushPromises();
    expect(ui.get('.archive-open').attributes('data-source')).toBe('1');
    expect(ui.emitted('preview-eternl')).toBeUndefined();
    walletStore.isLocked = true;
    await flushPromises();
    expect(ui.find('.eternl-hardware').exists()).toBe(false);
    expect(ui.find('.archive-open').exists()).toBe(false);
    ui.unmount();
    walletStore.isLocked = false;
    sessionStorage.removeItem('gero.archiveInterrupted');
  });
  it('waits for Continue, closes on lock and shows the interruption on return', async () => {
    const ui = mountStep();
    await ui.get('.gero-archive').trigger('click');
    expect(ui.find('.archive-open').exists()).toBe(false);
    await ui.get('.step-next').trigger('click');
    await flushPromises();
    expect(ui.find('.archive-open').exists()).toBe(true);
    walletStore.isLocked = true;
    await flushPromises();
    expect(ui.find('.archive-open').exists()).toBe(false);
    ui.unmount();
    walletStore.isLocked = false;
    const resumed = mountStep();
    expect(resumed.text()).toContain('walletImport.interrupted');
    await resumed.get('.gero-archive').trigger('click');
    await resumed.get('.step-next').trigger('click');
    expect(resumed.text()).not.toContain('walletImport.interrupted');
    resumed.unmount();
  });

  it('marks the hardware recovery card as beta, and not the Gero backup card', async () => {
    h.eternl = true;
    const wrapper = mountStep();
    await flushPromises();
    expect(wrapper.get('.eternl-hardware .method-card__beta').text()).toBe('settings.ownership.beta');
    expect(wrapper.find('.gero-archive .method-card__beta').exists()).toBe(false);
    wrapper.unmount();
  });
});
