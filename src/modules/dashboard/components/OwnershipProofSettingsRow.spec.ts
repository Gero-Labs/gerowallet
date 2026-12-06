import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestVuetify } from '@test/helpers/vuetify';
import { OWNERSHIP_PORT, type OwnershipReply } from '@/chains/cardano/ownership/protocol';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import OwnershipProofSettingsRow from './OwnershipProofSettingsRow.vue';

const env = vi.hoisted(() => ({
  load: vi.fn(async () => false),
  save: vi.fn(async (_id: number, _enabled: boolean) => undefined),
  unsubscribe: vi.fn(),
  getDb: vi.fn(),
  getGroup: vi.fn(),
  evaluate: vi.fn(),
  status: vi.fn(),
  permission: vi.fn(),
  pair: vi.fn(),
  forget: vi.fn(),
  onChange: (_enabled: boolean): void => {},
}));
vi.mock('@/chains/cardano/ownership/preference', () => ({
  isOwnershipEnabled: env.load,
  setOwnershipEnabled: env.save,
  onOwnershipEnabledChange: (_id: number, notify: typeof env.onChange) => {
    env.onChange = notify;
    return env.unsubscribe;
  },
}));
vi.mock('@/db/wallet-db', () => ({ getDb: env.getDb }));
vi.mock('@/db/gero-db', () => ({ getDb: async () => ({ table: () => ({ get: env.getGroup }) }) }));
vi.mock('@/shared/utils/passkeyPrf', () => ({ evaluateWalletPrf: env.evaluate }));
vi.mock('@/chains/cardano/ownership/nativeClient', () => ({
  getNativeStatus: env.status,
  pairNative: env.pair,
  forgetNative: env.forget,
}));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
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
    props: { walletId: 9, secretsId: 3, walletName: 'Example', prf },
    global: { plugins: [createTestVuetify()] },
  });
}
type View = ReturnType<typeof render>;
let view: View;

async function open(): Promise<void> {
  await flushPromises();
  await view.get('button').trigger('click');
  await flushPromises();
}

async function select(method: 'browser' | 'cpu' | 'cuda') {
  await view.get('input[type=radio][value="' + method + '"]').setValue();
  await flushPromises();
}

async function start() {
  await open();
  await view.get('input[type="password"]').setValue('test-password');
  await view.get('button[type="submit"]').trigger('click');
  return connect.mock.results[0]!.value as ReturnType<typeof mockPort>;
}

beforeEach(() => {
  vi.clearAllMocks();
  enabled2FA = false;
  env.load.mockResolvedValue(true);
  env.getGroup.mockResolvedValue({ id: 3, encryptionMethod: 'prf', webAuthnCredentialId: 'fixture', webAuthnTransports: ['internal'] });
  env.getDb.mockResolvedValue({
    table: () => ({ where: () => ({ first: async () => ({ value: enabled2FA }) }) }),
  });
  env.status.mockResolvedValue({ paired: false, available: false, cuda: false });
  env.permission.mockResolvedValue(true);
  env.pair.mockResolvedValue({ paired: true, available: true, cuda: true, device: 'Synthetic GPU' });
  env.forget.mockResolvedValue(undefined);
  vi.stubGlobal('chrome', {
    runtime: { connect, id: 'a'.repeat(32) },
    permissions: { request: env.permission },
  });
});

afterEach(() => {
  if (view?.exists()) view.unmount();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('optional Cardano ownership proof', () => {
  it('opens in the browser without contacting the app or requesting any permissions', async () => {
    vi.stubGlobal('crossOriginIsolated', false);
    view = render();
    await open();
    expect(view.findAll('input[type=radio]')).toHaveLength(3);
    expect(view.get('input[type=radio]:checked').attributes('value')).toBe('browser');
    expect(view.text()).toContain('settings.ownership.download');
    expect(view.text()).toContain('settings.ownership.method.fallbackTime');
    expect(view.text()).not.toContain('settings.ownership.method.disclosure');
    expect(env.status).not.toHaveBeenCalled();
    expect(env.permission).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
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
    await view.get('#ownership-auth input').setValue('old-password');
    await select('cuda');
    expect(view.text()).toContain('settings.ownership.method.disclosure');
    expect(view.text()).toContain('settings.ownership.method.gpu');
    expect(view.get('.command code').text()).toBe('.\\Install-Ownership.ps1 -ExtensionId ' + 'a'.repeat(32) + ' -ShowPairingCode');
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
      return { paired: true, available: true, cuda: true, device: 'Synthetic GPU' };
    });
    pending.resolve(true);
    await flushPromises();
    expect(bytes).toEqual(new Array(32).fill(0xb3));
    expect([...env.pair.mock.calls[0][0]]).toEqual(new Array(32).fill(0));
    expect(view.text()).toContain('Synthetic GPU');
    expect(view.text()).toContain('settings.ownership.method.faster');
    expect((view.get('#ownership-auth input').element as HTMLInputElement).value).toBe('');
    expect(connect).not.toHaveBeenCalled();
    await view.get('#ownership-auth input').setValue('fixture');
    await view.get('#ownership-auth').trigger('submit');
    const port = connect.mock.results[0]!.value as ReturnType<typeof mockPort>;
    expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'prove', method: 'cuda', walletId: 9, password: 'fixture' });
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
  });

  it('requires a new submission to use the browser after the paired CPU check fails', async () => {
    env.status.mockResolvedValue({ paired: true, available: true, cuda: false });
    env.evaluate.mockResolvedValueOnce(new Uint8Array(32).fill(11).buffer);
    view = render(true);
    await open();
    await select('cpu');
    expect(view.text()).toContain('settings.ownership.method.disclosure');
    expect(env.evaluate).not.toHaveBeenCalled();
    await view.get('#ownership-auth').trigger('submit');
    await flushPromises();
    const port = connect.mock.results[0]!.value as ReturnType<typeof mockPort>;
    expect(port.postMessage.mock.calls[0][0]).toMatchObject({ type: 'prove', method: 'cpu', walletId: 9 });
    port.receive({ type: 'result', ok: false, error: 'nativeFailed' });
    await flushPromises();
    expect(view.text()).toContain('settings.ownership.error.nativeFailed');
    await view.findAll('button').find(b => b.text() === 'settings.ownership.method.useBrowser')!.trigger('click');
    expect(view.get('input[type=radio]:checked').attributes('value')).toBe('browser');
    expect(env.evaluate).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledOnce();
    expect(view.find('[role=alert]').exists()).toBe(false);
  });

  it('blocks an unavailable GPU and forgets the app without running a proof', async () => {
    env.status.mockResolvedValue({ paired: true, available: true, cuda: false });
    view = render();
    await open();
    await select('cuda');
    expect(view.text()).toContain('settings.ownership.method.noGpu');
    expect(view.find('#ownership-auth').exists()).toBe(false);
    await view.findAll('button').find(b => b.text() === 'settings.ownership.method.forget')!.trigger('click');
    await flushPromises();
    expect(env.forget).toHaveBeenCalledOnce();
    expect(view.find('.pair').exists()).toBe(true);
    expect(connect).not.toHaveBeenCalled();
  });

  it('clears the masked setup code on denied permission and never calls the app', async () => {
    env.permission.mockResolvedValueOnce(false);
    view = render();
    await open();
    await select('cpu');
    await view.get('.pair input').setValue('cd'.repeat(32));
    await view.get('.pair').trigger('submit');
    await flushPromises();
    expect(view.get('[role=alert]').text()).toBe('settings.ownership.method.permission');
    expect((view.get('.pair input').element as HTMLInputElement).value).toBe('');
    expect(env.pair).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(['switch', 'disable', 'close'])('cancels pairing, wipes the secret and ignores a late result on %s', async reason => {
    const pending = Promise.withResolvers<{ paired: boolean; available: boolean; cuda: boolean }>();
    env.pair.mockReturnValueOnce(pending.promise);
    view = render();
    await open();
    await select('cpu');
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
    pending.resolve({ paired: true, available: true, cuda: true });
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
    expect(view.find('button').exists()).toBe(false);
    view.getComponent(ToggleSwitch).vm.$emit('update:modelValue', true);
    await flushPromises();
    expect(env.save).toHaveBeenCalledExactlyOnceWith(9, true);
    expect(view.text()).toContain('settings.ownership.open');
    expect(env.getDb).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    view.getComponent(ToggleSwitch).vm.$emit('update:modelValue', false);
    await flushPromises();
    expect(env.save).toHaveBeenLastCalledWith(9, false);
    expect(view.find('button').exists()).toBe(false);
  });

  it('refuses to start when opt-in cannot be saved', async () => {
    env.load.mockResolvedValue(false);
    env.save.mockRejectedValueOnce(new Error('private diagnostic'));
    view = render();
    await flushPromises();
    view.getComponent(ToggleSwitch).vm.$emit('update:modelValue', true);
    await flushPromises();
    expect(view.get('[role=alert]').text()).toBe('settings.ownership.preference');
    expect(view.find('button').exists()).toBe(false);
    expect(connect).not.toHaveBeenCalled();
  });

  it('uses the group’s 2FA, sends only the selected account and credentials, and clears inputs on rejection', async () => {
    enabled2FA = true;
    view = render();
    await open();
    expect(env.getDb).toHaveBeenCalledWith(3);
    expect(view.text()).toContain('settings.ownership.download');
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
    expect(view.get('code').text()).toBe('fe'.repeat(28));
    expect(port.disconnect).toHaveBeenCalledOnce();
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
  });
});
