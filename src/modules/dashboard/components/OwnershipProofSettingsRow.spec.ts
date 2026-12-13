import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestVuetify } from '@test/helpers/vuetify';
import { OWNERSHIP_PORT, type OwnershipReply } from '@/chains/cardano/ownership/protocol';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import OwnershipProofSettingsRow from './OwnershipProofSettingsRow.vue';

const flags = vi.hoisted(() => ({ OWNERSHIP_ENABLED: true }));
vi.mock('@/chains/cardano/ownership/buildFlags', () => flags);

const env = vi.hoisted(() => ({
  load: vi.fn(async () => false),
  save: vi.fn(async (_id: number, _enabled: boolean) => undefined),
  record: vi.fn(async (_id: number, _publicKey: string) => undefined),
  unsubscribe: vi.fn(),
  getDb: vi.fn(),
  getGroup: vi.fn(),
  evaluate: vi.fn(),
  permission: vi.fn(),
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
  enabled2FA = false;
  env.load.mockResolvedValue(true);
  env.getGroup.mockResolvedValue({ id: 3, encryptionMethod: 'prf', webAuthnCredentialId: 'fixture', webAuthnTransports: ['internal'] });
  env.getDb.mockResolvedValue({
    table: () => ({ where: () => ({ first: async () => ({ value: enabled2FA }) }) }),
  });
  env.inventory.mockResolvedValue(false);
  env.prepare.mockResolvedValue(undefined);
  env.remove.mockResolvedValue(undefined);
  vi.stubGlobal('chrome', {
    runtime: { connect, connectNative: vi.fn() },
    permissions: { request: env.permission },
  });
});

afterEach(() => {
  if (view?.exists()) view.unmount();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('optional Cardano ownership proof', () => {
  it('renders nothing and never reads a saved opt-in when the bundle is disabled', async () => {
    flags.OWNERSHIP_ENABLED = false;
    view = render();
    await flushPromises();
    expect(view.find('.proof-setting').exists()).toBe(false);
    expect(view.find('button').exists()).toBe(false);
    expect(env.load).not.toHaveBeenCalled();
    expect(env.getDb).not.toHaveBeenCalled();
    expect(env.inventory).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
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
    expect(connect).not.toHaveBeenCalled();
  });

  it('explains the check before showing setup or accessing the wallet', async () => {
    view = render(true);
    await intro();
    expect(view.find('.proof-intro').exists()).toBe(true);
    expect(view.find('.proof-setup').exists()).toBe(false);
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
    expect(view.find('.proof-setup').exists()).toBe(false);
    expect(env.permission).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(env.inventory).not.toHaveBeenCalled();
    expect(env.getDb).not.toHaveBeenCalled();
    expect(env.prepare).not.toHaveBeenCalled();
    expect(env.evaluate).not.toHaveBeenCalled();
  });

  it('offers the simple explanation on the introduction, steps only when asked and never touches the wallet', async () => {
    view = render(true);
    await intro();
    const button = view.get('.proof-intro .proof-eli5-open');
    expect(button.text()).toContain('settings.ownership.eli5.open');
    expect(button.attributes('aria-expanded')).toBe('false');
    expect(view.find('.eli5').exists()).toBe(false);
    await button.trigger('click');
    expect(button.attributes('aria-expanded')).toBe('true');
    expect(view.get('.dialog-drawer').attributes('aria-label')).toBe('settings.ownership.eli5.title');
    expect(view.findAll('.eli5__frame')).toHaveLength(8);
    await view.get('.eli5__next').trigger('click');
    expect(view.get('.eli5__current .eli5__title').text()).toBe('settings.ownership.eli5.s2.title');
    // The introduction stays as it was beside it, and closing puts everything back.
    expect(view.find('.proof-intro').exists()).toBe(true);
    await view.get('.eli5__close').trigger('click');
    expect(view.find('.eli5').exists()).toBe(false);
    expect(button.attributes('aria-expanded')).toBe('false');
    // It belongs to the introduction: continuing with the check closes it.
    await button.trigger('click');
    expect(view.find('.eli5').exists()).toBe(true);
    await view.get('.proof-explore').trigger('click');
    await flushPromises();
    expect(view.find('.eli5').exists()).toBe(false);
    expect(view.find('.proof-eli5-open').exists()).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    expect(env.prepare).not.toHaveBeenCalled();
    expect(env.evaluate).not.toHaveBeenCalled();
  });

  it('takes the simple explanation down with the dialog, however the dialog closes', async () => {
    view = render(true);
    await intro();
    await view.get('.proof-eli5-open').trigger('click');
    expect(view.find('.dialog-drawer .eli5').exists()).toBe(true);
    // Maybe later closes the dialog the same way its close button, Escape and the scrim do.
    await view.findAll('.proof-intro .proof-actions button')[0]!.trigger('click');
    await flushPromises();
    expect(view.find('.proof-body').exists()).toBe(false);
    expect(document.body.querySelector('.dialog-drawer')).toBeNull();
    expect(document.body.querySelector('.eli5')).toBeNull();
    // Opened again, the dialog starts without it.
    await intro();
    expect(view.find('.eli5').exists()).toBe(false);
    expect(view.get('.proof-eli5-open').attributes('aria-expanded')).toBe('false');
    // Turning the beta off unmounts the dialog, and the drawer with it.
    await view.get('.proof-eli5-open').trigger('click');
    expect(view.find('.eli5').exists()).toBe(true);
    env.onChange(false);
    await flushPromises();
    expect(view.find('.proof-body').exists()).toBe(false);
    expect(document.body.querySelector('.eli5')).toBeNull();
  });

  it('explains CPU-only proving without a processor picker, sample times or permission prompts', async () => {
    view = render();
    await open();
    expect(view.get('.proof-setup h3').text()).toContain('settings.ownership.cpu');
    expect(view.get('.proof-setup p').text()).toContain('settings.ownership.guide.cpu');
    expect(view.find('input[type=radio], .benchmark-info, .proof-body time').exists()).toBe(false);
    expect(view.text()).toContain('settings.ownership.download');
    expect(view.find('.advanced-toggle, .native').exists()).toBe(false);
    expect(view.find('a[href*="gero-prover-releases"]').exists()).toBe(false);
    expect(view.get('.download-info').attributes('open')).toBeUndefined();
    await view.get('.download-info summary').trigger('click');
    for (const key of ['data', 'source', 'integrity', 'network']) {
      expect(view.get('.download-info').text()).toContain('settings.ownership.files.' + key);
    }
    expect(view.get('.download-info').text()).toContain('proof-assets.reclaim-proof.com');
    await view.get('.download-guide').trigger('click');
    expect(view.get('.guide-body details[open]').text()).toContain('settings.ownership.guide.data');
    expect(view.get('.guide-body').text()).toContain('settings.ownership.guide.cpu');
    expect(view.get('.guide-body').text()).toContain('settings.ownership.guide.device');
    expect(view.get('.guide-body').text()).toContain('settings.ownership.guide.requirements');
    expect(view.find('a[href*="gero-prover-releases"]').exists()).toBe(false);
    expect(env.prepare).not.toHaveBeenCalled();
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect(env.permission).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('clears credentials when managing data and requires fresh verification before authorization', async () => {
    view = render();
    await open();
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect(env.prepare).not.toHaveBeenCalled();
    await prepare();
    await view.get('#ownership-auth input').setValue('discarded');
    env.inventory.mockResolvedValue(true);
    await view.get('.proof-manage-data').trigger('click');
    await flushPromises();
    expect(view.find('#ownership-auth').exists()).toBe(false);
    expect(view.get('.proof-prepare').text()).toContain('settings.ownership.files.verify');
    expect(connect).not.toHaveBeenCalled();
    await prepare();
    expect(env.prepare).toHaveBeenLastCalledWith(expect.objectContaining({ allowDownload: false }));
    expect((view.get('#ownership-auth input').element as HTMLInputElement).value).toBe('');
    await view.get('#ownership-auth input').setValue('fixture');
    await view.get('#ownership-auth').trigger('submit');
    const port = connect.mock.results[0]!.value as ReturnType<typeof mockPort>;
    expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: 'prove', walletId: 9, password: 'fixture',
    });
    expect(chrome.runtime.connectNative).not.toHaveBeenCalled();
    expect(env.permission).not.toHaveBeenCalled();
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
    expect(view.text()).not.toContain('settings.ownership.download');
    expect(view.find('#ownership-auth').exists()).toBe(false);
    await view.get('.proof-clear').trigger('click');
    await flushPromises();
    expect(env.remove).toHaveBeenCalledOnce();
    expect(view.text()).toContain('settings.ownership.files.removed');
    expect(view.get('.proof-prepare').text()).toContain('settings.ownership.files.download');
    expect(env.prepare).not.toHaveBeenCalled();
  });

  it('shows CPU throughout proving and verification, ignoring stale accelerator metadata', async () => {
    view = render();
    const port = await start();
    expect(view.get('.proof-body').attributes('data-ownership-backend')).toBe('cpu');
    port.receive({ type: 'progress', stage: 'prove', backend: 'webgpu', fraction: 0.1, gpuBatches: 2 } as unknown as OwnershipReply);
    await flushPromises();
    expect(view.get('.proof-processor').text()).toContain('settings.ownership.cpu');
    expect(view.get('.proof-body').attributes('data-ownership-stage')).toBe('prove');
    expect(view.get('.proof-body').attributes('data-ownership-backend')).toBe('cpu');
    port.receive({ type: 'progress', stage: 'prove', fraction: 0.2 });
    port.receive({ type: 'progress', stage: 'verified', fraction: 1 });
    port.receive({ type: 'result', ok: true, credential: 'a5'.repeat(28) });
    await flushPromises();
    expect(view.get('.proof-body').attributes('data-ownership-backend')).toBe('cpu');
    expect(view.get('.proof-body').attributes('data-ownership-gpu-batches')).toBeUndefined();
    expect(view.get('.proof-body').attributes('data-ownership-stage')).toBe('verified');
    expect(view.get('.proof-processor').text()).toContain('settings.ownership.cpu');
    expect(view.find('.proof-fallback').exists()).toBe(false);
    expect(view.find('.proof-success').exists()).toBe(true);
    expect(port.postMessage).toHaveBeenCalledOnce();
    expect(chrome.runtime.connectNative).not.toHaveBeenCalled();
    expect(env.permission).not.toHaveBeenCalled();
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

  it.each(['busy', 'timeout'] as const)('reports %s distinctly without keeping the old authentication', async error => {
    view = render();
    const port = await start();
    port.receive({ type: 'result', ok: false, error });
    await flushPromises();
    expect(view.get('.proof-error').text()).toBe('settings.ownership.error.' + error);
    expect((view.get('#ownership-auth input').element as HTMLInputElement).value).toBe('');
    expect(port.disconnect).toHaveBeenCalledOnce();
  });

  it('prompts once for the parent PassKey and wipes both local copies', async () => {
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
    expect(sent).toEqual({
      type: 'prove', walletId: 9, passKeyPrf: new Array(32).fill(27),
    });
    expect(chrome.runtime.connectNative).not.toHaveBeenCalled();
    expect(env.permission).not.toHaveBeenCalled();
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
