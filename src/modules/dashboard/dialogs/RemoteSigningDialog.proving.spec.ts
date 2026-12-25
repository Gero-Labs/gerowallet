// "Prove for your phone" is about Midnight, but lives in the Cardano wallet's Remote signing (the
// phone's Midnight transaction comes over that pairing). It is shown only where it can matter.
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { holdsMidnightWallet } from '@/chains/midnight/midnightWallets';

const env = vi.hoisted(() => ({
  wallets: {} as Record<number, { id: number; chain: string }>,
  settings: { enabled: true, policy: 'ask', trustedDevices: {}, serveProofs: false },
}));
vi.mock('qr-code-styling', () => ({ default: class { append() {} update() {} } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn(), fireSuccess: vi.fn() } }));
vi.mock('@/chains/midnight/midnightConfig', () => ({ PROOF_SERVER_DOCKER_COMMAND: 'docker run proof-server' }));
vi.mock('@/shared/components/CommandBlock.vue', () => ({ default: { props: ['command'], template: '<code class="command">{{ command }}</code>' } }));
vi.mock('@/shared/components/PassKeyAuthButton.vue', () => ({ default: { render: () => null } }));
vi.mock('@/stores/walletStore', async () => ({
  walletStore: (await import('vue')).reactive({ loggedWallet: { id: 1, chain: 'Cardano', walletType: 'Normal' } }),
}));
vi.mock('@/stores/geroStore', async () => {
  const { reactive } = await import('vue');
  env.wallets = reactive({});
  return { geroStore: { get wallets() { return env.wallets; } } };
});
vi.mock('@/stores/remoteSigningStore', async () => {
  const { reactive } = await import('vue');
  env.settings = reactive({ enabled: true, policy: 'ask', trustedDevices: {}, serveProofs: false });
  return {
    remoteSigningStore: {
      state: reactive({ settings: env.settings, devices: [], needsProof: false, loaded: true, loading: false }),
      needsProof: () => false,
      hasPairedDevice: () => false,
      refresh: async () => {},
      refreshDevices: async () => {},
      getPairingQr: vi.fn(),
      getPairingStatus: async () => null,
    },
  };
});

import RemoteSigningDialog from './RemoteSigningDialog.vue';

enableAutoUnmount(afterEach);
beforeEach(() => {
  for (const id of Object.keys(env.wallets)) delete env.wallets[Number(id)];
  env.wallets[1] = { id: 1, chain: 'Cardano' };
  env.settings.serveProofs = false;
  env.settings.enabled = true;
});

const slot = { template: '<div><slot /></div>' };
const stubs = {
  ...Object.fromEntries(['v-dialog', 'v-card', 'v-card-title', 'v-card-text', 'v-card-actions', 'v-alert',
    'v-radio-group'].map((name) => [name, slot])),
  'v-btn': { emits: ['click'], template: '<button @click="$emit(\'click\')"><slot /></button>' },
  'v-icon': true, 'v-spacer': true, 'v-progress-circular': true,
  'v-divider': { template: '<hr class="divider" />' },
  'v-radio': true, 'v-switch': true, 'v-text-field': true,
};
async function open() {
  const wrapper = mount(RemoteSigningDialog, {
    props: { isOpen: true },
    global: { stubs, config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } },
  });
  await flushPromises();
  return wrapper;
}
const PROVING = 'crossDevice.settings.serveProofs';

describe('"Prove for your phone" in Remote signing', () => {
  it('is not shown to a Gero that holds no Midnight wallet, and leaves no empty gap where it was', async () => {
    const dialog = await open();
    expect(dialog.text()).not.toContain(PROVING);
    expect(dialog.text()).not.toContain('crossDevice.settings.serveProofsHint');
    // The rest of Remote signing is all there.
    expect(dialog.text()).toContain('crossDevice.settings.policy');
    expect(dialog.text()).toContain('crossDevice.pair.button');
    // One divider between the signing policy and the devices, not the two that framed the section.
    const without = dialog.findAll('.divider').length;
    dialog.unmount();
    env.wallets[2] = { id: 2, chain: 'Midnight' };
    const withIt = await open();
    expect(withIt.findAll('.divider').length).toBe(without + 1);
  });

  it('is shown once this Gero holds a Midnight wallet, on any network', async () => {
    env.wallets[2] = { id: 2, chain: 'Midnight' };
    const dialog = await open();
    expect(dialog.text()).toContain(PROVING);
    expect(dialog.text()).toContain('crossDevice.settings.serveProofsHint');
    // Off: no proof server is asked for yet.
    expect(dialog.find('.command').exists()).toBe(false);
  });

  it('stays shown while it is on, Midnight wallet or not, so it can always be turned off', async () => {
    env.settings.serveProofs = true;
    const dialog = await open();
    expect(dialog.text()).toContain(PROVING);
    expect(dialog.text()).toContain('crossDevice.settings.serveProofsRequirement');
    expect(dialog.get('.command').text()).toBe('docker run proof-server');
  });

  it('follows the wallet list: a Midnight wallet added while the dialog is open brings it in', async () => {
    const dialog = await open();
    expect(dialog.text()).not.toContain(PROVING);
    env.wallets[2] = { id: 2, chain: 'Midnight' };
    await flushPromises();
    expect(dialog.text()).toContain(PROVING);
  });

  it('is nowhere while Remote signing itself is off', async () => {
    env.settings.enabled = false;
    env.wallets[2] = { id: 2, chain: 'Midnight' };
    const dialog = await open();
    expect(dialog.text()).not.toContain(PROVING);
  });
});

describe('whether this Gero holds a Midnight wallet', () => {
  it('asks the wallet list, whatever its shape, and never throws on what is missing', () => {
    expect(holdsMidnightWallet({ 1: { chain: 'Cardano' }, 2: { chain: 'Midnight' } })).toBe(true);
    expect(holdsMidnightWallet({ 1: { chain: 'Cardano' }, 2: { chain: 'Bitcoin' } })).toBe(false);
    expect(holdsMidnightWallet([{ chain: 'Midnight' }])).toBe(true);
    expect(holdsMidnightWallet({ 1: undefined, 2: null })).toBe(false);
    for (const none of [null, undefined, {}]) expect(holdsMidnightWallet(none)).toBe(false);
  });
});
