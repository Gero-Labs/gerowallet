import { mockGlobalProperties } from '@test/helpers/globalProperties';
import * as Vue from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { env, stub } = vi.hoisted(() => ({
  env: {
    // The background: LOGIN answers with `loginSucceeds`, everything else with success.
    loginSucceeds: true,
    agentEnabled: false,
    // The chains the network registry says the AI assistant connector serves.
    servedChains: ['Cardano'],
    send: vi.fn(),
    removeWallet: vi.fn(),
    push: vi.fn(),
  },
  stub: () => ({ default: { render: () => null } }),
}));
vi.mock('@/modules/dashboard/components/SubmitApiSettingsRow.vue', stub);
vi.mock('@/modules/dashboard/agentAccess/AgentAccessSettingsRow.vue', () => ({
  default: { name: 'AgentAccessSettingsRow', props: ['offer'], emits: ['manage'], render: () => null },
}));
vi.mock('@/shared/components/ToggleSwitch.vue', stub);
vi.mock('@bringweb3/chrome-extension-kit', () => ({ getTurnOff: async () => ({ isTurnedOff: false }), setTurnOff: vi.fn() }));
vi.mock('@/utils/networks', () => ({ default: {
  resolveCashbackSupport: () => false, resolveStakingSupport: () => false,
  // The AI assistant row and its Manage shortcut ask the registry which chains the connector serves.
  resolveAgentAccessChain: (chain: string) => env.servedChains.includes(chain),
} }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: env.send } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({ config: {}, loggedWallet: null as unknown }) }));
vi.mock('@/stores/midnightStore', () => ({ midnightStore: Vue.reactive({ proofServer: { mode: 'remote' } }) }));
vi.mock('@/stores/geroStore', () => ({
  geroStore: Vue.reactive({ wallets: {} as Record<number, unknown> }),
  default: { removeWallet: env.removeWallet },
}));
vi.mock('@/stores/featureFlagsStore', () => ({
  featureFlagsStore: { isAgentAccessEnabled: () => env.agentEnabled, isCopilotEnabled: () => false, isLiveChatEnabled: () => false, isSubmitApiEnabled: () => false },
}));
vi.mock('@/stores/agentDockPrefsStore', () => ({ agentDockPrefsStore: { hidden: false, setHidden: vi.fn() } }));
vi.mock('@/db/wallet-db', () => ({ setWalletConfiguration: vi.fn() }));
vi.mock('@/stores/modules/card', () => ({ default: { logout: vi.fn(async () => undefined) } }));
vi.mock('@/plugins/snackbar', () => ({ default: { fireSuccess: vi.fn(), setError: vi.fn() } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/composables/useFeatureNotifications', () => ({ isFeatureNew: () => false, markFeatureAsSeen: vi.fn() }));

import snackbar from '@/plugins/snackbar';
import AdvancedSettingsTab from './AdvancedSettingsTab.vue';
import { geroStore } from '@/stores/geroStore';
import { walletStore } from '@/stores/walletStore';
import { MessageTypes } from '@/models/MessageTypes';

const base = { chain: 'Cardano', network: 'Mainnet', type: 'Normal', encryptionMethod: 'password' };
const daily = { id: 1, name: 'Daily', ...base, publicKey: 'xpub-0' };
const added = { id: 2, name: 'Account #1', ...base, publicKey: 'xpub-1', accountIndex: 1, parentWalletId: 1 };

function render(loggedWallet: Record<string, unknown>) {
  geroStore.wallets = { 1: daily, 2: added } as unknown as typeof geroStore.wallets;
  walletStore.loggedWallet = loggedWallet;
  return mount(AdvancedSettingsTab as unknown as Parameters<typeof mount>[0], {
    attachTo: document.body,
    global: {
      plugins: [createTestVuetify()],
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key, $router: { push: env.push } }) },
      stubs: { 'v-window-item': { template: '<div><slot /></div>' } },
    },
  });
}

/** Clicks the Danger zone button, then Yes in its confirmation. */
async function confirmRemoval(label: string): Promise<void> {
  const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
  button(label)!.click();
  await flushPromises();
  button('common.yes')!.click();
  await flushPromises();
}

/** The message types the background was sent, in order. */
const sent = () => env.send.mock.calls.map(([request]) => request.method);

beforeEach(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- minimal stand-in for the chrome namespace
  (globalThis as any).chrome = { storage: { local: { get: (_key: string, cb: (r: object) => void) => cb({}), set: vi.fn() } } };
  env.send.mockImplementation(async (request: { method: string }) => ({
    data: { success: request.method === MessageTypes.LOGIN ? env.loginSucceeds : true },
  }));
});
afterEach(() => {
  vi.clearAllMocks();
  env.loginSucceeds = true;
  env.agentEnabled = false;
  env.servedChains = ['Cardano'];
  document.body.innerHTML = '';
});

// From a review: the row asked for Cardano by name while its Manage handler asked the registry.
it.each([
  ['a chain the registry serves, whatever its name', 'Bitcoin', ['Bitcoin'], true],
  ['Cardano, while the registry serves it', 'Cardano', ['Cardano'], true],
  ['Cardano, once the registry no longer serves it', 'Cardano', [], false],
  ['a chain the registry does not serve', 'Bitcoin', ['Cardano'], false],
])('offers the AI assistant row and its Manage shortcut for %s', async (_what, chain, served, offered) => {
  env.servedChains = served;
  env.agentEnabled = true;
  const view = render({ ...daily, chain });
  try {
    const row = view.getComponent({ name: 'AgentAccessSettingsRow' });
    expect(row.props('offer')).toBe(offered);
    row.vm.$emit('manage');
    expect(env.push).toHaveBeenCalledTimes(offered ? 1 : 0);
  } finally {
    view.unmount();
  }
});

it('closes Settings and navigates to Agentic Wallet only while the flag still allows it', async () => {
  const view = render(daily);
  try {
    const row = view.getComponent({ name: 'AgentAccessSettingsRow' });
    row.vm.$emit('manage');
    expect(env.push).not.toHaveBeenCalled();
    expect(view.emitted('close')).toBeUndefined();
    env.agentEnabled = true;
    row.vm.$emit('manage');
    expect(view.emitted('close')).toHaveLength(1);
    expect(env.push).toHaveBeenCalledWith('/agentic-wallet');
  } finally {
    view.unmount();
  }
});

describe('Remove account on an added account', () => {
  it('switches to the wallet’s account #0 first, then removes only that account', async () => {
    render(added);
    await flushPromises();

    await confirmRemoval('accounts.removeAccount');

    const login = env.send.mock.calls.find(([request]) => request.method === MessageTypes.LOGIN)![0];
    expect(login.data.wallet).toMatchObject({ id: 1 });
    expect(sent().indexOf(MessageTypes.LOGIN)).toBeLessThan(sent().indexOf(MessageTypes.NOTIFY_WALLET_REMOVED));
    expect(env.removeWallet.mock.calls).toEqual([[2]]);
    expect(sent()).not.toContain(MessageTypes.LOGOUT);
    expect(env.push).not.toHaveBeenCalled();
  });

  it('removes the account and logs out when the switch fails', async () => {
    env.loginSucceeds = false;
    render(added);
    await flushPromises();

    await confirmRemoval('accounts.removeAccount');

    expect(env.removeWallet.mock.calls).toEqual([[2]]);
    expect(sent()).toContain(MessageTypes.LOGOUT);
  });
});

describe('Delete wallet on account #0', () => {
  it('removes its added accounts with it and logs out', async () => {
    render(daily);
    await flushPromises();

    await confirmRemoval('settings.deleteWallet');

    expect(env.removeWallet.mock.calls).toEqual([[1], [2]]);
    // The AI assistant connector forgets each wallet before its record goes (its id can come back).
    const told = env.send.mock.calls
      .map(([request], index) => ({ request, order: env.send.mock.invocationCallOrder[index] }))
      .filter(({ request }) => request.method === 'AGENT_WALLET_REMOVED');
    expect(told.map(({ request }) => request.data.walletId)).toEqual([1, 2]);
    told.forEach(({ order }, index) => expect(order).toBeLessThan(env.removeWallet.mock.invocationCallOrder[index]));
    expect(sent()).not.toContain(MessageTypes.LOGIN);
    expect(sent()).toContain(MessageTypes.LOGOUT);
  });
});

it.each(['failure', 'rejection'])('releases the resync button and reports a background %s', async failure => {
  const view = render(daily);
  await flushPromises();
  if (failure === 'failure') env.send.mockResolvedValueOnce({ data: { success: false } });
  else env.send.mockRejectedValueOnce(new Error('background stopped'));
  const button = view.findAll('button').find(b => b.text().includes('settings.reSync'))!;
  await button.trigger('click');
  await flushPromises();
  expect(sent()).toContain(MessageTypes.RESYNC);
  expect(snackbar.setError).toHaveBeenCalledWith('common.somethingWentWrong');
  expect(view.emitted('loading')).toEqual([[true], [false]]);
  expect(button.attributes('disabled')).toBeUndefined();
  view.unmount();
});
