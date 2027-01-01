import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({ qr: vi.fn() }));
vi.mock('qr-code-styling', () => ({ default: class { append() {} update() {} } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn(), fireSuccess: vi.fn() } }));
vi.mock('@/shared/components/PassKeyAuthButton.vue', () => ({ default: { render: () => null } }));
vi.mock('@/stores/walletStore', async () => ({
  walletStore: (await import('vue')).reactive({ loggedWallet: { id: 1, walletType: 'Normal' } }),
}));
vi.mock('@/stores/remoteSigningStore', async () => {
  const { reactive } = await import('vue');
  return {
    remoteSigningStore: {
      state: reactive({
        settings: { enabled: true, policy: 'ask', trustedDevices: {}, serveProofs: false },
        devices: [], needsProof: false, loaded: true, loading: false,
      }),
      needsProof: () => false,
      hasPairedDevice: () => false,
      refresh: async () => {},
      refreshDevices: async () => {},
      getPairingQr: mocks.qr,
      getPairingStatus: async () => null,
    },
  };
});

import RemoteSigningDialog from './RemoteSigningDialog.vue';
import { remoteSigningStore } from '@/stores/remoteSigningStore';

enableAutoUnmount(afterEach);
beforeEach(() => { mocks.qr.mockReset(); });

const slot = { template: '<div><slot /></div>' };
const stubs = {
  ...Object.fromEntries(['v-dialog', 'v-card', 'v-card-title', 'v-card-text', 'v-card-actions', 'v-alert',
    'v-radio-group'].map((name) => [name, slot])),
  'v-btn': { emits: ['click'], template: '<button @click="$emit(\'click\')"><slot /></button>' },
  'v-icon': true, 'v-spacer': true, 'v-divider': true, 'v-progress-circular': true,
  'v-radio': true, 'v-switch': true, 'v-text-field': true,
};

async function openPairing() {
  const wrapper = mount(RemoteSigningDialog, {
    props: { isOpen: true },
    global: { stubs, config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } },
  });
  const pair = wrapper.findAll('button').find((b) => b.text().includes('crossDevice.pair.button'));
  if (!pair) throw new Error('no "Pair a phone" button');
  await pair.trigger('click');
  await flushPromises();
  return wrapper;
}

// The worker shows no code when a phone could not complete the pairing. The dialog says which of
// the two things the user can do about it.
describe('the pairing dialog when no code can be shown', () => {
  it('the relay has not registered this browser: says so, and to try again', async () => {
    mocks.qr.mockResolvedValue({ payload: null, refusal: 'not_registered' });
    const wrapper = await openPairing();
    expect(wrapper.find('[data-test="pair-qr-error"]').text()).toBe('crossDevice.requestNotRegistered');
  });

  it('the relay refused this browser\'s proof: the same text as having no proof, which says to re-authorize', async () => {
    mocks.qr.mockResolvedValue({ payload: null, refusal: 'needs_proof' });
    const wrapper = await openPairing();
    expect(wrapper.find('[data-test="pair-qr-error"]').text()).toBe('crossDevice.pair.noProof');
  });

  it('no cached proof, no reason given: unchanged', async () => {
    mocks.qr.mockResolvedValue({ payload: null, refusal: null });
    const wrapper = await openPairing();
    expect(wrapper.find('[data-test="pair-qr-error"]').text()).toBe('crossDevice.pair.noProof');
  });

  it('a lost reply (the store throws) reads as not ready, not as a relay refusal', async () => {
    mocks.qr.mockRejectedValue(new Error('worker recycled'));
    const wrapper = await openPairing();
    expect(wrapper.find('[data-test="pair-qr-error"]').text()).toBe('crossDevice.pair.noProof');
  });

  it('a refusal does not stick: the next code that can be shown is shown', async () => {
    mocks.qr.mockResolvedValueOnce({ payload: null, refusal: 'not_registered' });
    const wrapper = await openPairing();
    expect(wrapper.find('[data-test="pair-qr-error"]').exists()).toBe(true);

    const now = Math.floor(Date.now() / 1000);
    mocks.qr.mockResolvedValueOnce({
      payload: { v: 1, deviceId: 'd1', pubKey: 'aa', stake: 'stake1', proof: {}, nonce: 'n', exp: now + 120 },
      refusal: null,
    });
    const pair = wrapper.findAll('button').find((b) => b.text().includes('crossDevice.pair.button'));
    await pair?.trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="pair-qr-error"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('crossDevice.pair.waiting');
  });
});

// "Prove for your phone" is a Midnight setting: a Midnight wallet's proof server settings show it
// (PhoneProvingCard.spec.ts). A Cardano wallet's Remote signing never does, on or off.
describe('proving for the phone is not a Remote signing setting', () => {
  it('is not shown here, even while it is on and a phone is paired', async () => {
    const settings = remoteSigningStore.state.settings;
    settings.serveProofs = true;
    settings.trustedDevices = { phone: { deviceId: 'phone', pubKey: 'pk', label: 'Phone', platform: 'ios', trustedAt: 1, serveProofs: true } };
    const wrapper = mount(RemoteSigningDialog, {
      props: { isOpen: true },
      global: { stubs, config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } },
    });
    await flushPromises();
    // The paired phone and the rest of Remote signing are there.
    expect(wrapper.text()).toContain('Phone');
    expect(wrapper.text()).toContain('crossDevice.settings.policy');
    for (const key of ['serveProofs', 'serveProofsHint', 'serveProofsRequirement', 'serveThisDevice']) {
      expect(wrapper.text()).not.toContain(`crossDevice.settings.${key}`);
    }
    settings.serveProofs = false;
    settings.trustedDevices = {};
  });
});
