// Settings keeps the revocation path when the dashboard becomes unavailable.
import { createTestVuetify } from '@test/helpers/vuetify';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import * as Vue from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ status: null as unknown, asked: 0, pair: vi.fn(), activity: vi.fn(), remove: vi.fn(), setEnabled: vi.fn(), setName: vi.fn(), flag: { on: true } }));

vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
vi.mock('./agentAccessClient', async (original) => ({
  ...(await original<typeof import('./agentAccessClient')>()),
  createAgentAccessClient: () => ({
    status: async () => {
      env.asked += 1;
      return env.status;
    },
    setEnabled: env.setEnabled,
    pair: env.pair,
    remove: env.remove,
    setScopes: vi.fn(),
    setName: env.setName,
    activity: env.activity,
  }),
}));
vi.mock('@/stores/featureFlagsStore', () => {
  // The page's own copy of Gero's flag, as the flag service keeps it: reactive.
  env.flag = Vue.reactive({ on: true });
  // Proposals (phase 2) have their own flag; off here, so the page is the read-only one these tests describe.
  return { featureFlagsStore: { isAgentAccessEnabled: () => env.flag.on, isAgentProposalsEnabled: () => false } };
});
vi.mock('@/stores/geroStore', () => ({ geroStore: Vue.reactive({ wallets: { 7: { id: 7, name: 'Daily' } } }) }));
vi.mock('@/shared/utils/walletAccount', () => ({ walletDisplayName: (record: { name: string }) => record.name }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/plugins/i18n', () => ({ default: { locale: 'us' }, getLocaleCode: () => 'en-US' }));
vi.mock('@/shared/components/ToggleSwitch.vue', () => ({ default: {
  props: { modelValue: Boolean, disabled: Boolean },
  template: '<button type="button" class="toggle" :data-on="String(modelValue)" :disabled="disabled" />',
} }));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: { template: '<div class="dialog"><slot /></div>' } }));

vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({ loggedWallet: { id: 7, name: 'Daily', chain: 'Cardano', network: 'Preprod' }, config: { hideBalances: false } }) }));
vi.mock('./AgentUsage.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/shared/components/InfoTooltip.vue', () => ({ default: { template: '<span />' } }));

import AgentWalletPage from './AgentWalletPage.vue';
import AgentDashboard from './AgentDashboard.vue';
import AgentAccessSettingsRow from './AgentAccessSettingsRow.vue';
import AgentPairDialog from './AgentPairDialog.vue';
import us from '@/plugins/i18n/us';
import de from '@/plugins/i18n/de';
import es from '@/plugins/i18n/es';
import jp from '@/plugins/i18n/jp';
import { AgentAccessError, type AgentAccessStatus } from './agentAccessClient';
import { networkNames } from './useAgentAccess';
import { walletStore } from '@/stores/walletStore';

const status = (over: Partial<AgentAccessStatus> = {}): AgentAccessStatus => ({
  flag: true,
  enabled: true,
  connected: false,
  walletId: 7,
  canPair: true,
  pairings: [{
    id: 'aabbccdd', port: 50_000, createdAt: 1, usedAt: 1, lastUsedAt: 1, walletIds: [7], link: 'waiting', name: null, shared: false,
    scopes: { balance: true, tokens: true, history: false, address: true, staking: true, unlock: false, trading: false, x402: false, propose: false, phone: false },
  }],
  networks: ['Preprod'],
  bridge: { min: '0.2.0', recommended: '0.2.0' },
  ...over,
});

const views: VueWrapper[] = [];
/**
 * The row in Settings, or (`dashboard`) the Agentic Wallet page. On the page everything that is
 * set for an app is in its settings dialog, so the first app's is opened (`settings`), as its
 * Settings button does.
 */
async function render(shown: AgentAccessStatus, dashboard = false, settings = dashboard) {
  env.status = shown;
  env.activity.mockResolvedValue({ entries: [] });
  const global = { plugins: [createTestVuetify()] };
  const view = dashboard ? mount(AgentDashboard, { global }) : mount(AgentAccessSettingsRow, { props: { offer: true }, global });
  views.push(view);
  await flushPromises();
  if (settings) await openSettings(view);
  return view;
}
async function openSettings(view: VueWrapper) {
  const open = view.find('[data-test="agent-settings-open"]');
  if (!open.exists()) return;
  await open.trigger('click');
  await flushPromises();
}
/** Remove, in the open settings dialog of an app: the dialog closes and the page asks to confirm. */
const removeApp = (view: VueWrapper) => view.get('[data-test="agent-settings-remove"]').trigger('click');
const pairButton = (view: VueWrapper) => view.findAll('button').find(button => button.text().includes('agentWallet.pair'));
const box = (view: VueWrapper, scope: string) => view.findAll('.v-checkbox').find(item => item.text().includes(`scope.${scope}`))!.find('input');
const disabled = (view: VueWrapper, scope: string) => box(view, scope).attributes('disabled') !== undefined;
const offered = (view: VueWrapper, scope: string) => view.findAll('.v-checkbox').some(item => item.text().includes(`scope.${scope}`));

const toggleDisabled = (view: VueWrapper) => view.find('.toggle').attributes('disabled') !== undefined;

afterEach(() => {
  for (const view of views.splice(0)) view.unmount();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
  env.flag.on = true;
  walletStore.loggedWallet!.network = 'Preprod';
});

describe('Agentic Wallet and the AI assistant access row', () => {
  it('closes the pairing dialog and redirects home when the flag is withdrawn on the page', async () => {
    env.status = status();
    env.activity.mockResolvedValue({ entries: [] });
    env.pair.mockResolvedValueOnce({ code: 'temporary-example', pairing: { id: 'aabbccdd' } });
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { name: 'agentWallet', path: '/agentic-wallet', component: AgentWalletPage },
        { path: '/', component: { render: () => null } },
      ],
    });
    await router.push('/agentic-wallet');
    const view = mount(AgentWalletPage, { global: { plugins: [createTestVuetify(), router] } });
    views.push(view);
    await flushPromises();
    await pairButton(view)!.trigger('click');
    await flushPromises();
    expect(view.text()).toContain('temporary-example');
    env.flag.on = false;
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/');
    expect(view.find('.agentic').exists()).toBe(false);
    expect(view.text()).not.toContain('temporary-example');
  });

  it('offers a Manage shortcut instead of exposing pairing codes in Settings', async () => {
    const view = await render(status());
    expect(view.text()).toContain('settings.agentAccess.statusNotConnected');
    const manage = view.findAll('button').find(button => button.text().includes('agentWallet.manage'));
    await manage!.trigger('click');
    expect(view.emitted('manage')).toHaveLength(1);
    expect(pairButton(view)).toBeUndefined();
    expect(view.find('.v-checkbox').exists()).toBe(false);
  });

  it('keeps only the existing revocation path when the flag is off', async () => {
    env.flag.on = false;
    const empty = await render(status({ flag: false, pairings: [] }));
    expect(empty.text()).toBe('');
    const view = await render(status({ flag: false }));
    expect(view.text()).not.toContain('agentWallet.manage');
    expect(disabled(view, 'balance')).toBe(false);
    expect(disabled(view, 'history')).toBe(true);
    expect(view.text()).toContain('common.remove');
  });

  it('offers pairing and more access while the connector runs', async () => {
    const view = await render(status(), true);
    expect(pairButton(view)).toBeDefined();
    expect(disabled(view, 'history')).toBe(false);
    expect(view.text()).toContain('settings.agentAccess.link.waiting');
    expect(view.text()).not.toContain('settings.agentAccess.unavailable');
    expect(view.text()).not.toContain('settings.agentAccess.switchedOff');
  });

  it('names the served networks as a list a sentence can carry', () => {
    expect(networkNames(['Preprod'], 'conjunction', 'en-US')).toBe('Preprod');
    expect(networkNames(['Mainnet', 'Preprod'], 'conjunction', 'en-US')).toBe('Mainnet and Preprod');
    expect(networkNames(['Mainnet', 'Preprod'], 'disjunction', 'en-US')).toBe('Mainnet or Preprod');
    expect(networkNames(['Mainnet', 'Preprod'], 'disjunction', 'de-DE')).toBe('Mainnet oder Preprod');
    expect(networkNames([], 'conjunction', 'en-US')).toBe('');
  });

  it('offers the x402 checkout and its permission on a Preprod wallet', async () => {
    const view = await render(status({ networks: ['Mainnet', 'Preprod'] }), true);
    expect(view.find('[data-test="agent-trading"]').exists()).toBe(true);
    expect(view.find('[data-test="agent-x402"]').exists()).toBe(true);
    expect(offered(view, 'x402')).toBe(true);
  });

  it('pairs on a Mainnet wallet, with the x402 checkout and its permission as on Preprod', async () => {
    walletStore.loggedWallet!.network = 'Mainnet';
    const view = await render(status({ networks: ['Mainnet', 'Preprod'] }), true);
    expect(pairButton(view)!.attributes('disabled')).toBeUndefined();
    expect(view.find('[data-test="agent-trading"]').exists()).toBe(true);
    expect(view.find('[data-test="agent-x402"]').exists()).toBe(true);
    expect(offered(view, 'x402')).toBe(true);
    expect(offered(view, 'trading')).toBe(true);
  });

  it('offers the x402 checkout on a test network the registry names, like on any other', async () => {
    walletStore.loggedWallet!.network = 'Preview';
    const view = await render(status({ networks: ['Mainnet', 'Preprod', 'Preview'] }), true);
    expect(view.find('[data-test="agent-x402"]').exists()).toBe(true);
    expect(offered(view, 'x402')).toBe(true);
  });

  it('offers no x402 checkout and no new x402 permission on a network with no checkout', async () => {
    walletStore.loggedWallet!.network = 'Testnet';
    const view = await render(status({ networks: ['Mainnet', 'Preprod'] }), true);
    expect(view.find('[data-test="agent-x402"]').exists()).toBe(false);
    expect(offered(view, 'x402')).toBe(false);
  });

  it('still shows an x402 permission that is on, on a network with no checkout, so it can be taken away', async () => {
    walletStore.loggedWallet!.network = 'Testnet';
    const base = status().pairings[0];
    const view = await render(status({ pairings: [{ ...base, scopes: { ...base.scopes, x402: true } }] }), true);
    expect(offered(view, 'x402')).toBe(true);
    expect(disabled(view, 'x402')).toBe(false);
  });

  it('offers no pairing and no more access while Gero has the connector off, and says so', async () => {
    const view = await render(status({ flag: false }), true);
    expect(pairButton(view)).toBeUndefined();
    expect(view.text()).toContain('settings.agentAccess.unavailable');
    // Nothing is connected or waiting: no bridge is dialled while it is off.
    expect(view.text()).not.toContain('settings.agentAccess.statusConnected');
    expect(view.text()).not.toContain('settings.agentAccess.link.waiting');
    // What is off cannot be given; what is on can still be taken away, and the pairing removed.
    expect(disabled(view, 'history')).toBe(true);
    expect(disabled(view, 'balance')).toBe(false);
    expect(view.find('[data-test="agent-settings-remove"]').attributes('disabled')).toBeUndefined();
    // The reason is Gero's, not that another wallet is open.
    expect(view.text()).not.toContain('settings.agentAccess.otherWalletHint');
  });

  it('offers no more access while the person has it switched off, and says so', async () => {
    const view = await render(status({ enabled: false }), true);
    expect(pairButton(view)).toBeUndefined();
    expect(view.text()).toContain('settings.agentAccess.switchedOff');
    expect(disabled(view, 'history')).toBe(true);
    expect(disabled(view, 'balance')).toBe(false);
    expect(view.text()).not.toContain('settings.agentAccess.otherWalletHint');
  });

  it('keeps the hint about the other wallet for a running connector', async () => {
    const view = await render(status({ walletId: 8 }), true);
    expect(view.text()).toContain('settings.agentAccess.otherWalletHint');
    expect(disabled(view, 'history')).toBe(true);
  });

  // With the flag and the switch both off the row asks the worker nothing on its own, so without
  // these it stayed as it was drawn: the switch disabled until Settings was opened again.
  it('follows Gero turning the connector back on without being opened again', async () => {
    env.flag.on = false;
    const view = await render(status({ flag: false, enabled: false }));
    expect(toggleDisabled(view)).toBe(true);
    expect(view.text()).toContain('settings.agentAccess.unavailable');

    env.status = status({ enabled: false });
    env.flag.on = true;
    await flushPromises();
    expect(toggleDisabled(view)).toBe(false);
    expect(view.text()).toContain('settings.agentAccess.switchedOff');
  });

  it('asks the worker again while its answer is behind what the page knows about the flag', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    env.flag.on = false;
    const view = await render(status({ flag: false, enabled: false }));
    Object.defineProperty(view.element, 'offsetParent', { value: document.body, configurable: true });

    // The page hears of the flag first; the worker reads it from the mirror the page then writes.
    env.flag.on = true;
    await flushPromises();
    expect(toggleDisabled(view)).toBe(true);
    env.status = status({ enabled: false });
    await vi.advanceTimersByTimeAsync(3_000);
    await flushPromises();
    expect(toggleDisabled(view)).toBe(false);

    // They agree and the connector is off: nothing more is asked.
    const asked = env.asked;
    await vi.advanceTimersByTimeAsync(9_000);
    expect(env.asked).toBe(asked);
  });

  it('ignores a slow poll that resolves after a permission or pairing change', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const view = await render(status(), true);
    Object.defineProperty(view.element, 'offsetParent', { value: document.body, configurable: true });
    let resolvePoll!: (value: AgentAccessStatus) => void;
    env.status = new Promise<AgentAccessStatus>(resolve => { resolvePoll = resolve; });
    await vi.advanceTimersByTimeAsync(3000);
    await removeApp(view);
    env.status = status({ pairings: [] });
    await view.get('[data-test="confirm"]').trigger('click');
    await flushPromises();
    resolvePoll(status());
    await flushPromises();
    expect(view.text()).toContain('agentWallet.emptyApps');
    expect(view.find('.agent-access-card').exists()).toBe(false);
  });

  it('does not present incomplete usage as zero and retries without disabling removal', async () => {
    env.activity.mockRejectedValueOnce(new Error('unavailable'));
    const view = await render(status(), true);
    expect(view.text()).toContain('agentWallet.activityError');
    expect(view.find('[data-test="agent-settings-remove"]').attributes('disabled')).toBeUndefined();
    expect(view.find('.recent').exists()).toBe(false);
    await view.findAll('button').find(b => b.text() === 'common.retry')!.trigger('click');
    await flushPromises();
    expect(view.find('.recent').exists()).toBe(true);
  });

  it('discards the one-time pairing code after closing the setup dialog', async () => {
    env.pair.mockResolvedValueOnce({ code: 'temporary-example', pairing: { id: 'aabbccdd' } });
    const view = await render(status(), true);
    await pairButton(view)!.trigger('click');
    await flushPromises();
    expect(view.get('.agent-access-code').text()).toBe('temporary-example');
    await view.findAll('button').find(b => b.text() === 'common.done')!.trigger('click');
    expect(view.text()).not.toContain('temporary-example');
  });

  // One button at the bottom that only said "Copied" did not say what it had copied, and the two
  // commands had no copy control at all. Each thing to copy carries its own.
  it('gives the code and each command its own copy control, and none at the bottom of the dialog', async () => {
    const written: string[] = [];
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { written.push(value); } } });
    try {
      env.pair.mockResolvedValueOnce({ code: 'temporary-example', pairing: { id: 'aabbccdd' } });
      // Only the pair dialog is open: no app's settings under it.
      const view = await render(status(), true, false);
      await pairButton(view)!.trigger('click');
      await flushPromises();
      // Each control has its own id, so nothing here depends on the order the rows are drawn in.
      const ids = () => view.findAll('[data-test^="agent-copy-"]').map(copy => copy.attributes('data-test')).sort();
      const press = async (id: string): Promise<string | undefined> => {
        await view.get(`[data-test="${id}"]`).trigger('click');
        await flushPromises();
        return written.at(-1);
      };
      const choose = async (name: string) => {
        await view.findAll('.agent-access-app').find(app => app.text() === name)!.trigger('click');
      };

      // Claude Desktop installs a file: the code is the only thing to copy.
      expect(ids()).toEqual(['agent-copy-code']);

      await choose('Claude Code');
      expect(ids()).toEqual(['agent-copy-add', 'agent-copy-code', 'agent-copy-pair']);
      expect(await press('agent-copy-code')).toBe('temporary-example');
      expect(await press('agent-copy-pair')).toBe('npx -y @gerowallet/agent-bridge pair');
      expect(await press('agent-copy-add')).toMatch(/^claude mcp add gero -- (cmd \/c )?npx -y @gerowallet\/agent-bridge$/);
      // Each control sits in the box of the thing it copies.
      expect(view.find('.agent-access-code [data-test="agent-copy-code"]').exists()).toBe(true);
      expect(view.findAll('.agent-access-command [data-test^="agent-copy-"]')).toHaveLength(2);

      await choose('settings.agentAccess.pairAppOther');
      expect(ids()).toEqual(['agent-copy-add', 'agent-copy-code', 'agent-copy-pair']);
      expect(await press('agent-copy-add')).toBe('npx -y @gerowallet/agent-bridge');

      // The footer is the way out, nothing else.
      expect(view.findAll('.v-card-actions button').map(button => button.text())).toEqual(['common.done']);
      // The code and the commands still read as before.
      expect(view.get('.agent-access-code').text()).toBe('temporary-example');
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });

  it('confirms removal and sends exactly the selected pairing ID', async () => {
    const view = await render(status(), true);
    await removeApp(view);
    // The settings dialog is gone, and nothing is removed before the question is answered.
    expect(view.find('[data-test="agent-settings"]').exists()).toBe(false);
    expect(env.remove).not.toHaveBeenCalled();
    env.status = status({ pairings: [] });
    await view.get('[data-test="confirm"]').trigger('click');
    await flushPromises();
    expect(env.remove).toHaveBeenCalledWith('aabbccdd');
    expect(view.text()).toContain('agentWallet.emptyApps');
  });

  it.each([
    ['NOT_AVAILABLE', 'settings.agentAccess.unavailable'],
    ['NOT_ENABLED', 'settings.agentAccess.switchedOff'],
  ])('says why when the worker answers %s to a pairing', async (code, text) => {
    const view = await render(status(), true);
    env.pair.mockRejectedValueOnce(new AgentAccessError(code));
    await pairButton(view)!.trigger('click');
    await flushPromises();
    expect(view.find('.agent-access-error').text()).toBe(text);
  });
});

// The approval route: a paired app has a name its owner gives it, which their phone shows when the
// app asks for a payment. The worker says whether names are offered (`naming`).
describe('the name of a paired app', () => {
  /** The input of a Vuetify field, wherever the test id landed. */
  const input = (view: VueWrapper, id: string) => {
    const found = view.get(`[data-test="${id}"]`);
    return (found.element.tagName === 'INPUT' ? found : found.get('input')) as ReturnType<VueWrapper['get']>;
  };
  const valueOf = (view: VueWrapper, id: string) => (input(view, id).element as HTMLInputElement).value;
  const choose = async (view: VueWrapper, name: string) => {
    await view.findAll('.agent-access-app').find(app => app.text() === name)!.trigger('click');
  };
  const done = async (view: VueWrapper) => {
    await view.findAll('button').find(b => b.text() === 'common.done')!.trigger('click');
    await flushPromises();
  };
  async function pairing(shown: AgentAccessStatus) {
    env.pair.mockResolvedValueOnce({ code: 'temporary-example', pairing: { id: 'aabbccdd' } });
    env.setName.mockResolvedValue({ pairing: {} });
    const view = await render(shown, true, false);
    await pairButton(view)!.trigger('click');
    await flushPromises();
    return view;
  }
  const named = (name: string | null, over: Partial<AgentAccessStatus> = {}) => {
    const base = status();
    return status({ naming: true, pairings: [{ ...base.pairings[0], name }], ...over });
  };

  it('is asked for when the app is paired: suggested from the picked app, and saved on Done', async () => {
    const view = await pairing(status({ naming: true }));
    expect(valueOf(view, 'agent-app-name')).toBe('Claude Desktop');
    await choose(view, 'Claude Code');
    expect(valueOf(view, 'agent-app-name')).toBe('Claude Code');
    // Another app is named by its owner: nothing is suggested.
    await choose(view, 'settings.agentAccess.pairAppOther');
    expect(valueOf(view, 'agent-app-name')).toBe('');
    await choose(view, 'Claude Code');
    await done(view);
    expect(env.setName.mock.calls).toEqual([['aabbccdd', 'Claude Code']]);
    expect(view.find('[data-test="agent-app-name"]').exists()).toBe(false);
  });

  it('keeps what the owner typed when they pick another app afterwards', async () => {
    const view = await pairing(status({ naming: true }));
    await input(view, 'agent-app-name').setValue('  Work assistant ');
    await choose(view, 'Claude Code');
    expect(valueOf(view, 'agent-app-name')).toBe('  Work assistant ');
    await done(view);
    expect(env.setName.mock.calls).toEqual([['aabbccdd', 'Work assistant']]);
  });

  it('names nothing when the field is left empty, or the dialog is closed any other way', async () => {
    const empty = await pairing(status({ naming: true }));
    await input(empty, 'agent-app-name').setValue('   ');
    await done(empty);
    expect(env.setName).not.toHaveBeenCalled();

    const closed = await pairing(status({ naming: true }));
    closed.findComponent(AgentPairDialog).vm.$emit('close');
    await flushPromises();
    expect(closed.findComponent(AgentPairDialog).exists()).toBe(false);
    expect(env.setName).not.toHaveBeenCalled();
  });

  it('has no place in the dialog while names are not offered, and Done names nothing', async () => {
    const view = await pairing(status());
    expect(view.find('[data-test="agent-app-name"]').exists()).toBe(false);
    await done(view);
    expect(env.setName).not.toHaveBeenCalled();
  });

  // The field sits between the picker and the steps for every app, and Done stays the only way
  // out at the bottom: picking another app changes neither the dialog's parts nor its footer.
  it('keeps the dialog\'s parts and its footer whichever app is picked', async () => {
    const view = await pairing(status({ naming: true }));
    const parts = () => Array.from(view.get('.dialog .v-card-text').element.children, child => child.tagName + '.' + child.className.split(' ')[0]);
    const first = parts();
    for (const app of ['Claude Code', 'settings.agentAccess.pairAppOther', 'Claude Desktop']) {
      await choose(view, app);
      expect(parts()).toEqual(first);
      expect(view.find('[data-test="agent-app-name"]').exists()).toBe(true);
      expect(view.findAll('.v-card-actions button').map(button => button.text())).toEqual(['common.done']);
    }
    // The steps keep the room of the longest set, as before the name field.
    expect(view.find('.agent-access-steps').exists()).toBe(true);
  });

  it('is what the apps list calls the app, and an app without one keeps "Assistant <id>"', async () => {
    const withName = await render(named('Claude Desktop'), true);
    expect(withName.get('.client-title').text()).toContain('Claude Desktop');
    expect(withName.get('.client-title').text()).not.toContain('settings.agentAccess.pairingName');
    const without = await render(named(null), true);
    expect(without.get('.client-title').text()).toContain('settings.agentAccess.pairingName');
    // In Settings too, where existing pairings stay listed.
    env.flag.on = false;
    const row = await render(named('Claude Desktop', { flag: false }));
    expect(row.text()).toContain('Claude Desktop');
  });

  it('can be changed in the app\'s settings, and taken away by saving an empty one', async () => {
    env.setName.mockResolvedValue({ pairing: {} });
    const view = await render(named('Claude Desktop'), true);
    expect(valueOf(view, 'agent-settings-name')).toBe('Claude Desktop');
    // Nothing to save until something changed.
    expect(view.get('[data-test="agent-settings-save"]').attributes('disabled')).toBeDefined();
    await input(view, 'agent-settings-name').setValue(' Work Claude ');
    await view.get('[data-test="agent-settings-save"]').trigger('click');
    await flushPromises();
    expect(env.setName.mock.calls).toEqual([['aabbccdd', 'Work Claude']]);
    // Saved: the dialog closes.
    expect(view.find('[data-test="agent-settings"]').exists()).toBe(false);

    await openSettings(view);
    await input(view, 'agent-settings-name').setValue('');
    await view.get('[data-test="agent-settings-save"]').trigger('click');
    await flushPromises();
    expect(env.setName.mock.calls.at(-1)).toEqual(['aabbccdd', '']);
  });

  it('has no field while names are not offered', async () => {
    const view = await render(status(), true);
    expect(view.find('[data-test="agent-settings"]').exists()).toBe(true);
    expect(view.find('[data-test="agent-settings-name"]').exists()).toBe(false);
  });

  it('says so when the worker refuses a name, and keeps the dialog and what was typed', async () => {
    env.setName.mockRejectedValueOnce(new AgentAccessError('BAD_NAME'));
    const view = await render(named(null), true);
    await input(view, 'agent-settings-name').setValue('x');
    await view.get('[data-test="agent-settings-save"]').trigger('click');
    await flushPromises();
    expect(view.get('[data-test="agent-settings-error"]').text()).toBe('settings.agentAccess.errors.badName');
    expect(valueOf(view, 'agent-settings-name')).toBe('x');
  });

  it('has its texts in all four languages, each in its own words', () => {
    const keys = ['agentWallet.appNameHelp', 'settings.agentAccess.errors.badName'] as const;
    const english = us as Record<string, string>;
    for (const key of keys) {
      expect(english[key]).toBeTruthy();
      for (const language of [de, es, jp] as Record<string, string>[]) {
        expect(language[key]).toBeTruthy();
        expect(language[key]).not.toBe(english[key]);
      }
    }
    for (const language of [us, de, es, jp] as Record<string, string>[]) {
      expect(language['settings.agentAccess.errors.badName']).toContain('{count}');
    }
  });
});

// With the approval route on, where a request asks is the owner's setting "Ask me on" on the
// Payments tab. The pairing's `phone` permission is retired: not drawn, on or off.
describe('the phone permission while the approval route is on', () => {
  const withPhone = (on: boolean, over: Partial<AgentAccessStatus> = {}) => {
    const base = status();
    return status({ pairings: [{ ...base.pairings[0], scopes: { ...base.pairings[0].scopes, propose: true, phone: on } }], phoneApproval: true, ...over });
  };

  it('is drawn as before while the route is off, for a pairing that holds it', async () => {
    const view = await render(withPhone(true), true);
    expect(offered(view, 'phone')).toBe(true);
    expect(view.text()).toContain('agentWallet.proposals.phoneScopeHelp');
  });

  it('is not drawn while the route is on, whether the pairing holds it or not, and neither is its help', async () => {
    for (const on of [true, false]) {
      const view = await render(withPhone(on, { naming: true, phoneShowsRequests: true }), true);
      expect(offered(view, 'phone')).toBe(false);
      expect(offered(view, 'propose')).toBe(true);
      expect(view.text()).not.toContain('agentWallet.proposals.phoneScopeHelp');
    }
  });
});
