import Dialog from './WalletRestoreDialog.vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { nextTick } from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { EternlUnlockError } from '../eternl/softwareSeal';
import { PasskeyCancelledError } from '@/shared/utils/webauthn-prf';
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: { template: '<section><slot /></section>' } }));
vi.mock('@/shared/components/GButton/GButton.vue', () => ({ default: { template: '<button><slot /></button>' } }));
vi.mock('@/shared/components/GNote.vue', () => ({ default: { template: '<aside><slot /></aside>' } }));
vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string, params?: object) => [key, ...Object.values(params ?? {})].join(' ') }),
}));
vi.mock('@/db/gero-db', () => ({ getAllWallets: vi.fn(async () => ({})) }));
const render = (props: { eternl?: boolean } = {}) => mount(Dialog, { props, global: { plugins: [createTestVuetify()] } });
let ui: ReturnType<typeof render>;
const click = async (selector: string) => {
  await ui.get(selector).trigger('click');
  await flushPromises();
};
afterEach(() => {
  ui.unmount();
  vi.restoreAllMocks();
});

const { open, verify, save, refresh, importEternl } = vi.hoisted(() => ({
  open: vi.fn(),
  verify: vi.fn(),
  save: vi.fn(),
  refresh: vi.fn(),
  importEternl: vi.fn(),
}));
vi.mock('./restore', () => ({ beginWalletRestore: open }));
vi.mock('@/shared/utils/walletBackup', () => ({ WALLET_BACKUP_LIMIT: 4096 }));
vi.mock('@/stores/geroStore', () => ({ default: { setWallets: refresh } }));
const next = async () => click('.restore-next');
const stage = () => ui.get('[data-restore]').attributes('data-restore');
async function openFile(text = '{}') {
  const file = new File([text], 'sample.json');
  Object.defineProperty(file, 'text', { value: async () => text });
  const input = ui.get('.restore-file');
  Object.defineProperty(input.element, 'files', { value: [file] });
  await input.trigger('change');
  await ui.get('input[type=password]').setValue('public file password');
  await next();
}
beforeEach(() => {
  const row = {
    index: 0,
    name: 'Trip',
    chain: 'Cardano',
    network: 'Preview',
    accounts: [
      { name: 'Checking', index: 0 },
      { name: 'Savings', index: 7 },
    ],
    passkey: true,
  };
  open
    .mockReset()
    .mockResolvedValue({ choices: [row, { ...row, index: 1, name: 'Existing', issue: 'duplicate' }], verify, save });
  verify.mockReset().mockResolvedValue(undefined);
  importEternl.mockReset().mockResolvedValue(undefined);
  save.mockReset().mockResolvedValue(undefined);
  refresh.mockReset();
  ui = render();
});
describe('Wallet restore dialog', () => {
  it.each([
    [['duplicate'], 'walletImport.singleDuplicate'],
    [['duplicate', 'duplicate'], 'walletImport.allDuplicates'],
    [['duplicate', 'unsupported'], 'walletImport.none'],
    [['repeated', 'watch'], 'walletImport.none'],
  ] as const)('explains why %j cannot be added without mislabeling other wallets', async (issues, message) => {
    open.mockResolvedValueOnce({
      choices: issues.map((issue, index) => ({ index, name: 'Wallet ' + index, accounts: [], issue })),
    });
    await openFile();
    expect(ui.get('aside').text()).toBe(message);
    expect(ui.findAll('.restore-choice:disabled')).toHaveLength(issues.length);
    if (issues.some(issue => issue === 'duplicate')) expect(ui.text()).toContain('walletImport.duplicate');
    expect(ui.get('.restore-next').attributes('disabled')).toBeDefined();
  });
  it('says hardware reconnection is in beta only when the file has a hardware wallet to add', async () => {
    await openFile();
    expect(ui.find('[data-test="hardware-beta"]').exists()).toBe(false);
    ui.unmount();
    open.mockResolvedValueOnce({
      choices: [{ index: 0, name: 'Device', chain: 'Cardano', network: 'Mainnet', accounts: [{ name: 'Main', index: 0 }], hardware: 'Ledger' }],
      verify,
      save,
    });
    ui = render();
    await openFile();
    expect(ui.get('[data-test="hardware-beta"]').text()).toBe('reconnect.beta');
  });
  describe('a hardware wallet the file cannot add', () => {
    const device = { index: 0, name: 'L3-Ada', chain: 'Cardano', network: 'Mainnet', accounts: [], issue: 'hardware', hardware: 'Ledger' };
    it('names the device and, with nothing else to import, turns the dead end into pairing on its network', async () => {
      open.mockResolvedValueOnce({ choices: [device, { ...device, index: 1, name: 'Old', hardware: undefined, issue: 'duplicate' }] });
      await openFile();
      expect(ui.get('[data-test="hardware-pair"]').text()).toBe('walletImport.hardwarePair Ledger');
      expect(ui.text()).not.toContain('walletImport.unsupported');
      expect(ui.get('aside').text()).toBe('walletImport.pairInstead');
      expect(ui.findAll('.restore-choice:disabled')).toHaveLength(2);
      const button = ui.get('.restore-next');
      expect(button.text()).toBe('welcome.pairHardwareWallet');
      expect(button.attributes('disabled')).toBeUndefined();
      await next();
      expect(ui.emitted('pair')).toEqual([[expect.objectContaining({ blockchain: 'Cardano', network: 'Mainnet', supportedHardware: true })]]);
      // Leaving for the pairing screen ends the import: nothing from the file stays in use.
      expect(open.mock.calls[0][2].aborted).toBe(true);
      expect(save).not.toHaveBeenCalled();
    });
    it('keeps Continue for the wallets that can be imported, and only labels the device', async () => {
      open.mockResolvedValueOnce({
        choices: [{ index: 0, name: 'Trip', chain: 'Cardano', network: 'Mainnet', accounts: [{ name: '', index: 0 }], passkey: true }, { ...device, index: 1 }],
        verify,
        save,
      });
      await openFile();
      expect(ui.get('[data-test="hardware-pair"]').text()).toBe('walletImport.hardwarePair Ledger');
      expect(ui.text()).not.toContain('walletImport.pairInstead');
      expect(ui.get('.restore-next').text()).toBe('common.continue');
      await next();
      expect(stage()).toBe('verify');
      expect(ui.emitted('pair')).toBeUndefined();
    });
    it('offers no pairing where the wallet\'s network cannot pair a device', async () => {
      open.mockResolvedValueOnce({ choices: [{ ...device, chain: 'Midnight' }] });
      await openFile();
      expect(ui.get('aside').text()).toBe('walletImport.none');
      expect(ui.get('.restore-next').text()).toBe('common.continue');
      expect(ui.get('.restore-next').attributes('disabled')).toBeDefined();
    });
  });
  it('counts only eligible choices, displays account names and supports Back and Cancel', async () => {
    await openFile();
    expect(stage()).toBe('pick');
    expect(ui.text()).toContain('walletImport.selected 1 1 1');
    expect(ui.text()).toContain('Checking (#0), Savings (#7)');
    expect(ui.findAll('.restore-choice:disabled')).toHaveLength(1);
    await ui.get('.restore-all').setValue(false);
    expect(ui.get('.restore-next').attributes('disabled')).toBeDefined();
    await ui.get('.restore-all').setValue(true);
    await next();
    expect(stage()).toBe('verify');
    await click('.restore-back');
    expect(stage()).toBe('pick');
    await click('.restore-back');
    expect(stage()).toBe('file');
    expect(ui.get<HTMLInputElement>('input[type=password]').element.value).toBe('');
    await click('.restore-back');
    expect(ui.emitted('close')).toHaveLength(1);
    expect(open.mock.calls[0][2].aborted).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });
  it('keeps verified choices on a transient failure, retries only the write and lists testnets', async () => {
    save.mockRejectedValueOnce(Error());
    await openFile();
    await next();
    await next();
    expect(stage()).toBe('review');
    await next();
    expect(ui.text()).toContain('walletImport.retry');
    expect(refresh).not.toHaveBeenCalled();
    await next();
    expect(stage()).toBe('done');
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith([0]);
    expect(verify).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
    expect(ui.text()).toContain('Trip · Cardano · Preview');
    expect(ui.text()).toContain('walletImport.testnetHint');
    expect(ui.text()).not.toContain('Existing');
    await next();
    expect(ui.emitted('done')).toHaveLength(1);
  });
  it('stops on lock while awaiting verification and ignores late completion', async () => {
    let finish!: () => void;
    verify.mockReturnValue(
      new Promise<void>(resolve => {
        finish = resolve;
      })
    );
    await openFile();
    await next();
    await next();
    expect(stage()).toBe('verify');
    ui.unmount();
    expect(open.mock.calls[0][2].aborted).toBe(true);
    finish();
    await flushPromises();
    expect(save).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });
  it('clears a rejected file password and permits retry', async () => {
    open.mockRejectedValueOnce(Error());
    await openFile();
    expect(stage()).toBe('file');
    expect(ui.get<HTMLInputElement>('input[type=password]').element.value).toBe('');
    expect(ui.text()).toContain('walletImport.openFailed');
    await ui.get('input[type=password]').setValue('another test');
    await next();
    expect(stage()).toBe('pick');
  });
  it('says where a passkey must be when its prompt fails, and how to leave that wallet out', async () => {
    verify.mockRejectedValueOnce(new Error('PassKey authentication was cancelled'));
    await openFile();
    await next();
    expect(stage()).toBe('verify');
    await next();
    expect(stage()).toBe('verify');
    expect(ui.get('aside').text()).toBe('walletImport.passkeyUnavailable');
    expect(ui.text()).not.toContain('walletImport.verifyFailed');
    await next();
    expect(verify).toHaveBeenCalledTimes(2);
    expect(stage()).toBe('review');
  });

  describe('an Eternl software wallet', () => {
    const strong = 'Synthetic-test-1';
    beforeEach(() => {
      const row = {
        index: 0,
        name: 'Daily',
        chain: 'Cardano',
        network: 'Preview',
        accounts: [{ name: '', index: 0 }],
        passkey: false,
        noPhrase: true,
        eternl: true,
      };
      open.mockReset().mockResolvedValue({ choices: [row], verify, save, importEternl });
    });
    const toStep = async () => {
      await openFile();
      expect(ui.text()).toContain('walletImport.eternlSoftware');
      await next();
      expect(stage()).toBe('verify');
    };
    it('shows the step in progress and the chosen file through the whole import', async () => {
      ui.unmount();
      ui = render({ eternl: true });
      const step = () => ui.findAll('.eternl-progress li').findIndex(li => li.attributes('aria-current') === 'step');
      expect(step()).toBe(0);
      expect(ui.get('.stage-heading').text()).toBe('walletImport.eternlHeading');
      expect(ui.get('.file-card').text()).toContain('walletImport.eternlFileTitle');
      const input = ui.get('.restore-file');
      Object.defineProperty(input.element, 'files', { configurable: true, value: [new File(['x'], 'mine.json')] });
      await input.trigger('change');
      expect(ui.get('.file-card').text()).toContain('mine.json');
      ui.unmount();
      ui = render({ eternl: true });
      await openFile('ETERNL_V2:sample');
      expect(stage()).toBe('pick');
      expect(step()).toBe(1);
      expect(ui.get('.stage-heading').text()).toBe('walletImport.pick');
      await next();
      expect(step()).toBe(2);
      await ui.get('.protect-passkey').setValue(true);
      await ui.get('.eternl-password').setValue('eternl spending');
      await next();
      expect(stage()).toBe('review');
      expect(step()).toBe(3);
      // Its protection was just chosen, so the Gero backup's "keep their original protection" does not apply.
      expect(ui.text()).toContain('walletImport.eternlCommitHint');
      expect(ui.text()).not.toContain('walletImport.commitHint');
      await next();
      expect(stage()).toBe('done');
      expect(step()).toBe(-1);
      expect(ui.findAll('.eternl-progress li.complete')).toHaveLength(4);
    });

    it('leaves the Gero backup import without the Eternl steps', () => {
      expect(ui.find('.eternl-progress').exists()).toBe(false);
      expect(ui.find('.file-card').exists()).toBe(false);
    });

    const disabled = () => ui.get('.restore-next').attributes('disabled') !== undefined;

    it('asks for the Eternl password and a valid new spending password before importing, and keeps neither', async () => {
      await toStep();
      expect(ui.text()).toContain('walletImport.eternlNoPhrase');
      expect(ui.find('.restore-later').exists()).toBe(false);
      expect(disabled()).toBe(true);
      await ui.get('.eternl-password').setValue('eternl spending');
      await ui.get('.eternl-new').setValue('weak');
      await ui.get('.eternl-confirm').setValue('weak');
      expect(disabled()).toBe(true);
      await ui.get('.eternl-new').setValue(strong);
      await ui.get('.eternl-confirm').setValue(strong + 'x');
      expect(disabled()).toBe(true);
      await ui.get('.eternl-confirm').setValue(strong);
      expect(disabled()).toBe(false);
      expect(ui.get('.restore-next').text()).toBe('walletImport.eternlImport');
      await next();
      expect(importEternl).toHaveBeenCalledWith(0, 'eternl spending', { kind: 'password', password: strong });
      expect(stage()).toBe('review');
      await next();
      expect(save).toHaveBeenCalledWith([0]);
    });

    it('with a passkey needs only the Eternl password, and says what went wrong in its own words', async () => {
      await toStep();
      await ui.get('.protect-passkey').setValue(true);
      expect(ui.find('.eternl-new').exists()).toBe(false);
      expect(ui.text()).toContain('walletImport.passkeyHint');
      await ui.get('.eternl-password').setValue('wrong');
      expect(ui.get('.restore-next').text()).toBe('walletImport.eternlImportPasskey');
      importEternl.mockRejectedValueOnce(new EternlUnlockError('password'));
      await next();
      expect(ui.get('aside[role="alert"], aside:last-of-type').text()).toContain('walletImport.eternlWrongPassword');
      expect((ui.get('.eternl-password').element as HTMLInputElement).value).toBe('');
      await ui.get('.eternl-password').setValue('right');
      // What the registration helper throws when the prompt is dismissed.
      importEternl.mockRejectedValueOnce(new PasskeyCancelledError());
      const focus = vi.spyOn(ui.get('.eternl-password').element as HTMLInputElement, 'focus');
      await next();
      expect(ui.text()).toContain('walletImport.passkeyNotCreated');
      expect(ui.text()).not.toContain('verifyFailed');
      // The box was emptied, so the button waits for the Eternl password again, and the cursor is there.
      expect((ui.get('.eternl-password').element as HTMLInputElement).value).toBe('');
      expect(disabled()).toBe(true);
      await nextTick();
      expect(focus).toHaveBeenCalled();
      await ui.get('.eternl-password').setValue('right');
      importEternl.mockRejectedValueOnce(new EternlUnlockError('mismatch'));
      await next();
      expect(ui.text()).toContain('walletImport.eternlMismatch');
      await ui.get('.eternl-password').setValue('right');
      await next();
      expect(importEternl).toHaveBeenLastCalledWith(0, 'right', { kind: 'passkey' });
      expect(stage()).toBe('review');
    });
  });
});
