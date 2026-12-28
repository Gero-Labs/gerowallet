import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { createTestVuetify } from '@test/helpers/vuetify';
import { reactive, ref } from 'vue';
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
const theme = ref<'light' | 'dark'>('dark');
vi.mock('@/shared/appearance/useAppearance', () => ({ get resolvedTheme() { return theme; } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: reactive({ loggedWallet: null, isLocked: false }) }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: h.send } }));

vi.mock('@/modules/welcome/backup/WalletRestoreDialog.vue', () => ({
  __esModule: true,
  default: {
    props: ['eternl'],
    emits: ['pair', 'close', 'done'],
    template: '<div class="archive-open" :data-source="eternl ? 1 : 0" />',
  },
}));
vi.mock('@/modules/welcome/backup/ImportSourceDialog.vue', () => ({
  __esModule: true,
  default: {
    emits: ['choose', 'close'],
    template: '<div class="sources-open"><button class="import-source-eternl" @click="$emit(\'choose\', \'eternl\')" /></div>',
  },
}));
import StepStart from './StepStart.vue';
import NetworkSelector from '@/modules/welcome/components/NetworkSelector.vue';
import WalletRestoreDialog from '@/modules/welcome/backup/WalletRestoreDialog.vue';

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

describe('method icons', () => {
  const backgrounds = async (chain: string, on: 'light' | 'dark') => {
    theme.value = on;
    const wrapper = mountStep();
    await wrapper.setProps({ network: networks.networks.find((n) => n.blockchain === chain)! });
    const seen = wrapper.findAll('.method-card__glyph').map((g) => /; background: (.+);$/.exec(g.attributes('style') ?? '')?.[1]);
    theme.value = 'dark';
    return [...new Set(seen)];
  };

  it.each([Blockchain.CARDANO, Blockchain.BITCOIN, Blockchain.MIDNIGHT, Blockchain.SOLANA])(
    'on light, %s draws them in its accent, never in the pale stops made for dark', async (chain) => {
      expect(await backgrounds(chain, 'light')).toEqual(['var(--g-accent)']);
    });

  it('on dark, Cardano keeps its gradient', async () => {
    const [background, ...others] = await backgrounds(Blockchain.CARDANO, 'dark');
    expect(background).toContain('linear-gradient(160deg');
    expect(others).toEqual([]);
  });
});

describe('Import wallets row', () => {
  it('offers a Gero backup always, and other wallets only once the flag service says so', async () => {
    const ui = mountStep();
    await flushPromises();
    expect(ui.find('.import-row .gero-archive').exists()).toBe(true);
    expect(ui.find('.other-wallets').exists()).toBe(false);
    // The first screen never names Eternl: it is a choice inside "From another wallet".
    expect(ui.text()).not.toMatch(/eternl/i);
    ui.unmount();
  });

  it('opens a Gero backup at once, with no method or Continue', async () => {
    const ui = mountStep();
    await ui.get('.gero-archive').trigger('click');
    await flushPromises();
    expect(ui.get('.archive-open').attributes('data-source')).toBe('0');
    expect(ui.emitted('select')).toBeUndefined();
    ui.unmount();
  });

  it('chooses Eternl under another wallet, opens its import and closes everything on lock', async () => {
    h.eternl = true;
    const ui = mountStep();
    await flushPromises();
    expect(ui.text()).not.toMatch(/eternl/i);
    await ui.get('.other-wallets').trigger('click');
    await flushPromises();
    expect(ui.find('.archive-open').exists()).toBe(false);
    await ui.get('.import-source-eternl').trigger('click');
    await flushPromises();
    expect(ui.find('.sources-open').exists()).toBe(false);
    expect(ui.get('.archive-open').attributes('data-source')).toBe('1');
    expect(ui.emitted('preview-eternl')).toBeUndefined();
    walletStore.isLocked = true;
    await flushPromises();
    expect(ui.find('.import-row').exists()).toBe(false);
    expect(ui.find('.archive-open').exists()).toBe(false);
    ui.unmount();
    walletStore.isLocked = false;
    sessionStorage.removeItem('gero.archiveInterrupted');
  });

  it('leaves the import for device pairing on the network of a hardware wallet the file could not add', async () => {
    const ui = mountStep();
    await ui.get('.gero-archive').trigger('click');
    await flushPromises();
    // A network that cannot pair a device only closes the import.
    ui.getComponent(WalletRestoreDialog).vm.$emit('pair', networks.resolveNetwork(Blockchain.CARDANO, Network.PREPROD)!);
    await flushPromises();
    expect(ui.find('.archive-open').exists()).toBe(false);
    expect(ui.emitted('select')).toBeUndefined();
    await ui.get('.gero-archive').trigger('click');
    await flushPromises();
    const mainnet = networks.resolveNetwork(Blockchain.CARDANO, Network.MAINNET)!;
    ui.getComponent(WalletRestoreDialog).vm.$emit('pair', mainnet);
    await flushPromises();
    expect(ui.find('.archive-open').exists()).toBe(false);
    expect(ui.emitted('change')).toEqual([[mainnet]]);
    expect(ui.emitted('select')).toEqual([['pair']]);
    ui.unmount();
  });

  it('shows the interruption after a lock and clears it on the next import', async () => {
    const ui = mountStep();
    await ui.get('.gero-archive').trigger('click');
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
    expect(resumed.text()).not.toContain('walletImport.interrupted');
    resumed.unmount();
  });
});
