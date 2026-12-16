import Dialog from './WalletRestoreDialog.vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: { template: '<section><slot /></section>' } }));
vi.mock('@/shared/components/GButton/GButton.vue', () => ({ default: { template: '<button><slot /></button>' } }));
vi.mock('@/shared/components/GNote.vue', () => ({ default: { template: '<aside><slot /></aside>' } }));
vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string, params?: object) => [key, ...Object.values(params ?? {})].join(' ') }),
}));
vi.mock('@/db/gero-db', () => ({ getAllWallets: vi.fn(async () => ({})) }));
const render = () => mount(Dialog, { global: { plugins: [createTestVuetify()] } });
let ui: ReturnType<typeof render>;
const click = async (selector: string) => {
  await ui.get(selector).trigger('click');
  await flushPromises();
};
afterEach(() => {
  ui.unmount();
  vi.restoreAllMocks();
});

const { open, verify, save, refresh } = vi.hoisted(() => ({
  open: vi.fn(),
  verify: vi.fn(),
  save: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('./restore', () => ({ beginWalletRestore: open }));
vi.mock('@/shared/utils/walletBackup', () => ({ WALLET_BACKUP_LIMIT: 4096 }));
vi.mock('@/stores/geroStore', () => ({ default: { setWallets: refresh } }));
const next = async () => click('.restore-next');
const stage = () => ui.get('[data-restore]').attributes('data-restore');
async function openFile() {
  const file = new File(['{}'], 'sample.json');
  Object.defineProperty(file, 'text', { value: async () => '{}' });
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
  save.mockReset().mockResolvedValue(undefined);
  refresh.mockReset();
  ui = render();
});
describe('Wallet restore dialog', () => {
  it.each([
    [['duplicate'], 'walletImport.singleDuplicate'],
    [['duplicate', 'duplicate'], 'walletImport.allDuplicates'],
    [['softwareOnly', 'softwareOnly'], 'walletImport.noHardware'],
    [['duplicate', 'softwareOnly'], 'walletImport.none'],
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
});
