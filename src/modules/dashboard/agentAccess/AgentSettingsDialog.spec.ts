// The settings of one paired app, and the settings for all apps: one dialog, nothing changed until Save.
import { createTestVuetify } from '@test/helpers/vuetify';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import us from '@/plugins/i18n/us';
import de from '@/plugins/i18n/de';
import es from '@/plugins/i18n/es';
import jp from '@/plugins/i18n/jp';

const env = vi.hoisted(() => ({
  proposals: vi.fn(), checkout: vi.fn(), setName: vi.fn(), setScopes: vi.fn(), followShared: vi.fn(), setSharedScopes: vi.fn(),
  settings: vi.fn(), ticker: 'tTEST',
}));
vi.mock('./agentAccessClient', async original => ({
  ...(await original<typeof import('./agentAccessClient')>()),
  createAgentAccessClient: () => ({
    proposals: env.proposals, checkout: env.checkout, setName: env.setName, setScopes: env.setScopes,
    followShared: env.followShared, setSharedScopes: env.setSharedScopes,
  }),
}));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
vi.mock('@/services/notify/notifyStorage', () => ({ requestSettingsTabOnLoad: env.settings }));
vi.mock('@/modules/market/composables/useNativeCurrency', () => ({ currencyTickerNow: () => env.ticker }));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: {
  props: { title: String, subtitle: String },
  template: '<div class="dialog"><h2>{{ title }}</h2><p class="subtitle">{{ subtitle }}</p><slot /></div>',
} }));
vi.mock('@/shared/components/InfoTooltip.vue', () => ({ default: { template: '<span />' } }));
vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key) }),
}));
vi.mock('@/plugins/i18n', () => ({ default: { locale: 'us' }, getLocaleCode: () => 'en-US' }));

import AgentSettingsDialog from './AgentSettingsDialog.vue';
import { AgentAccessError, type AgentAccessStatus } from './agentAccessClient';

const ADDRESS = 'addr_test1' + 'q'.repeat(50) + 'recipientend';
const FIRST = { balance: true, tokens: true, history: false, address: true, staking: true, unlock: false, trading: false, x402: false, propose: false, phone: false };
const APP = {
  id: 'aabbccdd', port: 50_000, createdAt: 1, usedAt: 1, lastUsedAt: 1, walletIds: [7], link: 'waiting' as const, name: 'Claude Desktop',
  scopes: { ...FIRST }, shared: false, label: 'Claude Desktop',
};
const status = (over: Partial<AgentAccessStatus> = {}): AgentAccessStatus => ({
  flag: true, enabled: true, connected: false, walletId: 7, canPair: true, pairings: [APP], networks: ['Preprod'],
  bridge: { min: '0.2.0', recommended: '0.2.0' }, naming: true, sharedScopes: { ...FIRST }, ...over,
});
const NONE = { perPayment: null, perDay: null, recipients: [] as string[] };
const route = (changes: Record<string, unknown> = {}) => ({ mode: 'auto', chosen: null, computer: 'ok', phone: 'ok', lacking: [], ...changes });
const listed = (changes: Record<string, unknown> = {}) => ({
  flag: true, supported: true, password: true, proposals: [], limits: NONE, limitsUnreadable: false,
  phone: { available: true, required: false, unknown: false }, apps: {}, ...changes,
});
const idle = { offer: null, draft: null, receipt: null, limit: null as string | null };

let view: VueWrapper;
interface Options {
  app?: Partial<typeof APP> | null;
  status?: Partial<AgentAccessStatus>;
  pay?: Record<string, unknown>;
  canGrant?: boolean;
  proposals?: boolean;
  checkout?: boolean;
}
/** The settings of `APP`, or with `app: null` the settings for all apps. */
async function show(options: Options = {}) {
  env.proposals.mockResolvedValue(listed(options.pay));
  view = mount(AgentSettingsDialog, {
    props: {
      status: status(options.status),
      app: options.app === null ? undefined : { ...APP, ...options.app },
      walletLine: 'Reads the wallet Daily',
      canGrant: options.canGrant ?? true,
      proposals: options.proposals ?? true,
      checkout: options.checkout ?? false,
      checkoutNetwork: true,
    },
    global: { plugins: [createTestVuetify()] },
  });
  await flushPromises();
  return view;
}
const input = (id: string) => {
  const found = view.get(`[data-test="${id}"]`);
  return found.element.tagName === 'INPUT' || found.element.tagName === 'TEXTAREA' ? found : found.get('input, textarea');
};
const valueOf = (id: string) => (input(id).element as HTMLInputElement).value;
const locked = (id: string) => input(id).attributes('disabled') !== undefined;
const box = (scope: string) => view.findAll('.v-checkbox').find(item => item.text().includes(`scope.${scope}`))!.find('input');
const ticked = (scope: string) => (box(scope).element as HTMLInputElement).checked;
const offered = (scope: string) => view.findAll('.v-checkbox').some(item => item.text().includes(`scope.${scope}`));
const saveButton = () => view.get('[data-test="agent-settings-save"]');
const canSave = () => saveButton().attributes('disabled') === undefined;
async function save() {
  await saveButton().trigger('click');
  await flushPromises();
}
const press = async (id: string) => {
  await view.get(`[data-test="${id}"]`).trigger('click');
  await flushPromises();
};
const radios = () => view.findAll('[data-test="proposal-route"] [role="radio"]');
const checked = () => radios().filter(option => option.attributes('aria-checked') === 'true').map(option => option.attributes('data-test'));
const unavailable = () => radios().filter(option => option.attributes('disabled') !== undefined).map(option => option.attributes('data-test'));
const sent = (action: string) => env.proposals.mock.calls.filter(call => call[1] === action);

beforeEach(() => {
  for (const mock of [env.proposals, env.checkout, env.setName, env.setScopes, env.followShared, env.setSharedScopes, env.settings]) mock.mockReset();
  env.setName.mockResolvedValue({});
  env.setScopes.mockResolvedValue({});
  env.followShared.mockResolvedValue({});
  env.setSharedScopes.mockResolvedValue({});
  env.checkout.mockResolvedValue(idle);
  env.ticker = 'tTEST';
});
afterEach(() => view?.unmount());

describe('the settings of one paired app', () => {
  it('is named for the app and the wallet it reads, and changes nothing until Save', async () => {
    await show();
    expect(view.get('h2').text()).toBe('Claude Desktop');
    expect(view.get('.subtitle').text()).toBe('Reads the wallet Daily');
    expect(canSave()).toBe(false);
    await box('history').setValue(true);
    await input('agent-settings-name').setValue('Work Claude');
    expect(canSave()).toBe(true);
    // Nothing was sent by ticking or typing.
    expect(env.setScopes).not.toHaveBeenCalled();
    expect(env.setName).not.toHaveBeenCalled();
    await save();
    expect(env.setName.mock.calls).toEqual([['aabbccdd', 'Work Claude']]);
    // Only the permission that changed is sent.
    expect(env.setScopes.mock.calls).toEqual([['aabbccdd', { history: true }]]);
    expect(view.emitted('saved')).toHaveLength(1);
    expect(view.emitted('close')).toHaveLength(1);
  });

  it('sends nothing when it is closed without saving', async () => {
    await show();
    await box('history').setValue(true);
    await view.findAll('button').find(button => button.text() === 'common.cancel')!.trigger('click');
    expect(view.emitted('close')).toHaveLength(1);
    expect(view.emitted('saved')).toBeUndefined();
    expect(env.setScopes).not.toHaveBeenCalled();
  });

  it('shows an app that uses the permissions for all apps what those are, and does not let them be changed here', async () => {
    await show({ app: { shared: true, scopes: { ...FIRST, history: true } }, status: { sharedScopes: { ...FIRST, history: true } } });
    expect(view.get('[data-test="permissions-same"]').attributes('aria-checked')).toBe('true');
    // The permissions for all apps, as they are now.
    expect(ticked('history')).toBe(true);
    expect(box('history').attributes('disabled')).toBeDefined();
    expect(box('balance').attributes('disabled')).toBeDefined();
    expect(canSave()).toBe(false);
  });

  // Paired while a permission of the set could not be given, an app follows without it.
  it('shows a following app without a permission it does not hold, though the set for all apps has it', async () => {
    await show({ app: { shared: true, scopes: { ...FIRST } }, status: { sharedScopes: { ...FIRST, propose: true } } });
    expect(view.get('[data-test="permissions-same"]').attributes('aria-checked')).toBe('true');
    expect(ticked('propose')).toBe(false);
    expect(canSave()).toBe(false);
  });

  it('gives an app its own permissions: what it holds, with only what the owner changed sent', async () => {
    await show({ app: { shared: true } });
    await press('permissions-own');
    expect(box('history').attributes('disabled')).toBeUndefined();
    // Its own, even with every tick as it was.
    expect(canSave()).toBe(true);
    await box('tokens').setValue(false);
    await save();
    expect(env.setScopes.mock.calls).toEqual([['aabbccdd', { tokens: false }]]);
    expect(env.followShared).not.toHaveBeenCalled();
  });

  it('gives an app its own permissions with every tick as it was: a change that names none', async () => {
    await show({ app: { shared: true } });
    await press('permissions-own');
    await save();
    expect(env.setScopes.mock.calls).toEqual([['aabbccdd', {}]]);
  });

  // The page reads the connector's state every few seconds: what was taken away in another
  // window shows here, and a save here sends only what the owner changed in this dialog.
  it('does not give an app back a permission that was taken away elsewhere while its dialog was open', async () => {
    await show({ app: { scopes: { ...FIRST, history: true } } });
    expect(ticked('history')).toBe(true);
    await view.setProps({ app: { ...APP, scopes: { ...FIRST } } });
    expect(ticked('history')).toBe(false);
    expect(canSave()).toBe(false);
    await input('agent-settings-name').setValue('Work Claude');
    await save();
    expect(env.setName).toHaveBeenCalledTimes(1);
    expect(env.setScopes).not.toHaveBeenCalled();
  });

  it('puts an app back on the permissions for all apps', async () => {
    await show({ app: { scopes: { ...FIRST, history: true } } });
    expect(view.get('[data-test="permissions-own"]').attributes('aria-checked')).toBe('true');
    await press('permissions-same');
    expect(ticked('history')).toBe(false);
    await save();
    expect(env.followShared.mock.calls).toEqual([['aabbccdd']]);
    expect(env.setScopes).not.toHaveBeenCalled();
  });

  it('gives nothing more when nothing may be given, and lets a tick taken off here be put back', async () => {
    await show({ canGrant: false });
    expect(box('history').attributes('disabled')).toBeDefined();
    expect(box('balance').attributes('disabled')).toBeUndefined();
    await box('balance').setValue(false);
    // What it holds now can be put back before saving, though nothing new can be given.
    expect(box('balance').attributes('disabled')).toBeUndefined();
    await box('balance').setValue(true);
    expect(canSave()).toBe(false);
  });

  it('offers an app of another wallet only its name, its own permissions and Remove', async () => {
    await show({ app: { walletIds: [8] }, canGrant: false });
    expect(view.text()).toContain('settings.agentAccess.otherWalletHint');
    expect(view.find('[data-test="permissions-same"]').exists()).toBe(false);
    expect(view.find('[data-test="proposal-route"]').exists()).toBe(false);
    expect(view.find('[data-test="proposal-limits"]').exists()).toBe(false);
    // Nothing is asked of the worker for a wallet that is not open.
    expect(env.proposals).not.toHaveBeenCalled();
    await press('agent-settings-remove');
    expect(view.emitted('remove')).toEqual([['aabbccdd']]);
  });

  it('has no name field while names are not offered, and no payment settings while requests are not', async () => {
    await show({ status: { naming: false }, proposals: false });
    expect(view.find('[data-test="agent-settings-name"]').exists()).toBe(false);
    expect(view.find('[data-test="proposal-limits"]').exists()).toBe(false);
    expect(env.proposals).not.toHaveBeenCalled();
  });

  describe('where its requests ask', () => {
    it('is the same as all apps until it is given its own, and says what that does', async () => {
      await show({ pay: { route: route({ mode: 'computer', chosen: 'computer' }) } });
      expect(radios().map(option => option.text())).toEqual([
        'agentWallet.settings.same', 'agentWallet.route.auto', 'agentWallet.route.computer', 'agentWallet.route.phone', 'agentWallet.route.both',
      ]);
      expect(checked()).toEqual(['ask-on-same']);
      // The line says what the setting for all apps does: that is what this app follows.
      expect(view.get('[data-test="proposal-route-help"]').text()).toBe('agentWallet.route.help.computer');
      await press('ask-on-phone');
      expect(view.get('[data-test="proposal-route-help"]').text()).toBe('agentWallet.route.help.phone');
      expect(sent('askOn')).toEqual([]);
      await save();
      expect(sent('askOn')).toEqual([[7, 'askOn', { pairingId: 'aabbccdd', mode: 'phone' }]]);
    });

    it('goes back to the same as all apps', async () => {
      await show({ pay: { route: route(), apps: { aabbccdd: { askOn: 'both', limits: null, limitsUnreadable: false } } } });
      expect(checked()).toEqual(['ask-on-both']);
      await press('ask-on-same');
      await save();
      expect(sent('askOn')).toEqual([[7, 'askOn', { pairingId: 'aabbccdd', mode: null }]]);
    });

    it('offers no mode that cannot work, and always the way back', async () => {
      await show({ pay: { route: route({ mode: 'computer', phone: 'none' }), apps: { aabbccdd: { askOn: 'phone', limits: null, limitsUnreadable: false } } } });
      expect(unavailable()).toEqual(['ask-on-auto', 'ask-on-phone', 'ask-on-both']);
      expect(view.get('[data-test="proposal-route-reason"]').text()).toContain('agentWallet.route.noPhone');
      await press('ask-on-same');
      expect(checked()).toEqual(['ask-on-same']);
    });

    it('is not drawn while the approval route is off', async () => {
      await show();
      expect(view.find('[data-test="proposal-route"]').exists()).toBe(false);
    });
  });

  describe('its payment limits', () => {
    const shared = { perPayment: '20000000', perDay: '100000000', recipients: [ADDRESS] };

    it('are the limits for all apps until it is given its own: shown here, changed there', async () => {
      await show({ pay: { limits: shared } });
      expect(view.get('[data-test="limits-same"]').attributes('aria-checked')).toBe('true');
      expect(valueOf('limit-per-payment')).toBe('20');
      expect(valueOf('limit-per-day')).toBe('100');
      expect(valueOf('limit-recipients')).toBe(ADDRESS);
      for (const field of ['limit-per-payment', 'limit-per-day', 'limit-recipients']) expect(locked(field)).toBe(true);
      expect(view.text()).toContain('agentWallet.settings.limitsShared');
      expect(canSave()).toBe(false);
    });

    it('start from the limits for all apps when it is given its own, never from "no limit"', async () => {
      await show({ pay: { limits: shared } });
      await press('limits-own');
      expect(locked('limit-per-payment')).toBe(false);
      expect(valueOf('limit-per-payment')).toBe('20');
      expect(valueOf('limit-recipients')).toBe(ADDRESS);
      expect(view.text()).toContain('agentWallet.settings.limitsOwn');
      await input('limit-per-payment').setValue('2,5');
      await input('limit-per-day').setValue('');
      await save();
      expect(sent('limits')).toEqual([[7, 'limits', { pairingId: 'aabbccdd', limits: { perPayment: '2500000', perDay: null, recipients: [ADDRESS] } }]]);
    });

    it('shows its own and takes them away again', async () => {
      const own = { perPayment: '5000000', perDay: null, recipients: [] };
      await show({ pay: { limits: shared, apps: { aabbccdd: { askOn: null, limits: own, limitsUnreadable: false } } } });
      expect(view.get('[data-test="limits-own"]').attributes('aria-checked')).toBe('true');
      expect(valueOf('limit-per-payment')).toBe('5');
      expect(valueOf('limit-per-day')).toBe('');
      expect(canSave()).toBe(false);
      await press('limits-same');
      expect(valueOf('limit-per-payment')).toBe('20');
      await save();
      expect(sent('limits')).toEqual([[7, 'limits', { pairingId: 'aabbccdd', limits: null }]]);
    });

    it('refuse a limit that is no amount without asking the worker, and keep the dialog', async () => {
      await show({ pay: { limits: shared } });
      await press('limits-own');
      await input('limit-per-payment').setValue('lots');
      await save();
      expect(view.get('[data-test="limit-note"]').text()).toBe('agentWallet.proposals.limitsInvalid');
      expect(sent('limits')).toEqual([]);
      expect(view.emitted('close')).toBeUndefined();
      // Typing again takes the error away.
      await input('limit-per-payment').setValue('3');
      expect(view.get('[data-test="limit-note"]').text()).toBe('agentWallet.proposals.recipientsHint');
    });

    const unreadable = { limits: shared, apps: { aabbccdd: { askOn: null, limits: null, limitsUnreadable: true } } };

    it('say so when its own cannot be read, and are put right by saving them again once the owner says so', async () => {
      await show({ pay: unreadable });
      expect(view.get('[data-test="limits-own"]').attributes('aria-checked')).toBe('true');
      expect(view.text()).toContain('agentWallet.proposals.limitsUnreadable');
      // Started from the limits for all apps, and nothing to save until the owner says so.
      expect(valueOf('limit-per-payment')).toBe('20');
      expect(canSave()).toBe(false);
      await input('limits-replace').setValue(true);
      expect(canSave()).toBe(true);
      await save();
      expect(sent('limits')).toEqual([[7, 'limits', { pairingId: 'aabbccdd', limits: shared }]]);
    });

    // The note may be out of sight further down the dialog: a save made for something else must
    // not turn "every request is refused" into limits nobody chose.
    it('leave its own that cannot be read as they are when something else is saved', async () => {
      await show({ pay: unreadable });
      await input('agent-settings-name').setValue('Work Claude');
      await save();
      expect(env.setName).toHaveBeenCalledTimes(1);
      expect(sent('limits')).toEqual([]);
    });

    it('never start "Its own" from "no limit" because the limits for all apps cannot be read', async () => {
      await show({ pay: { limits: null, limitsUnreadable: true } });
      expect(view.get('[data-test="limits-same"]').attributes('aria-checked')).toBe('true');
      expect(view.find('[data-test="limits-replace"]').exists()).toBe(false);
      await press('limits-own');
      // Empty fields would be "no limit": that is saved only on the owner's word.
      expect(view.text()).toContain('agentWallet.proposals.limitsUnreadable');
      expect(canSave()).toBe(false);
      await input('limits-replace').setValue(true);
      await save();
      expect(sent('limits')).toEqual([[7, 'limits', { pairingId: 'aabbccdd', limits: NONE }]]);
    });

    it('take the order: a permission is taken away before anything else, and one is given last', async () => {
      await show();
      const order: string[] = [];
      env.proposals.mockImplementation(async (_wallet: number, action: string) => { order.push(action); return listed(); });
      env.setScopes.mockImplementation(async (_id: string, patch: unknown) => { order.push(`scopes ${JSON.stringify(patch)}`); return {}; });
      env.setName.mockImplementation(async () => { order.push('name'); return {}; });
      await input('agent-settings-name').setValue('Work Claude');
      await box('balance').setValue(false);
      await box('history').setValue(true);
      await press('limits-own');
      await input('limit-per-payment').setValue('1');
      await save();
      expect(order).toEqual(['scopes {"balance":false}', 'name', 'limits', 'scopes {"history":true}']);
    });

    it('put an app back on the permissions for all apps first when that only takes away, and last when it gives', async () => {
      const order: string[] = [];
      const record = () => {
        env.proposals.mockImplementation(async (_wallet: number, action: string) => { order.push(action); return listed(); });
        env.followShared.mockImplementation(async () => { order.push('follow'); return {}; });
      };
      await show({ app: { scopes: { ...FIRST, history: true } } });
      record();
      await press('permissions-same');
      await press('limits-own');
      await save();
      expect(order).toEqual(['follow', 'limits']);
      view.unmount();
      order.length = 0;
      await show({ status: { sharedScopes: { ...FIRST, history: true } } });
      record();
      await press('permissions-same');
      await press('limits-own');
      await save();
      expect(order).toEqual(['limits', 'follow']);
    });
  });

  it('puts what protects in place before it gives a permission', async () => {
    const order: string[] = [];
    env.proposals.mockImplementation(async (_wallet: number, action: string) => {
      if (action !== 'list') order.push(action);
      return listed({ route: route() });
    });
    env.setScopes.mockImplementation(async () => { order.push('scopes'); return {}; });
    env.setName.mockImplementation(async () => { order.push('name'); return {}; });
    view = mount(AgentSettingsDialog, {
      props: { status: status(), app: APP, canGrant: true, proposals: true, checkout: false, checkoutNetwork: true },
      global: { plugins: [createTestVuetify()] },
    });
    await flushPromises();
    await input('agent-settings-name').setValue('Work Claude');
    await box('propose').setValue(true);
    await press('limits-own');
    await input('limit-per-payment').setValue('1');
    await press('ask-on-computer');
    await save();
    expect(order).toEqual(['name', 'limits', 'askOn', 'scopes']);
  });

  it('says why a save failed, keeps what was typed, and has the page read again what did get saved', async () => {
    await show({ pay: { route: route() } });
    await input('agent-settings-name').setValue('Work Claude');
    await box('history').setValue(true);
    env.setScopes.mockRejectedValueOnce(new AgentAccessError('NOT_ENABLED'));
    await save();
    expect(view.get('[data-test="agent-settings-error"]').text()).toBe('settings.agentAccess.switchedOff');
    expect(view.emitted('close')).toBeUndefined();
    // The name was saved before the refusal.
    expect(view.emitted('saved')).toHaveLength(1);
    expect(valueOf('agent-settings-name')).toBe('Work Claude');
    expect(ticked('history')).toBe(true);
  });

  it.each([
    ['WRONG_WALLET', 'settings.agentAccess.errors.wrongWallet'],
    ['NOT_AVAILABLE', 'settings.agentAccess.unavailable'],
    ['SERVER', 'common.somethingWentWrong'],
  ])('says so when the worker answers %s', async (code, text) => {
    await show();
    await box('history').setValue(true);
    env.setScopes.mockRejectedValueOnce(new AgentAccessError(code));
    await save();
    expect(view.get('[data-test="agent-settings-error"]').text()).toBe(text);
  });
});

describe('the settings for all apps', () => {
  it('say what they are, and hold no name, no Remove and no choice between "same" and "own"', async () => {
    await show({ app: null });
    expect(view.get('h2').text()).toBe('agentWallet.settings.all');
    expect(view.get('.subtitle').text()).toBe('agentWallet.settings.allHelp');
    expect(view.find('[data-test="agent-settings-name"]').exists()).toBe(false);
    expect(view.find('[data-test="agent-settings-remove"]').exists()).toBe(false);
    expect(view.find('[data-test="permissions-same"]').exists()).toBe(false);
    expect(view.find('[data-test="limits-same"]').exists()).toBe(false);
  });

  it('set the permissions every following app holds, naming the wallet and only what the owner changed, and never the phone permission', async () => {
    await show({ app: null, status: { phoneApproval: true, naming: false, sharedScopes: { ...FIRST, propose: true } } });
    // Beside the permission to propose, with a phone to ask, and the approval route off: still not offered for all apps.
    expect(offered('propose')).toBe(true);
    expect(offered('phone')).toBe(false);
    expect(canSave()).toBe(false);
    await box('history').setValue(true);
    await save();
    expect(env.setSharedScopes.mock.calls).toEqual([[7, { history: true }]]);
    expect(view.emitted('saved')).toHaveLength(1);
  });

  it('do not give back a permission that was taken away elsewhere while the dialog was open', async () => {
    await show({ app: null, status: { sharedScopes: { ...FIRST, propose: true } } });
    expect(ticked('propose')).toBe(true);
    // Another window took it away, and the page read the connector's state again.
    await view.setProps({ status: status({ sharedScopes: { ...FIRST } }) });
    expect(ticked('propose')).toBe(false);
    expect(canSave()).toBe(false);
    await box('history').setValue(true);
    await save();
    expect(env.setSharedScopes.mock.calls).toEqual([[7, { history: true }]]);
  });

  it('take a permission from all apps before the limits change, and give one after', async () => {
    await show({ app: null });
    const order: string[] = [];
    env.proposals.mockImplementation(async (_wallet: number, action: string) => { order.push(action); return listed(); });
    env.setSharedScopes.mockImplementation(async (_wallet: number, patch: unknown) => { order.push(`scopes ${JSON.stringify(patch)}`); return {}; });
    await box('balance').setValue(false);
    await box('history').setValue(true);
    await input('limit-per-payment').setValue('1');
    await save();
    expect(order).toEqual(['scopes {"balance":false}', 'limits', 'scopes {"history":true}']);
  });

  it('give nothing more while nothing may be given', async () => {
    await show({ app: null, canGrant: false });
    expect(box('history').attributes('disabled')).toBeDefined();
    expect(box('balance').attributes('disabled')).toBeUndefined();
  });

  describe('where requests ask', () => {
    it('shows the mode in force with one line that says what it does, and saves the owner\'s choice', async () => {
      await show({ app: null, pay: { route: route() } });
      expect(radios().map(option => option.text())).toEqual([
        'agentWallet.route.auto', 'agentWallet.route.computer', 'agentWallet.route.phone', 'agentWallet.route.both',
      ]);
      expect(checked()).toEqual(['ask-on-auto']);
      expect(unavailable()).toEqual([]);
      expect(view.get('[data-test="proposal-route-help"]').text()).toBe('agentWallet.route.help.auto {"seconds":20}');
      await press('ask-on-phone');
      expect(checked()).toEqual(['ask-on-phone']);
      expect(view.get('[data-test="proposal-route-help"]').text()).toBe('agentWallet.route.help.phone');
      // Chosen, not saved.
      expect(sent('askOn')).toEqual([]);
      await save();
      expect(sent('askOn')).toEqual([[7, 'askOn', { mode: 'phone' }]]);
    });

    it('has a line for every mode', async () => {
      for (const mode of ['computer', 'phone', 'both']) {
        await show({ app: null, pay: { route: route({ mode, chosen: mode }) } });
        expect(view.get('[data-test="proposal-route-help"]').text()).toBe(`agentWallet.route.help.${mode}`);
        view.unmount();
      }
    });

    it('disables what cannot work with no phone paired, says why, and opens Remote signing', async () => {
      await show({ app: null, pay: { route: route({ mode: 'computer', phone: 'none' }), phone: { available: false, required: false, unknown: false } } });
      expect(checked()).toEqual(['ask-on-computer']);
      expect(unavailable()).toEqual(['ask-on-auto', 'ask-on-phone', 'ask-on-both']);
      expect(view.get('[data-test="proposal-route-reason"]').text()).toContain('agentWallet.route.noPhone');
      // A disabled mode is not chosen, and nothing is there to save.
      await press('ask-on-phone');
      expect(checked()).toEqual(['ask-on-computer']);
      expect(canSave()).toBe(false);
      await press('proposal-route-pair');
      expect(env.settings).toHaveBeenCalledWith({ tab: 'security' });
      // The dialog makes way for the Security settings.
      expect(view.emitted('close')).toHaveLength(1);
    });

    it('says which paired device cannot show the request, and opens Remote signing, where an old pairing is removed', async () => {
      await show({ app: null, pay: { route: route({ mode: 'computer', chosen: 'phone', phone: 'old', lacking: ['iPhone', 'Old Pixel'] }) } });
      expect(checked()).toEqual(['ask-on-computer']);
      expect(unavailable()).toEqual(['ask-on-auto', 'ask-on-phone', 'ask-on-both']);
      // The devices by name, as one phrase in the page's language.
      expect(view.get('[data-test="proposal-route-reason"]').text()).toBe('agentWallet.route.oldPhones {"devices":"iPhone and Old Pixel"}');
      await press('proposal-route-pair');
      expect(env.settings).toHaveBeenCalledWith({ tab: 'security' });
    });

    it('keeps the general text when the worker names no device', async () => {
      await show({ app: null, pay: { route: route({ mode: 'computer', chosen: 'phone', phone: 'old' }) } });
      expect(view.get('[data-test="proposal-route-reason"]').text()).toBe('agentWallet.route.oldPhone');
    });

    it('says why only the phone is asked when the owner\'s policy leaves this computer out, or cannot be read', async () => {
      await show({ app: null, pay: { route: route({ mode: 'phone', chosen: 'computer', computer: 'policy' }), phone: { available: true, required: true, unknown: false } } });
      expect(checked()).toEqual(['ask-on-phone']);
      expect(unavailable()).toEqual(['ask-on-auto', 'ask-on-computer', 'ask-on-both']);
      expect(view.get('[data-test="proposal-route-reason"]').text()).toContain('crossDevice.settings.policyRequireHint');
      view.unmount();
      await show({ app: null, pay: { route: route({ mode: 'phone', computer: 'policy_unknown' }), phone: { available: true, required: true, unknown: true } } });
      expect(view.get('[data-test="proposal-route-reason"]').text()).toContain('agentWallet.proposals.policyUnknown');
      view.unmount();
      await show({ app: null, pay: { route: route({ mode: 'phone', computer: 'wallet' }), password: false } });
      expect(view.get('[data-test="proposal-route-reason"]').text()).toContain('agentWallet.proposals.needsPhone');
    });

    it('draws no setting for a wallet that takes no requests at all, or while the approval route is off', async () => {
      await show({ app: null, pay: { supported: false, password: false, route: route({ mode: 'computer', computer: 'wallet', phone: 'none' }) } });
      expect(view.find('[data-test="proposal-route"]').exists()).toBe(false);
      view.unmount();
      await show({ app: null });
      expect(view.find('[data-test="proposal-route"]').exists()).toBe(false);
    });

    it('shows no reason while both devices can be asked', async () => {
      await show({ app: null, pay: { route: route() } });
      expect(view.get('[data-test="proposal-route-reason"]').text()).toBe('');
    });

    it('keeps the choice on screen when saving it fails, and says so', async () => {
      await show({ app: null, pay: { route: route() } });
      await press('ask-on-both');
      env.proposals.mockRejectedValueOnce(new AgentAccessError('NOT_AVAILABLE'));
      await save();
      expect(view.get('[data-test="agent-settings-error"]').text()).toBe('settings.agentAccess.unavailable');
      expect(checked()).toEqual(['ask-on-both']);
      expect(view.emitted('close')).toBeUndefined();
    });
  });

  describe('the limits', () => {
    it('are saved in the coin\'s smallest unit, and none for empty fields', async () => {
      await show({ app: null });
      expect(view.get('[data-test="proposal-limits"]').text()).toContain('tTEST');
      expect(locked('limit-per-payment')).toBe(false);
      await input('limit-per-payment').setValue('2.5');
      await input('limit-per-day').setValue('');
      await input('limit-recipients').setValue(` ${ADDRESS} \n\n`);
      await save();
      expect(sent('limits')).toEqual([[7, 'limits', { limits: { perPayment: '2500000', perDay: null, recipients: [ADDRESS] } }]]);
      expect(view.text()).toContain('agentWallet.settings.limitsShared');
    });

    it('refuse a limit that is no amount without asking the worker', async () => {
      await show({ app: null });
      await input('limit-per-payment').setValue('lots');
      await save();
      expect(view.text()).toContain('agentWallet.proposals.limitsInvalid');
      expect(sent('limits')).toEqual([]);
    });

    it('say so when the stored ones cannot be read, and are put right by saving them again once the owner says so', async () => {
      await show({ app: null, pay: { limits: null, limitsUnreadable: true } });
      expect(view.text()).toContain('agentWallet.proposals.limitsUnreadable');
      expect(canSave()).toBe(false);
      await input('limits-replace').setValue(true);
      expect(canSave()).toBe(true);
      await save();
      expect(sent('limits')).toEqual([[7, 'limits', { limits: NONE }]]);
    });

    it('are replaced by what the owner types, which says so too', async () => {
      await show({ app: null, pay: { limits: null, limitsUnreadable: true } });
      await input('limit-per-payment').setValue('5');
      expect(canSave()).toBe(true);
      await save();
      expect(sent('limits')).toEqual([[7, 'limits', { limits: { ...NONE, perPayment: '5000000' } }]]);
    });

    // Empty fields read as "no limit": a save made for something else must never store that.
    it('stay unreadable, so every request stays refused, when something else is saved', async () => {
      await show({ app: null, pay: { limits: null, limitsUnreadable: true } });
      await box('history').setValue(true);
      await save();
      expect(env.setSharedScopes).toHaveBeenCalledTimes(1);
      expect(sent('limits')).toEqual([]);
    });

    it('say which fields to check when the worker refuses them, as for an address of another network', async () => {
      await show({ app: null });
      await input('limit-recipients').setValue(ADDRESS);
      env.proposals.mockRejectedValueOnce(new AgentAccessError('BAD_REQUEST'));
      await save();
      expect(view.get('[data-test="limit-note"]').text()).toBe('agentWallet.proposals.limitsInvalid');
      expect(view.get('[data-test="agent-settings-error"]').text()).toBe('agentWallet.proposals.limitsInvalid');
      expect(view.emitted('close')).toBeUndefined();
    });

    it('are left alone by a save that changed something else', async () => {
      await show({ app: null, pay: { limits: { perPayment: '1000000', perDay: null, recipients: [] } } });
      await box('history').setValue(true);
      await save();
      expect(sent('limits')).toEqual([]);
      expect(env.setSharedScopes).toHaveBeenCalledTimes(1);
    });
  });

  describe('the purchase limit of the x402 checkout', () => {
    const field = () => view.get('[data-test="agent-limit"] input');
    const typed = () => (field().element as HTMLInputElement).value;

    it('names no built-in amount, and lets the owner set, change and remove it', async () => {
      await show({ app: null, checkout: true });
      expect(env.checkout).toHaveBeenCalledWith(7, 'checkout');
      expect(typed()).toBe('');
      expect(view.get('[data-test="agent-limit"]').text()).toContain('tTEST');
      await field().setValue('25.5');
      await save();
      expect(env.checkout).toHaveBeenLastCalledWith(7, 'limit', { limit: '25500000' });
      view.unmount();

      env.checkout.mockResolvedValue({ ...idle, limit: '25500000' });
      await show({ app: null, checkout: true });
      expect(typed()).toBe('25.5');
      // Not an amount: nothing is sent, and the field says why.
      const calls = env.checkout.mock.calls.length;
      for (const text of ['abc', '0', '-3', '1.0000001', '1e3']) {
        await field().setValue(text);
        await save();
        expect(view.get('[data-test="agent-limit-note"]').text()).toBe('agentWallet.limitInvalid');
      }
      expect(env.checkout.mock.calls.length).toBe(calls);
      // Emptied: no limit.
      await field().setValue('');
      await save();
      expect(env.checkout).toHaveBeenLastCalledWith(7, 'limit', { limit: null });
    });

    it.each([['Mainnet', 'ADA'], ['Preprod', 'tADA']])('is in the coin of a %s wallet (%s)', async (_network, ticker) => {
      env.ticker = ticker;
      await show({ app: null, checkout: true });
      // The unit beside the field is exactly the wallet's coin: no Mainnet amount reads as test ADA.
      expect(view.get('[data-test="agent-limit"] .v-text-field__suffix').text()).toBe(ticker);
    });

    it('lets the owner set it again when the stored one cannot be read', async () => {
      env.checkout.mockRejectedValueOnce(new AgentAccessError('LIMIT_UNREADABLE'));
      await show({ app: null, checkout: true });
      expect(view.get('[data-test="agent-limit-note"]').text()).toBe('agentWallet.limitUnreadable');
      expect(field().attributes('disabled')).toBeUndefined();
      // An empty field is an answer too, no limit, but only on the owner's word.
      expect(canSave()).toBe(false);
      await input('limit-replace').setValue(true);
      expect(canSave()).toBe(true);
      await save();
      expect(env.checkout).toHaveBeenLastCalledWith(7, 'limit', { limit: null });
    });

    it('leaves a stored limit that cannot be read alone when something else is saved, and takes what the owner types', async () => {
      env.checkout.mockRejectedValueOnce(new AgentAccessError('LIMIT_UNREADABLE'));
      await show({ app: null, checkout: true });
      await box('history').setValue(true);
      await save();
      expect(env.checkout.mock.calls.some(([, action]) => action === 'limit')).toBe(false);
      view.unmount();
      env.checkout.mockRejectedValueOnce(new AgentAccessError('LIMIT_UNREADABLE'));
      await show({ app: null, checkout: true });
      await field().setValue('3');
      await save();
      expect(env.checkout).toHaveBeenLastCalledWith(7, 'limit', { limit: '3000000' });
    });

    it('requires a retry after any other error before the saved limit can be changed', async () => {
      env.checkout.mockRejectedValueOnce(new AgentAccessError('UNAVAILABLE'));
      await show({ app: null, checkout: true });
      expect(field().attributes('disabled')).toBeDefined();
      expect(canSave()).toBe(false);
      env.checkout.mockResolvedValue({ ...idle, limit: '3000000' });
      await view.findAll('button').find(button => button.text().includes('common.retry'))!.trigger('click');
      await flushPromises();
      expect(field().attributes('disabled')).toBeUndefined();
      expect(typed()).toBe('3');
      expect(env.checkout.mock.calls.some(([, action]) => action === 'limit')).toBe(false);
    });

    it('is not here where the checkout is not offered, and never in one app\'s settings', async () => {
      await show({ app: null, checkout: false });
      expect(view.find('[data-test="agent-limit"]').exists()).toBe(false);
      view.unmount();
      await show({ checkout: true });
      expect(view.find('[data-test="agent-limit"]').exists()).toBe(false);
      expect(env.checkout).not.toHaveBeenCalled();
    });
  });
});

describe('the texts', () => {
  const english = us as Record<string, string>;
  const others = [['de', de], ['es', es], ['jp', jp]] as [string, Record<string, string>][];

  it('has the texts of "Ask me on" in all four languages, each in its own words', () => {
    const keys = Object.keys(english).filter(key => key.startsWith('agentWallet.route.'));
    expect(keys).toHaveLength(14);
    // "Computer" is the German word too.
    const same = new Set(['de:agentWallet.route.computer']);
    for (const [code, language] of others) {
      for (const key of keys) {
        expect(language[key], `${code} ${key}`).toBeTruthy();
        if (!same.has(`${code}:${key}`)) expect(language[key], `${code} ${key}`).not.toBe(english[key]);
      }
      expect(language['agentWallet.route.help.auto']).toContain('{seconds}');
      expect(language['agentWallet.route.oldPhones']).toContain('{devices}');
    }
  });

  it('has the texts of the settings dialogs in all four languages, each in its own words', () => {
    const keys = Object.keys(english).filter(key => key.startsWith('agentWallet.settings.'));
    expect(keys.sort()).toEqual([
      'agentWallet.settings.all', 'agentWallet.settings.allHelp', 'agentWallet.settings.limitReplace', 'agentWallet.settings.limits',
      'agentWallet.settings.limitsOwn', 'agentWallet.settings.limitsReplace', 'agentWallet.settings.limitsShared', 'agentWallet.settings.own',
      'agentWallet.settings.removeApp', 'agentWallet.settings.same',
    ]);
    for (const [code, language] of others) {
      for (const key of keys) {
        expect(language[key], `${code} ${key}`).toBeTruthy();
        expect(language[key], `${code} ${key}`).not.toBe(english[key]);
      }
    }
  });

  it('no longer says that a permission change applies at once: it applies on Save', () => {
    for (const language of [us, de, es, jp] as Record<string, string>[]) {
      expect(language['agentWallet.permissionsHelp']).toBeTruthy();
    }
    expect(english['agentWallet.permissionsHelp']).not.toMatch(/immediately/i);
  });
});
