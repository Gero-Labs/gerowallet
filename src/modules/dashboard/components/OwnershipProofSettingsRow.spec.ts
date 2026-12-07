import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestVuetify } from '@test/helpers/vuetify';
import { CHROME_WEB_STORE_EXTENSION_ID } from '@/config/storeLinks';
import { OWNERSHIP_PORT, type OwnershipReply } from '@/chains/cardano/ownership/protocol';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import OwnershipProofSettingsRow from './OwnershipProofSettingsRow.vue';

const flags = vi.hoisted(() => ({ OWNERSHIP_ENABLED: true, NATIVE_OWNERSHIP_ENABLED: true }));
vi.mock('@/chains/cardano/ownership/buildFlags', () => flags);

const env = vi.hoisted(() => ({
  load: vi.fn(async () => false),
  save: vi.fn(async (_id: number, _enabled: boolean) => undefined),
  record: vi.fn(async (_id: number, _publicKey: string) => undefined),
  unsubscribe: vi.fn(),
  getDb: vi.fn(),
  getGroup: vi.fn(),
  evaluate: vi.fn(),
  status: vi.fn(),
  permission: vi.fn(),
  pair: vi.fn(),
  forget: vi.fn(),
  platform: vi.fn(),
  inventory: vi.fn(),
  prepare: vi.fn(),
  remove: vi.fn(),
  onChange: (_enabled: boolean, _checkedAt?: number): void => {},
}));
vi.mock('@/chains/cardano/ownership/preference', () => ({
  isOwnershipEnabled: env.load,
  recordOwnershipCheck: env.record,
  setOwnershipEnabled: env.save,
  onOwnershipEnabledChange: (_id: number, notify: typeof env.onChange) => {
    env.onChange = notify;
    return env.unsubscribe;
  },
}));
vi.mock('@/db/wallet-db', () => ({ getDb: env.getDb }));
vi.mock('@/db/gero-db', () => ({ getDb: async () => ({ table: () => ({ get: env.getGroup }) }) }));
vi.mock('@/shared/utils/passkeyPrf', () => ({ evaluateWalletPrf: env.evaluate }));
vi.mock('@/chains/cardano/ownership/prepare', () => ({
  hasOwnershipAssets: env.inventory,
  prepareOwnershipAssets: env.prepare,
  clearOwnershipAssets: env.remove,
}));
vi.mock('@/chains/cardano/ownership/nativeClient', () => ({
  getNativeStatus: env.status,
  pairNative: env.pair,
  forgetNative: env.forget,
}));
vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string, params?: { domain?: string }) => params?.domain ? key + ' ' + params.domain : key,
  }),
}));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({
  default: { template: '<section><slot /></section>' },
}));

function mockPort() {
  let reply: (message: OwnershipReply) => void;
  let disconnected: () => void;
  return {
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage: { addListener: (cb: typeof reply) => { reply = cb; } },
    onDisconnect: { addListener: (cb: typeof disconnected) => { disconnected = cb; } },
    receive: (message: OwnershipReply) => reply(message),
    loseConnection: () => disconnected(),
  };
}
const connect = vi.fn(mockPort);
const officialRelease = 'https://github.com/Gero-Labs/gero-prover-releases/releases/tag/v0.1.0-beta.1';
let enabled2FA = false;
function render(prf = false) {
  return mount(OwnershipProofSettingsRow, {
    attachTo: document.body,
    props: { walletId: 9, secretsId: 3, walletName: 'Example', accountPublicKey: 'fixture-account', prf },
    global: { plugins: [createTestVuetify()] },
  });
}
type View = ReturnType<typeof render>;
let view: View;

async function intro(): Promise<void> {
  await flushPromises();
  await view.findAll('button').find(b => /settings\.ownership\.(open|again)/.test(b.text()))!.trigger('click');
  await flushPromises();
}

async function open(): Promise<void> {
  await intro();
  await view.get('.proof-explore').trigger('click');
  await flushPromises();
}

async function prepare(): Promise<void> {
  await view.get('.proof-prepare').trigger('click');
  await flushPromises();
}

async function advanced(): Promise<void> {
  await view.get('.advanced-toggle').trigger('click');
  await flushPromises();
}

async function select(method: 'browser' | 'cpu' | 'cuda') {
  if (method !== 'browser' && !view.find('#ownership-advanced').exists()) await advanced();
  await view.get('input[type=radio][value="' + method + '"]').setValue();
  await flushPromises();
}

async function consent(value = true) {
  await view.get('input[name=ownership-native-consent]').setValue(value);
  await flushPromises();
}

async function start() {
  await open();
  await prepare();
  await view.get('input[type="password"]').setValue('test-password');
  await view.get('button[type="submit"]').trigger('click');
  return connect.mock.results[0]!.value as ReturnType<typeof mockPort>;
}

beforeEach(() => {
  vi.clearAllMocks();
  flags.OWNERSHIP_ENABLED = true;
  flags.NATIVE_OWNERSHIP_ENABLED = true;
  enabled2FA = false;
  env.load.mockResolvedValue(true);
  env.getGroup.mockResolvedValue({ id: 3, encryptionMethod: 'prf', webAuthnCredentialId: 'fixture', webAuthnTransports: ['internal'] });
  env.getDb.mockResolvedValue({
    table: () => ({ where: () => ({ first: async () => ({ value: enabled2FA }) }) }),
  });
  env.status.mockResolvedValue({ paired: false, available: false, cuda: false });
  env.permission.mockResolvedValue(true);
  env.pair.mockResolvedValue({ paired: true, pairing: PAIRING, available: true, cuda: true, device: 'Synthetic GPU' });
  env.forget.mockResolvedValue(undefined);
  env.platform.mockResolvedValue({ os: 'win', arch: 'x86-64' });
  env.inventory.mockResolvedValue(false);
  env.prepare.mockResolvedValue(undefined);
  env.remove.mockResolvedValue(undefined);
  vi.stubGlobal('chrome', {
    runtime: { id: CHROME_WEB_STORE_EXTENSION_ID, connect, connectNative: vi.fn(), getPlatformInfo: env.platform },
    permissions: { request: env.permission },
  });
});

afterEach(() => {
  if (view?.exists()) view.unmount();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const PAIRING = '5a'.repeat(16);

describe('optional Cardano ownership proof', () => {
  it('renders nothing and never reads a saved opt-in when the bundle is disabled', async () => {
    flags.OWNERSHIP_ENABLED = false;
    flags.NATIVE_OWNERSHIP_ENABLED = false;
    view = render();
    await flushPromises();
    expect(view.find('.proof-setting').exists()).toBe(false);
    expect(view.find('button').exists()).toBe(false);
    expect(env.load).not.toHaveBeenCalled();
    expect(env.getDb).not.toHaveBeenCalled();
    expect(env.status).not.toHaveBeenCalled();
    expect(env.inventory).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('keeps browser checks usable without showing the native picker or its guide in a browser-only build', async () => {
    flags.NATIVE_OWNERSHIP_ENABLED = false;
    view = render();
    await intro();
    expect(view.get('.proof-explore').text()).toBe('common.continue');
    await view.get('.proof-explore').trigger('click');
    await flushPromises();
    expect(view.find('.advanced-toggle').exists()).toBe(false);
    expect(view.find('input[value=cpu], input[value=cuda], .native').exists()).toBe(false);
    await view.get('.download-guide').trigger('click');
    expect(view.get('.guide-body').text()).not.toContain('settings.ownership.guide.native');
    expect(view.get('.guide-body').text()).not.toContain('settings.ownership.guide.install');
    expect(view.get('.guide-body').text()).not.toContain('settings.ownership.guide.pairing');
    expect(view.get('.guide-body').text()).not.toContain('settings.ownership.guide.prover');
    expect(view.find('a[href*="gero-prover-releases"]').exists()).toBe(false);
    await view.get('.proof-guide-close').trigger('click');
    await prepare();
    expect(view.get('.proof-change').text()).toBe('settings.ownership.files.back');
    await view.get('#ownership-auth input').setValue('fixture');
    await view.get('#ownership-auth').trigger('submit');
    const port = connect.mock.results[0]!.value as ReturnType<typeof mockPort>;
    expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'prove', walletId: 9, password: 'fixture' });
    expect(env.platform).not.toHaveBeenCalled();
    expect(env.status).not.toHaveBeenCalled();
    expect(env.permission).not.toHaveBeenCalled();
  });

  it('keeps the guide readable with the beta off without loading the account or any proof data', async () => {
    env.load.mockResolvedValueOnce(false);
    view = render();
    await flushPromises();
    await view.get('.proof-guide-open').trigger('click');
    expect(view.get('.guide-body details[open] summary').text()).toContain('settings.ownership.guide.why');
    expect(env.save).not.toHaveBeenCalled();
    expect(env.getDb).not.toHaveBeenCalled();
    expect(env.inventory).not.toHaveBeenCalled();
    expect(env.prepare).not.toHaveBeenCalled();
    expect(env.status).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('explains the check before opening the method picker or accessing the wallet', async () => {
    view = render(true);
    await intro();
    expect(view.find('.proof-intro').exists()).toBe(true);
    expect(view.find('.methods').exists()).toBe(false);
    expect(view.find('form').exists()).toBe(false);
    const why = view.get('.proof-intro .proof-guide-open');
    expect(why.text()).toContain('settings.ownership.guide.why');
    await why.trigger('click');
    expect(view.findAll('.guide-body details[open]')).toHaveLength(1);
    const section = view.get('.guide-body details[open]');
    expect(section.get('summary').text()).toContain('settings.ownership.guide.why');
    for (const key of ['example', 'future', 'today']) {
      expect(section.text()).toContain('settings.ownership.guide.' + key);
    }
    expect(view.get('.guide-body').text()).toContain('settings.ownership.guide.authorize');
    expect(view.get('.guide-body').text()).toContain('settings.ownership.guide.scope');
    await view.get('.proof-guide-close').trigger('click');
    expect(view.find('.proof-intro').exists()).toBe(true);
    expect(view.find('.methods').exists()).toBe(false);
    expect(env.permission).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(env.inventory).not.toHaveBeenCalled();
    expect(env.getDb).not.toHaveBeenCalled();
    expect(env.status).not.toHaveBeenCalled();
    expect(env.prepare).not.toHaveBeenCalled();
    expect(env.evaluate).not.toHaveBeenCalled();
  });

  it('opens in the browser without contacting the app or requesting any permissions', async () => {
    vi.stubGlobal('crossOriginIsolated', false);
    view = render();
    await open();
    expect(view.findAll('input[type=radio]')).toHaveLength(1);
    expect(view.get('input[type=radio]:checked').attributes('value')).toBe('browser');
    expect(view.text()).toContain('settings.ownership.download');
    expect(view.text()).toContain('settings.ownership.method.fallbackTime');
    expect(view.text()).not.toContain('settings.ownership.method.disclosure');
    expect(view.get('.advanced-toggle').attributes('aria-expanded')).toBe('false');
    expect(view.find('a[href*="gero-prover-releases"]').exists()).toBe(false);
    expect(env.platform).not.toHaveBeenCalled();
    expect(view.get('.download-info').attributes('open')).toBeUndefined();
    await view.get('.download-info summary').trigger('click');
    for (const key of ['data', 'source', 'integrity', 'network']) {
      expect(view.get('.download-info').text()).toContain('settings.ownership.method.' + key);
    }
    expect(view.get('.download-info').text()).toContain('proof-assets.reclaim-proof.com');
    await view.get('.download-guide').trigger('click');
    expect(view.get('.guide-body details[open]').text()).toContain('settings.ownership.guide.data');
    expect(env.prepare).not.toHaveBeenCalled();
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect(env.status).not.toHaveBeenCalled();
    expect(env.permission).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('opening Advanced checks only the OS and hides native setup on unsupported systems', async () => {
    env.platform.mockResolvedValueOnce({ os: 'mac', arch: 'arm64' });
    view = render();
    await open();
    await advanced();
    expect(view.text()).toContain('settings.ownership.method.platform.unsupported');
    expect(view.get('input[value=cpu]').attributes('disabled')).toBeDefined();
    expect(view.get('input[value=cuda]').attributes('disabled')).toBeDefined();
    expect(view.find('.setup-release').exists()).toBe(false);
    expect(view.find('.pair').exists()).toBe(false);
    expect(env.status).not.toHaveBeenCalled();
    expect(env.permission).not.toHaveBeenCalled();
    expect(env.prepare).not.toHaveBeenCalled();
  });

  it('keeps timing and NVIDIA help separate from selecting or pairing a method', async () => {
    view = render(true);
    await open();
    await view.get('button[aria-label="settings.ownership.method.timingLabel"]').trigger('click');
    await advanced();
    const help = view.get('button[aria-label="settings.ownership.method.gpuLabel"]');
    expect(help.element.closest('label')).toBeNull();
    await help.trigger('pointerenter', { pointerType: 'touch' });
    await help.trigger('click');
    await flushPromises();
    expect(document.getElementById(help.attributes('aria-describedby')!)?.textContent).toContain('settings.ownership.method.gpu');
    expect((view.get('input[value=browser]').element as HTMLInputElement).checked).toBe(true);
    expect(view.find('.native').exists()).toBe(false);
    expect(env.status).not.toHaveBeenCalled();
    expect(env.permission).not.toHaveBeenCalled();
    expect(env.prepare).not.toHaveBeenCalled();
    expect(env.evaluate).not.toHaveBeenCalled();
  });

  it('keeps the installer link out of setup when Windows x64 cannot be confirmed', async () => {
    env.platform.mockRejectedValueOnce(new Error('platform unknown'));
    view = render();
    await open();
    await select('cpu');
    expect(view.text()).toContain('settings.ownership.method.platform.unknown');
    expect(view.find('.setup-release').exists()).toBe(false);
    expect(view.find('.proof-use-browser').exists()).toBe(true);
    expect(env.permission).not.toHaveBeenCalled();
    expect(env.prepare).not.toHaveBeenCalled();
  });

  it.each(['a'.repeat(32), undefined])('hides the public installer with a mismatched or missing extension ID (%s)', async id => {
    Object.assign(chrome.runtime, { id });
    view = render();
    await open();
    await select('cpu');
    const mismatch = 'settings.ownership.guide.idMismatch';
    expect(view.get('.desktop-availability').text()).toContain(mismatch);
    expect(view.find('.setup-release').exists()).toBe(false);
    await view.get('.setup-guide').trigger('click');
    expect(view.get('.guide-body details[open]').text()).toContain(mismatch);
    expect(view.get('.guide-body details[open]').text()).toContain('settings.ownership.guide.risk');
    expect(view.get('.guide-body').text()).not.toContain('settings.ownership.guide.install');
    expect(view.find('a[href*="gero-prover-releases"]').exists()).toBe(false);
    await view.get('.proof-guide-close').trigger('click');
    await view.get('.setup-pair').trigger('click');
    expect(view.get('#pair-help').text()).toContain(mismatch);
    env.pair.mockRejectedValueOnce(new Error('nativeUnavailable'));
    await view.get('.pair input').setValue('ad'.repeat(32));
    await view.get('.pair').trigger('submit');
    await flushPromises();
    expect(view.get('[role=alert]').text()).toBe(mismatch);
    expect((view.get('.pair input').element as HTMLInputElement).value).toBe('');
    expect(view.find('#ownership-auth').exists()).toBe(false);
    await view.get('.proof-use-browser').trigger('click');
    expect(view.find('.proof-prepare').exists()).toBe(true);
    expect(env.prepare).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('allows manual pairing with a matching developer host and still requires consent', async () => {
    Object.assign(chrome.runtime, { id: 'b'.repeat(32) });
    view = render();
    await open();
    await select('cuda');
    expect(view.find('.setup-release').exists()).toBe(false);
    await view.get('.setup-pair').trigger('click');
    await view.get('.pair input').setValue('ca'.repeat(32));
    await view.get('.pair').trigger('submit');
    await flushPromises();
    expect(env.permission).toHaveBeenCalledExactlyOnceWith({ permissions: ['nativeMessaging'] });
    expect(env.pair).toHaveBeenCalledOnce();
    expect(view.text()).toContain('settings.ownership.method.paired');
    expect(view.text()).not.toContain('settings.ownership.guide.idMismatch');
    expect(view.find('#ownership-auth').exists()).toBe(false);
    await consent();
    expect(view.find('#ownership-auth').exists()).toBe(true);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(['cpu', 'cuda'] as const)('offers Browser first when %s has no pairing and waits for a separate download click', async method => {
    view = render(true);
    await open();
    await select(method);
    expect(view.get('.desktop-availability').text()).toContain('settings.ownership.method.install');
    const release = view.get('.desktop-availability a.setup-release');
    expect(release.text()).toContain('settings.ownership.guide.prover');
    expect(release.attributes()).toMatchObject({
      href: officialRelease, target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer',
    });
    expect(release.attributes('download')).toBeUndefined();
    expect(view.get('.method-note').text()).toContain('settings.ownership.method.disclosure');
    expect(view.get('.method-note').text()).toContain('settings.ownership.method.trust');
    expect(view.get('.setup-pair').text()).toContain('settings.ownership.method.haveApp');
    expect(view.get('.setup-pair').classes()).toContain('g-btn--secondary');
    expect(view.get('.proof-use-browser').classes()).toContain('g-btn--primary');
    expect(view.find('.pair-steps, .pair, #ownership-auth').exists()).toBe(false);
    expect(view.text()).not.toContain('settings.ownership.method.findCode');
    await view.get('.proof-use-browser').trigger('click');
    expect(view.get('input[type=radio]:checked').attributes('value')).toBe('browser');
    expect(view.get('.advanced-toggle').attributes('aria-expanded')).toBe('false');
    expect(view.find('.proof-prepare').exists()).toBe(true);
    expect(view.find('.native, .pair, #ownership-auth').exists()).toBe(false);
    expect(env.prepare).not.toHaveBeenCalled();
    expect(env.permission).not.toHaveBeenCalled();
    expect(env.evaluate).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(['cpu', 'cuda'] as const)('only asks for the %s code after choosing to pair and wipes it on return', async method => {
    view = render(true);
    await open();
    await select(method);
    expect(view.find('.pair').exists()).toBe(false);
    await view.get('.setup-pair').trigger('click');
    expect(view.get('#pair-help').text()).toBe('settings.ownership.method.findCode');
    expect(view.find('.setup-release').exists()).toBe(false);
    expect(view.get('.proof-use-browser').classes()).toContain('g-btn--tertiary');
    expect(view.get('.method-note').text()).toContain('settings.ownership.method.disclosure');
    await view.get('.pair input').setValue('fa'.repeat(32));
    await view.get('.pair-back').trigger('click');
    expect(view.find('.pair-steps').exists()).toBe(false);
    expect(view.get('.proof-use-browser').classes()).toContain('g-btn--primary');
    await view.get('.setup-pair').trigger('click');
    expect((view.get('.pair input').element as HTMLInputElement).value).toBe('');
    expect(env.permission).not.toHaveBeenCalled();
    expect(env.pair).not.toHaveBeenCalled();
    expect(env.evaluate).not.toHaveBeenCalled();
  });

  it('opens the native guide without revealing a code field or requesting native permission', async () => {
    view = render();
    await open();
    await advanced();
    expect(env.status).not.toHaveBeenCalled();
    await select('cpu');
    expect(view.get('.native').text()).not.toContain('PowerShell');
    expect(view.find('.pair').exists()).toBe(false);
    await view.get('.setup-guide').trigger('click');
    expect(view.get('.guide-body details[open]').text()).toContain('settings.ownership.guide.native');
    expect(view.get('.guide-body details[open]').text()).toContain('settings.ownership.guide.availability');
    expect(view.get('.guide-body details[open]').text()).toContain('settings.ownership.guide.install');
    const release = view.get(`.guide-body .resources a[href="${officialRelease}"]`);
    expect(release.text()).toContain('settings.ownership.guide.prover');
    expect(release.attributes()).toMatchObject({
      target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer',
    });
    expect(release.attributes('download')).toBeUndefined();
    expect(env.permission).not.toHaveBeenCalled();
    expect(env.pair).not.toHaveBeenCalled();
    expect(env.prepare).not.toHaveBeenCalled();
  });

  it.each([true, false])('requires complete public data verification before any wallet authorization, PRF=%s', async prf => {
    const pending = Promise.withResolvers<void>();
    env.prepare.mockReturnValueOnce(pending.promise);
    view = render(prf);
    await open();
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect(env.prepare).not.toHaveBeenCalled();
    await prepare();
    const { onProgress } = env.prepare.mock.calls[0][0];
    onProgress({ phase: 'downloading', completed: 250000, total: 1000000 });
    await flushPromises();
    expect(view.find('.proof-preparing').exists()).toBe(true);
    expect(view.find('input[type=password]').exists()).toBe(false);
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect(env.evaluate).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    pending.resolve();
    await flushPromises();
    expect(view.find('.proof-prepared').exists()).toBe(true);
    expect(view.find('#ownership-auth').exists()).toBe(true);
    expect(env.evaluate).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(['cancel', 'disable', 'unmount'])('aborts public data preparation on %s and discards a late completion', async reason => {
    const pending = Promise.withResolvers<void>();
    env.prepare.mockReturnValueOnce(pending.promise);
    view = render(true);
    await open();
    await prepare();
    const { signal, onProgress } = env.prepare.mock.calls[0][0];
    if (reason === 'disable') env.onChange(false);
    else if (reason === 'unmount') view.unmount();
    else await view.get('.proof-cancel-download').trigger('click');
    await flushPromises();
    expect(signal.aborted).toBe(true);
    onProgress({ phase: 'checking', completed: 1, total: 1 });
    pending.resolve();
    await flushPromises();
    expect(document.querySelector('#ownership-auth')).toBeNull();
    expect(document.querySelector('.proof-prepared')).toBeNull();
    expect(env.evaluate).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it.each([
    ['NotSupportedError', 'browserSupport'], ['QuotaExceededError', 'space'], ['BusyError', 'downloadBusy'],
    ['DataError', 'missingData'], ['Error', 'download'],
  ])('fails closed on %s while preparing public data and permits an explicit retry', async (name, key) => {
    env.prepare.mockRejectedValueOnce(new DOMException('private diagnostic', name));
    view = render();
    await open();
    await prepare();
    expect(view.get('.proof-error').text()).toBe('settings.ownership.error.' + key);
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect(env.evaluate).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    await prepare();
    expect(view.find('#ownership-auth').exists()).toBe(true);
    expect(env.prepare).toHaveBeenCalledTimes(2);
  });

  it('offers to verify or clear saved files without treating the inventory as verification', async () => {
    env.inventory.mockResolvedValue(true);
    view = render();
    await open();
    expect(view.get('.proof-prepare').text()).toContain('settings.ownership.files.verify');
    expect(view.find('#ownership-auth').exists()).toBe(false);
    await view.get('.proof-clear').trigger('click');
    await flushPromises();
    expect(env.remove).toHaveBeenCalledOnce();
    expect(view.text()).toContain('settings.ownership.files.removed');
    expect(view.get('.proof-prepare').text()).toContain('settings.ownership.files.download');
    expect(env.prepare).not.toHaveBeenCalled();
  });

  it('shows the parallel estimate only when the browser supports isolation', async () => {
    vi.stubGlobal('crossOriginIsolated', true);
    view = render();
    await open();
    expect(view.text()).toContain('settings.ownership.method.browserTime');
    expect(view.text()).not.toContain('settings.ownership.method.fallbackTime');
  });

  it('keeps the measured elapsed time on the verified result and stops updating it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    try {
      view = render();
      const port = await start();
      await vi.advanceTimersByTimeAsync(2500);
      expect(view.get('time').attributes('datetime')).toBe('PT2S');
      port.receive({ type: 'result', ok: true, credential: 'a5'.repeat(28) });
      await vi.advanceTimersByTimeAsync(3000);
      expect(view.get('time').attributes('datetime')).toBe('PT2S');
    } finally {
      vi.useRealTimers();
    }
  });

  it('pairs only on request, clears both copies of the code and requires a separate password submission', async () => {
    view = render();
    await open();
    await prepare();
    await view.get('#ownership-auth input').setValue('old-password');
    await view.get('.proof-change').trigger('click');
    await flushPromises();
    await select('cuda');
    expect(view.find('button[aria-label="settings.ownership.method.gpuLabel"]').exists()).toBe(true);
    expect(view.find('.pair').exists()).toBe(false);
    await view.get('.setup-pair').trigger('click');
    expect(view.text()).toContain('settings.ownership.method.disclosure');
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect(env.permission).not.toHaveBeenCalled();
    const input = view.get('.pair input[type=password]');
    await input.setValue('z'.repeat(64));
    await view.get('.pair').trigger('submit');
    expect(env.permission).not.toHaveBeenCalled();
    const pending = Promise.withResolvers<boolean>();
    env.permission.mockReturnValueOnce(pending.promise);
    await input.setValue('b3'.repeat(32));
    await view.get('.pair').trigger('submit');
    expect(env.permission).toHaveBeenCalledExactlyOnceWith({ permissions: ['nativeMessaging'] });
    expect((input.element as HTMLInputElement).value).toBe('');
    expect(env.pair).not.toHaveBeenCalled();
    let bytes: number[] = [];
    env.pair.mockImplementationOnce(async (code: Uint8Array) => {
      bytes = Array.from(code);
      return { paired: true, pairing: PAIRING, available: true, cuda: true, device: 'Synthetic GPU' };
    });
    pending.resolve(true);
    await flushPromises();
    expect(bytes).toEqual(new Array(32).fill(0xb3));
    expect([...env.pair.mock.calls[0][0]]).toEqual(new Array(32).fill(0));
    expect(view.text()).toContain('Synthetic GPU');
    expect(view.get('.consent').text()).toContain('settings.ownership.method.consent');
    expect(view.find('.pair-steps').exists()).toBe(false);
    expect(view.text()).toContain('settings.ownership.method.faster');
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect(env.evaluate).not.toHaveBeenCalled();
    await consent();
    expect((view.get('#ownership-auth input').element as HTMLInputElement).value).toBe('');
    expect(connect).not.toHaveBeenCalled();
    await view.get('#ownership-auth input').setValue('fixture');
    await view.get('#ownership-auth').trigger('submit');
    const port = connect.mock.results[0]!.value as ReturnType<typeof mockPort>;
    expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'prove', method: 'cuda', pairing: PAIRING, walletId: 9, password: 'fixture' });
    port.receive({ type: 'progress', stage: 'native', fraction: 0 });
    await flushPromises();
    expect(view.text()).toContain('settings.ownership.stage.native');
    port.receive({ type: 'progress', stage: 'verify', fraction: 0 });
    await flushPromises();
    expect(view.text()).toContain('settings.ownership.stage.verify');
    port.receive({ type: 'result', ok: true, credential: 'ae'.repeat(28) });
    await flushPromises();
    expect(view.text()).toContain('settings.ownership.method.cuda');
    expect(view.text()).toContain('settings.ownership.success');
    expect(view.text()).toContain('settings.ownership.afterCheck');
    expect(env.record).toHaveBeenCalledExactlyOnceWith(9, 'fixture-account');
  });

  it('cannot consent to a paired status that names no pairing', async () => {
    env.status.mockResolvedValue({ paired: true, available: true, cuda: false });
    view = render(true);
    await open();
    await select('cpu');
    await consent();
    expect((view.get('input[name=ownership-native-consent]').element as HTMLInputElement).checked).toBe(false);
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(['nativeChanged', 'nativeUncertain'] as const)('shows %s for a pairing changed after consent and asks to confirm again', async code => {
    env.status.mockResolvedValue({ paired: true, pairing: PAIRING, available: true, cuda: false });
    env.evaluate.mockResolvedValueOnce(new Uint8Array(32).fill(11).buffer);
    view = render(true);
    await open();
    await select('cpu');
    await consent();
    await view.get('#ownership-auth').trigger('submit');
    await flushPromises();
    const port = connect.mock.results[0]!.value as ReturnType<typeof mockPort>;
    port.receive({ type: 'result', ok: false, error: code });
    await flushPromises();
    expect(view.text()).toContain(`settings.ownership.error.${code}`);
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect((view.get('input[name=ownership-native-consent]').element as HTMLInputElement).checked).toBe(false);
  });

  it('requires a new submission to use the browser after the paired CPU check fails', async () => {
    env.status.mockResolvedValue({ paired: true, pairing: PAIRING, available: true, cuda: false });
    env.evaluate.mockResolvedValueOnce(new Uint8Array(32).fill(11).buffer);
    view = render(true);
    await open();
    await select('cpu');
    expect(view.text()).toContain('settings.ownership.method.disclosure');
    expect(env.evaluate).not.toHaveBeenCalled();
    expect(view.find('#ownership-auth').exists()).toBe(false);
    await consent();
    await view.get('#ownership-auth').trigger('submit');
    await flushPromises();
    const port = connect.mock.results[0]!.value as ReturnType<typeof mockPort>;
    expect(port.postMessage.mock.calls[0][0]).toMatchObject({ type: 'prove', method: 'cpu', pairing: PAIRING, walletId: 9 });
    port.receive({ type: 'result', ok: false, error: 'nativeFailed' });
    await flushPromises();
    expect(view.text()).toContain('settings.ownership.error.nativeFailed');
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect((view.get('input[name=ownership-native-consent]').element as HTMLInputElement).checked).toBe(false);
    await view.findAll('button').find(b => b.text() === 'settings.ownership.method.useBrowser')!.trigger('click');
    expect(view.get('input[type=radio]:checked').attributes('value')).toBe('browser');
    expect(env.evaluate).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledOnce();
    expect(env.prepare).not.toHaveBeenCalled();
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect(view.find('[role=alert]').exists()).toBe(false);
  });

  it('requires fresh trust after revocation, a different native method or closing Advanced', async () => {
    env.status.mockResolvedValue({ paired: true, pairing: PAIRING, available: true, cuda: true });
    view = render();
    await open();
    await select('cpu');
    await consent();
    await view.get('#ownership-auth input').setValue('discard-this');
    await consent(false);
    expect(view.find('#ownership-auth').exists()).toBe(false);
    await consent();
    expect((view.get('#ownership-auth input').element as HTMLInputElement).value).toBe('');
    await select('cuda');
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect((view.get('input[name=ownership-native-consent]').element as HTMLInputElement).checked).toBe(false);
    await consent();
    await advanced();
    expect(view.get('input[type=radio]:checked').attributes('value')).toBe('browser');
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect(env.prepare).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('blocks an unavailable GPU and forgets the app without running a proof', async () => {
    env.status.mockResolvedValue({ paired: true, pairing: PAIRING, available: true, cuda: false });
    view = render();
    await open();
    await select('cuda');
    expect(view.text()).toContain('settings.ownership.method.noGpu');
    expect(view.find('#ownership-auth').exists()).toBe(false);
    await view.findAll('button').find(b => b.text() === 'settings.ownership.method.forget')!.trigger('click');
    await flushPromises();
    expect(env.forget).toHaveBeenCalledOnce();
    expect(view.find('.setup-pair').exists()).toBe(true);
    expect(view.find('.pair').exists()).toBe(false);
    expect(connect).not.toHaveBeenCalled();
  });

  it('continues pairing with a stale runtime after a first grant and clears the private code', async () => {
    vi.stubGlobal('chrome', { ...chrome, runtime: { ...chrome.runtime, connectNative: undefined } });
    env.permission.mockResolvedValueOnce(true);
    view = render();
    await open();
    await select('cpu');
    await view.get('.setup-pair').trigger('click');
    await view.get('.pair input').setValue('cd'.repeat(32));
    await view.get('.pair').trigger('submit');
    await flushPromises();
    expect(view.find('[role=alert]').exists()).toBe(false);
    expect(view.find('.ready').exists()).toBe(true);
    expect(env.pair).toHaveBeenCalledOnce();
    expect(env.pair.mock.calls[0]![0]).toEqual(new Uint8Array(32));
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(['denied', 'blocked'])('clears the masked setup code when permission is %s and never pairs', async reason => {
    if (reason === 'denied') env.permission.mockResolvedValueOnce(false);
    else env.permission.mockRejectedValueOnce(new Error('private browser diagnostic'));
    view = render();
    await open();
    await select('cpu');
    await view.get('.setup-pair').trigger('click');
    await view.get('.pair input').setValue('cd'.repeat(32));
    await view.get('.pair').trigger('submit');
    await flushPromises();
    expect(view.get('[role=alert]').text()).toBe('settings.ownership.error.nativeUnavailable');
    expect((view.get('.pair input').element as HTMLInputElement).value).toBe('');
    expect(env.pair).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it.each([
    ['nativeUnavailable', 'error.nativeUnavailable'],
    ['timeout', 'error.timeout'],
    ['private application diagnostic', 'method.pairError'],
  ])('clears the pairing code and reports only a known error for %s', async (message, key) => {
    env.pair.mockRejectedValueOnce(new Error(message));
    view = render();
    await open();
    await select('cpu');
    await view.get('.setup-pair').trigger('click');
    await view.get('.pair input').setValue('cd'.repeat(32));
    await view.get('.pair').trigger('submit');
    await flushPromises();
    expect(view.get('[role=alert]').text()).toBe('settings.ownership.' + key);
    expect((view.get('.pair input').element as HTMLInputElement).value).toBe('');
    expect(env.pair.mock.calls[0]![0]).toEqual(new Uint8Array(32));
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(['busy', 'timeout'] as const)('reports %s distinctly without keeping the old authentication', async error => {
    view = render();
    const port = await start();
    port.receive({ type: 'result', ok: false, error });
    await flushPromises();
    expect(view.get('.proof-error').text()).toBe('settings.ownership.error.' + error);
    expect((view.get('#ownership-auth input').element as HTMLInputElement).value).toBe('');
    expect(port.disconnect).toHaveBeenCalledOnce();
  });

  it.each(['switch', 'disable', 'close'])('cancels pairing, wipes the secret and ignores a late result on %s', async reason => {
    const pending = Promise.withResolvers<{ paired: boolean; available: boolean; cuda: boolean; pairing?: string }>();
    env.pair.mockReturnValueOnce(pending.promise);
    view = render();
    await open();
    await select('cpu');
    await view.get('.setup-pair').trigger('click');
    await view.get('.pair input').setValue('de'.repeat(32));
    await view.get('.pair').trigger('submit');
    await flushPromises();
    const [secret, signal] = env.pair.mock.calls[0] as [Uint8Array, AbortSignal];
    expect(secret[0]).toBe(0xde);
    if (reason === 'switch') await select('browser');
    else if (reason === 'disable') env.onChange(false);
    else await view.findAll('button').find(b => b.text() === 'common.cancel')!.trigger('click');
    await flushPromises();
    expect(signal.aborted).toBe(true);
    expect([...secret]).toEqual(new Array(32).fill(0));
    pending.resolve({ paired: true, pairing: PAIRING, available: true, cuda: true });
    await flushPromises();
    expect(view.text()).not.toContain('settings.ownership.method.paired');
    expect(connect).not.toHaveBeenCalled();
  });

  it('prompts once on submit using the parent PassKey and wipes both local copies after posting', async () => {
    const output = new Uint8Array(32).fill(27);
    env.evaluate.mockResolvedValueOnce(output.buffer);
    const port = mockPort();
    let sent: unknown;
    port.postMessage.mockImplementation(message => { sent = structuredClone(message); });
    connect.mockReturnValueOnce(port);
    view = render(true);
    await open();
    await prepare();
    expect(env.getGroup).toHaveBeenCalledWith(3);
    expect(view.text()).toContain('settings.ownership.passKey');
    expect(view.find('input[type=password]').exists()).toBe(false);
    expect(env.evaluate).not.toHaveBeenCalled();
    await view.get('form').trigger('submit');
    await flushPromises();
    expect(env.evaluate).toHaveBeenCalledExactlyOnceWith({
      id: 3, webAuthnCredentialId: 'fixture', webAuthnTransports: ['internal'],
    }, expect.any(AbortSignal));
    expect(sent).toEqual({ type: 'prove', walletId: 9, passKeyPrf: new Array(32).fill(27) });
    expect(output.every(b => b === 0)).toBe(true);
    expect(port.postMessage.mock.calls[0][0].passKeyPrf).toEqual(new Array(32).fill(0));
  });

  it.each(['cancel', 'disable', 'unmount'])('aborts a pending PassKey prompt on %s and discards any late result', async reason => {
    const deferred = Promise.withResolvers<ArrayBuffer>();
    env.evaluate.mockReturnValueOnce(deferred.promise);
    view = render(true);
    await open();
    await prepare();
    await view.get('form').trigger('submit');
    expect(view.text()).toContain('settings.ownership.stage.passKey');
    const signal: AbortSignal = env.evaluate.mock.calls[0][1];
    if (reason === 'disable') env.onChange(false);
    else if (reason === 'unmount') view.unmount();
    else await view.findAll('button').find(b => b.text() === 'common.cancel')!.trigger('click');
    await flushPromises();
    expect(signal.aborted).toBe(true);
    const late = new Uint8Array(32).fill(53);
    deferred.resolve(late.buffer);
    await flushPromises();
    expect(late.every(b => b === 0)).toBe(true);
    expect(connect).not.toHaveBeenCalled();
  });

  it('never falls back to password when the PassKey is missing', async () => {
    env.getGroup.mockResolvedValueOnce({ id: 3, encryptionMethod: 'prf' });
    view = render(true);
    await open();
    expect(view.get('[role=alert]').text()).toBe('settings.ownership.error.unavailable');
    expect(view.find('form').exists()).toBe(false);
    expect(env.evaluate).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('keeps the optional group password and TOTP checks and clears them on PassKey rejection', async () => {
    enabled2FA = true;
    env.getGroup.mockResolvedValueOnce({ id: 3, encryptionMethod: 'prf', webAuthnCredentialId: 'fixture', prfSpendingPassword: 'sealed' });
    env.evaluate.mockRejectedValueOnce(new Error('private WebAuthn details'));
    view = render(true);
    await open();
    await prepare();
    await view.get('input[type=password]').setValue('test-password');
    await view.get('form').trigger('submit');
    expect(env.evaluate).not.toHaveBeenCalled();
    await view.get('input[inputmode=numeric]').setValue('024680');
    await view.get('form').trigger('submit');
    await flushPromises();
    expect(view.get('[role=alert]').text()).toBe('settings.ownership.error.passKey');
    expect(view.findAll('form input').map(el => (el.element as HTMLInputElement).value)).toEqual(['', '']);
    expect(connect).not.toHaveBeenCalled();
  });

  it('only saves the account setting on opt-in and does not prompt or connect automatically', async () => {
    env.load.mockResolvedValue(false);
    view = render();
    await flushPromises();
    expect(env.load).toHaveBeenCalledWith(9);
    expect(view.text()).not.toContain('settings.ownership.open');
    expect(view.find('.proof-guide-open').exists()).toBe(true);
    view.getComponent(ToggleSwitch).vm.$emit('update:modelValue', true);
    await flushPromises();
    expect(env.save).toHaveBeenCalledExactlyOnceWith(9, true);
    expect(view.text()).toContain('settings.ownership.open');
    expect(env.getDb).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    view.getComponent(ToggleSwitch).vm.$emit('update:modelValue', false);
    await flushPromises();
    expect(env.save).toHaveBeenLastCalledWith(9, false);
    expect(view.text()).not.toContain('settings.ownership.open');
  });

  it('refuses to start when opt-in cannot be saved', async () => {
    env.load.mockResolvedValue(false);
    env.save.mockRejectedValueOnce(new Error('private diagnostic'));
    view = render();
    await flushPromises();
    view.getComponent(ToggleSwitch).vm.$emit('update:modelValue', true);
    await flushPromises();
    expect(view.get('[role=alert]').text()).toBe('settings.ownership.preference');
    expect(view.text()).not.toContain('settings.ownership.open');
    expect(connect).not.toHaveBeenCalled();
  });

  it('uses the group’s 2FA, sends only the selected account and credentials, and clears inputs on rejection', async () => {
    enabled2FA = true;
    view = render();
    await open();
    expect(env.getDb).toHaveBeenCalledWith(3);
    expect(view.text()).toContain('settings.ownership.download');
    await prepare();
    await view.get('input[type="password"]').setValue('test-password');
    await view.get('form').trigger('submit');
    expect(connect).not.toHaveBeenCalled();
    await view.get('input[inputmode="numeric"]').setValue('024680');
    await view.get('form').trigger('submit');
    expect(connect).toHaveBeenCalledExactlyOnceWith({ name: OWNERSHIP_PORT });
    const port = connect.mock.results[0]!.value as ReturnType<typeof mockPort>;
    expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: 'prove', walletId: 9, password: 'test-password', code: '024680',
    });
    expect(view.find('form').exists()).toBe(false);
    port.receive({ type: 'result', ok: false, error: 'unauthorized' });
    await flushPromises();
    expect(view.get('[role=alert]').text()).toBe('settings.ownership.error.unauthorized');
    expect(view.findAll('form input').map((el) => (el.element as HTMLInputElement).value)).toEqual(['', '']);
    expect(port.disconnect).toHaveBeenCalledOnce();
  });

  it('keeps the result local and reports success only after a completed proof', async () => {
    view = render();
    const port = await start();
    port.receive({ type: 'progress', stage: 'prove', fraction: 0.45 });
    await flushPromises();
    expect(view.text()).toContain('settings.ownership.stage.prove');
    expect(view.text()).not.toContain('settings.ownership.success');
    port.receive({ type: 'result', ok: true, credential: 'fe'.repeat(28) });
    await flushPromises();
    expect(view.text()).toContain('settings.ownership.success');
    expect(view.get('[role=status]').text()).toContain('settings.ownership.match');
    expect(view.get('[role=status]').text()).toContain('settings.ownership.afterCheck');
    expect(view.get('.proof-result').attributes('open')).toBeUndefined();
    expect(view.get('code').text()).toBe('fe'.repeat(28));
    expect(view.get('.proof-result').text()).toContain('settings.ownership.hashHelp');
    expect(env.record).toHaveBeenCalledExactlyOnceWith(9, 'fixture-account');
    const checkedAt = Date.now();
    env.onChange(true, checkedAt);
    expect(port.disconnect).toHaveBeenCalledOnce();
    const done = view.get('.proof-actions button');
    expect(done.text()).toContain('common.done');
    await done.trigger('click');
    await flushPromises();
    expect(view.find('.proof-success').exists()).toBe(false);
    expect(view.text()).not.toContain('fe'.repeat(28));
    expect(view.get('.proof-last-check').text()).toContain('settings.ownership.lastCheck');
    expect(view.get('time').attributes('datetime')).toBe(new Date(checkedAt).toISOString());
    expect(view.text()).toContain('settings.ownership.again');
    await intro();
    expect(view.find('.proof-intro').exists()).toBe(true);
    expect(view.find('.proof-result').exists()).toBe(false);
    expect(env.save).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledOnce();
  });

  it('keeps the previous date after failure and clears it on opt-out', async () => {
    view = render();
    const previous = Date.now() - 60000;
    env.onChange(true, previous);
    const port = await start();
    port.receive({ type: 'result', ok: false, error: 'failed' });
    await flushPromises();
    expect(view.get('.proof-last-check time').attributes('datetime')).toBe(new Date(previous).toISOString());
    expect(env.record).not.toHaveBeenCalled();
    env.onChange(false);
    await flushPromises();
    expect(view.find('.proof-last-check').exists()).toBe(false);
  });

  it('still shows success if the device cannot save the date', async () => {
    env.record.mockRejectedValueOnce(new Error('private storage error'));
    view = render();
    const port = await start();
    port.receive({ type: 'result', ok: true, credential: 'fe'.repeat(28) });
    await flushPromises();
    expect(view.find('.proof-success').exists()).toBe(true);
    expect(view.text()).toContain('settings.ownership.historyError');
    expect(view.text()).not.toContain('private storage error');
    expect(view.find('.proof-last-check').exists()).toBe(false);
  });

  it.each(['cancel', 'disable', 'unmount'])('stops on %s and ignores late completion', async (reason) => {
    view = render();
    const port = await start();
    if (reason === 'disable') env.onChange(false);
    else if (reason === 'unmount') view.unmount();
    else await view.findAll('button').find((b) => b.text() === 'common.cancel')!.trigger('click');
    await flushPromises();
    expect(port.disconnect).toHaveBeenCalledOnce();
    port.receive({ type: 'result', ok: true, credential: 'fe'.repeat(28) });
    await flushPromises();
    expect(document.body.textContent).not.toContain('settings.ownership.success');
    expect(env.record).not.toHaveBeenCalled();
    if (reason === 'unmount') expect(env.unsubscribe).toHaveBeenCalledOnce();
  });

  it('does not leave a disconnected proof running or retain the password', async () => {
    view = render();
    const port = await start();
    port.loseConnection();
    await flushPromises();
    expect(view.get('[role=alert]').text()).toBe('settings.ownership.error.failed');
    expect((view.get('input[type="password"]').element as HTMLInputElement).value).toBe('');
  });

  it('rejects a malformed success without rendering the payload', async () => {
    view = render();
    const port = await start();
    port.receive({ type: 'result', ok: true, credential: 'untrusted diagnostic' });
    await flushPromises();
    expect(view.get('[role=alert]').text()).toBe('settings.ownership.error.failed');
    expect(view.text()).not.toContain('untrusted diagnostic');
    expect(env.record).not.toHaveBeenCalled();
  });
});
