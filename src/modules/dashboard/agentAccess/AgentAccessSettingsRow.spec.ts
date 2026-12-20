// Settings → Advanced → AI assistant access. With Gero's flag off or the person's switch off the
// connector answers nothing: the row then offers no pairing and no more access, says why, and
// still lets what was let in be narrowed and removed.
import { createTestVuetify } from '@test/helpers/vuetify';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import * as Vue from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ status: null as unknown, pair: vi.fn() }));

vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
vi.mock('./agentAccessClient', async (original) => ({
  ...(await original<typeof import('./agentAccessClient')>()),
  createAgentAccessClient: () => ({
    status: async () => env.status,
    setEnabled: vi.fn(),
    pair: env.pair,
    remove: vi.fn(),
    setScopes: vi.fn(),
    activity: async () => ({ entries: [] }),
  }),
}));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isAgentAccessEnabled: () => true } }));
vi.mock('@/stores/geroStore', () => ({ geroStore: Vue.reactive({ wallets: { 7: { id: 7, name: 'Daily' } } }) }));
vi.mock('@/shared/utils/walletAccount', () => ({ walletDisplayName: (record: { name: string }) => record.name }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/plugins/i18n', () => ({ default: { locale: 'us' }, getLocaleCode: () => 'en-US' }));
vi.mock('@/shared/components/ToggleSwitch.vue', () => ({ default: {
  props: { modelValue: Boolean, disabled: Boolean },
  template: '<button type="button" class="toggle" :data-on="String(modelValue)" :disabled="disabled" />',
} }));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: { template: '<div class="dialog"><slot /></div>' } }));

import AgentAccessSettingsRow from './AgentAccessSettingsRow.vue';
import { AgentAccessError, type AgentAccessStatus } from './agentAccessClient';

const status = (over: Partial<AgentAccessStatus> = {}): AgentAccessStatus => ({
  flag: true,
  enabled: true,
  connected: false,
  walletId: 7,
  canPair: true,
  pairings: [{
    id: 'aabbccdd', port: 50_000, createdAt: 1, usedAt: 1, lastUsedAt: 1, walletIds: [7], link: 'waiting',
    scopes: { balance: true, tokens: true, history: false, address: true, staking: true, unlock: false },
  }],
  networks: ['Preprod'],
  bridge: { min: '0.2.0', recommended: '0.2.0' },
  ...over,
});

const views: VueWrapper[] = [];
async function render(shown: AgentAccessStatus) {
  env.status = shown;
  const view = mount(AgentAccessSettingsRow as unknown as Parameters<typeof mount>[0], { global: { plugins: [createTestVuetify()] } });
  views.push(view);
  await flushPromises();
  return view;
}
const pairButton = (view: VueWrapper) => view.findAll('button').find(button => button.text().includes('settings.agentAccess.pair'));
const box = (view: VueWrapper, scope: string) => view.findAll('.v-checkbox').find(item => item.text().includes(`scope.${scope}`))!.find('input');
const disabled = (view: VueWrapper, scope: string) => box(view, scope).attributes('disabled') !== undefined;

afterEach(() => {
  for (const view of views.splice(0)) view.unmount();
  vi.clearAllMocks();
});

describe('the AI assistant access row', () => {
  it('offers pairing and more access while the connector runs', async () => {
    const view = await render(status());
    expect(pairButton(view)).toBeDefined();
    expect(disabled(view, 'history')).toBe(false);
    expect(view.text()).toContain('settings.agentAccess.statusNotConnected');
    expect(view.text()).toContain('settings.agentAccess.link.waiting');
    expect(view.text()).not.toContain('settings.agentAccess.unavailable');
    expect(view.text()).not.toContain('settings.agentAccess.switchedOff');
  });

  it('offers no pairing and no more access while Gero has the connector off, and says so', async () => {
    const view = await render(status({ flag: false }));
    expect(pairButton(view)).toBeUndefined();
    expect(view.text()).toContain('settings.agentAccess.unavailable');
    // Nothing is connected or waiting: no bridge is dialled while it is off.
    expect(view.text()).not.toContain('settings.agentAccess.statusNotConnected');
    expect(view.text()).not.toContain('settings.agentAccess.link.waiting');
    // What is off cannot be given; what is on can still be taken away, and the pairing removed.
    expect(disabled(view, 'history')).toBe(true);
    expect(disabled(view, 'balance')).toBe(false);
    expect(view.text()).toContain('common.remove');
    // The reason is Gero's, not that another wallet is open.
    expect(view.text()).not.toContain('settings.agentAccess.otherWalletHint');
  });

  it('offers no more access while the person has it switched off, and says so', async () => {
    const view = await render(status({ enabled: false }));
    expect(pairButton(view)).toBeUndefined();
    expect(view.text()).toContain('settings.agentAccess.switchedOff');
    expect(disabled(view, 'history')).toBe(true);
    expect(disabled(view, 'balance')).toBe(false);
    expect(view.text()).not.toContain('settings.agentAccess.otherWalletHint');
  });

  it('keeps the hint about the other wallet for a running connector', async () => {
    const view = await render(status({ walletId: 8 }));
    expect(view.text()).toContain('settings.agentAccess.otherWalletHint');
    expect(disabled(view, 'history')).toBe(true);
  });

  it.each([
    ['NOT_AVAILABLE', 'settings.agentAccess.unavailable'],
    ['NOT_ENABLED', 'settings.agentAccess.switchedOff'],
  ])('says why when the worker answers %s to a pairing', async (code, text) => {
    const view = await render(status());
    env.pair.mockRejectedValueOnce(new AgentAccessError(code));
    await pairButton(view)!.trigger('click');
    await flushPromises();
    expect(view.find('.agent-access-error').text()).toBe(text);
  });
});
