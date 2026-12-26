// "Prove for your phone" in a Midnight wallet's proof server settings: the only place it is shown.
// What it changes is kept with the wallet's Cardano side, and the card says so.
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';

type View = {
  wallet: { id: number; name: string } | null;
  remoteSigning: boolean;
  serveProofs: boolean;
  devices: Array<{ deviceId: string; label: string; platform: string; serveProofs: boolean }>;
};

const env = vi.hoisted(() => ({
  flag: true,
  proving: { value: true },
  wallet: { id: 9 } as { id: number },
  get: [] as unknown[],
  set: [] as unknown[],
  sent: [] as Array<{ method: string; data?: unknown }>,
}));
const t = (key: string, args?: Record<string, unknown>) => (args ? `${key}:${JSON.stringify(args)}` : key);

vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t }) }));
vi.mock('@/chains/midnight/midnightConfig', () => ({ PROOF_SERVER_DOCKER_COMMAND: 'docker run proof-server' }));
vi.mock('@/shared/components/CommandBlock.vue', () => ({ default: { props: ['command'], template: '<code class="command">{{ command }}</code>' } }));
vi.mock('@/stores/featureFlagsStore', async () => {
  env.proving = (await import('vue')).ref(true);
  return { featureFlagsStore: { isCrossDeviceSigningEnabled: () => env.flag, isPhoneProvingEnabled: () => env.proving.value } };
});
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  env.wallet = reactive({ id: 9 });
  return { walletStore: reactive({ loggedWallet: env.wallet, isLocked: false }) };
});
vi.mock('@/chrome/messaging', () => ({
  Messaging: {
    sendToBackgroundFromOptions: vi.fn(async (message: { method: string; data?: unknown }) => {
      env.sent.push(message);
      const answers = message.method === 'GET_PHONE_PROVING' ? env.get : env.set;
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      if (answer instanceof Error) throw answer;
      return { data: answer };
    }),
  },
}));

import PhoneProvingCard from './PhoneProvingCard.vue';

enableAutoUnmount(afterEach);

const PAIRED: View = {
  wallet: { id: 7, name: 'Main' },
  remoteSigning: true,
  serveProofs: false,
  devices: [
    { deviceId: 'phone', label: 'Adam’s iPhone', platform: 'ios', serveProofs: false },
    { deviceId: 'tablet', label: '', platform: 'android', serveProofs: true },
  ],
};
const answer = (proving: View | null) => ({ success: true, proving });

beforeEach(() => {
  env.flag = true;
  env.proving.value = true;
  env.wallet.id = 9;
  env.get = [answer(PAIRED)];
  env.set = [answer({ ...PAIRED, serveProofs: true })];
  env.sent.length = 0;
});

const VSwitch = {
  props: ['modelValue', 'disabled', 'loading'],
  emits: ['update:modelValue'],
  template: '<button class="switch" :data-on="String(modelValue)" :disabled="disabled" @click="$emit(\'update:modelValue\', !modelValue)" />',
};
async function open() {
  const card = mount(PhoneProvingCard, {
    global: {
      stubs: { 'v-switch': VSwitch, 'v-icon': true, 'v-btn': { emits: ['click'], template: '<button class="btn" @click="$emit(\'click\')"><slot /></button>' } },
      config: { globalProperties: mockGlobalProperties({ $t: t }) },
    },
  });
  await flushPromises();
  return card;
}
const asked = (method: string) => env.sent.filter(message => message.method === method);

describe('"Prove for your phone" in a Midnight wallet', () => {
  it('shows the switch, what it does, and which Cardano wallet must be open for it to work', async () => {
    const card = await open();
    expect(card.text()).toContain('crossDevice.settings.serveProofs');
    expect(card.text()).toContain('crossDevice.settings.serveProofsHint');
    expect(card.text()).toContain('crossDevice.settings.serveProofsWhere:{"wallet":"Main"}');
    expect(card.get('[data-test="phone-proving-switch"]').attributes('data-on')).toBe('false');
    // Off: no device is listed and no proof server is asked for yet.
    expect(card.findAll('[data-test="phone-proving-device"]')).toHaveLength(0);
    expect(card.find('.command').exists()).toBe(false);
  });

  it('turning it on is saved by the worker, and brings the paired devices and the proof server command', async () => {
    const card = await open();
    await card.get('[data-test="phone-proving-switch"]').trigger('click');
    await flushPromises();
    expect(asked('SET_PHONE_PROVING')).toEqual([{ method: 'SET_PHONE_PROVING', data: { enabled: true } }]);
    expect(card.get('[data-test="phone-proving-switch"]').attributes('data-on')).toBe('true');
    const devices = card.findAll('[data-test="phone-proving-device"]');
    expect(devices).toHaveLength(2);
    expect(devices[0].text()).toContain('Adam’s iPhone');
    // A device that gave no name is still a row.
    expect(devices[1].text()).toContain('crossDevice.settings.unnamed');
    expect(devices.map(device => device.get('.switch').attributes('data-on'))).toEqual(['false', 'true']);
    expect(card.text()).toContain('crossDevice.settings.serveProofsRequirement');
    expect(card.get('.command').text()).toBe('docker run proof-server');
  });

  it('each paired device has its own switch', async () => {
    env.get = [answer({ ...PAIRED, serveProofs: true })];
    env.set = [answer({ ...PAIRED, serveProofs: true, devices: PAIRED.devices.map(device => ({ ...device, serveProofs: true })) })];
    const card = await open();
    await card.findAll('[data-test="phone-proving-device"]')[0].get('.switch').trigger('click');
    await flushPromises();
    expect(asked('SET_PHONE_PROVING')).toEqual([{ method: 'SET_PHONE_PROVING', data: { deviceId: 'phone', enabled: true } }]);
    expect(card.findAll('[data-test="phone-proving-device"]')[0].get('.switch').attributes('data-on')).toBe('true');
  });

  it('a change the worker refused leaves the switch where it was, and says so', async () => {
    env.set = [{ success: false, error: 'locked' }];
    const card = await open();
    await card.get('[data-test="phone-proving-switch"]').trigger('click');
    await flushPromises();
    expect(card.get('[data-test="phone-proving-switch"]').attributes('data-on')).toBe('false');
    expect(card.text()).toContain('crossDevice.settings.serveProofsSaveFailed');
  });
});

describe('when there is nothing to switch yet', () => {
  it('says to pair the phone in the Cardano wallet, by name, and offers no switch', async () => {
    env.get = [answer({ wallet: { id: 7, name: 'Main' }, remoteSigning: false, serveProofs: false, devices: [] })];
    const card = await open();
    expect(card.text()).toContain('crossDevice.settings.serveProofsPairFirst:{"wallet":"Main"}');
    expect(card.find('[data-test="phone-proving-switch"]').exists()).toBe(false);
    expect(card.text()).not.toContain('crossDevice.settings.serveProofsWhere');
  });

  it('Remote signing on with no device paired is the same: pair first', async () => {
    env.get = [answer({ wallet: { id: 7, name: 'Main' }, remoteSigning: true, serveProofs: false, devices: [] })];
    const card = await open();
    expect(card.text()).toContain('crossDevice.settings.serveProofsPairFirst');
    expect(card.find('[data-test="phone-proving-switch"]').exists()).toBe(false);
  });

  it('a switch left on with nothing paired can still be turned off', async () => {
    env.get = [answer({ wallet: { id: 7, name: 'Main' }, remoteSigning: false, serveProofs: true, devices: [] })];
    env.set = [answer({ wallet: { id: 7, name: 'Main' }, remoteSigning: false, serveProofs: false, devices: [] })];
    const card = await open();
    expect(card.text()).toContain('crossDevice.settings.serveProofsPairFirst');
    await card.get('[data-test="phone-proving-switch"]').trigger('click');
    await flushPromises();
    expect(asked('SET_PHONE_PROVING')[0].data).toEqual({ enabled: false });
    expect(card.find('[data-test="phone-proving-switch"]').exists()).toBe(false);
  });

  it('says which wallet is missing when Gero holds no Cardano wallet of this recovery phrase', async () => {
    env.get = [answer({ wallet: null, remoteSigning: false, serveProofs: false, devices: [] })];
    const card = await open();
    expect(card.text()).toContain('crossDevice.settings.serveProofsNoWallet');
    expect(card.find('[data-test="phone-proving-switch"]').exists()).toBe(false);
  });
});

describe('when it is not shown at all', () => {
  it('with Remote signing not released: nothing is drawn and the worker is not asked', async () => {
    env.flag = false;
    const card = await open();
    expect(card.find('[data-test="phone-proving"]').exists()).toBe(false);
    expect(env.sent).toEqual([]);
  });

  // Held back until the relay and the phone apps can use it (2026-12-25): its own flag.
  it('with the feature itself held back: nothing is drawn and the worker is not asked', async () => {
    env.proving.value = false;
    const card = await open();
    expect(card.find('[data-test="phone-proving"]').exists()).toBe(false);
    expect(env.sent).toEqual([]);
  });

  it('comes in when the feature is released while the page is open', async () => {
    env.proving.value = false;
    const card = await open();
    env.proving.value = true;
    await flushPromises();
    expect(card.find('[data-test="phone-proving"]').exists()).toBe(true);
    expect(asked('GET_PHONE_PROVING')).toHaveLength(1);
  });

  it('when the worker says the open wallet is not a Midnight one', async () => {
    env.get = [answer(null)];
    const card = await open();
    expect(card.find('[data-test="phone-proving"]').exists()).toBe(false);
  });
});

describe('reading it', () => {
  it('a read that failed says so and offers to try again, with no switch drawn from a guess', async () => {
    env.get = [{ success: false, error: 'unreadable' }, answer(PAIRED)];
    const card = await open();
    expect(card.text()).toContain('crossDevice.settings.serveProofsLoadFailed');
    expect(card.find('[data-test="phone-proving-switch"]').exists()).toBe(false);
    await card.get('[data-test="phone-proving-retry"]').trigger('click');
    await flushPromises();
    expect(card.text()).not.toContain('crossDevice.settings.serveProofsLoadFailed');
    expect(card.get('[data-test="phone-proving-switch"]').attributes('data-on')).toBe('false');
  });

  it('a worker that does not answer is a failed read too', async () => {
    env.get = [new Error('port closed')];
    const card = await open();
    expect(card.text()).toContain('crossDevice.settings.serveProofsLoadFailed');
  });

  it('is read again for the wallet switched to', async () => {
    const card = await open();
    env.get = [answer({ wallet: { id: 3, name: 'Second' }, remoteSigning: true, serveProofs: false, devices: PAIRED.devices })];
    env.wallet.id = 12;
    await flushPromises();
    expect(asked('GET_PHONE_PROVING')).toHaveLength(2);
    expect(card.text()).toContain('crossDevice.settings.serveProofsWhere:{"wallet":"Second"}');
  });
});
