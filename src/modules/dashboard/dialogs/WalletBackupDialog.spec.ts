import Dialog from './WalletBackupDialog.vue';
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

const { prepare, worker } = vi.hoisted(() => ({ prepare: vi.fn(), worker: vi.fn() }));
vi.mock('@/shared/utils/archiveTask', () => ({ runArchiveTask: worker }));
vi.mock('@/shared/utils/walletBackup', () => ({
  prepareWalletRecords: prepare,
  validBackupPassword: (s: string) => s.length >= 8,
  WALLET_BACKUP_MIN_PASSWORD: 8,
  listWalletBackups: () => [
    { id: 1, name: 'Trip', chain: 'Cardano', network: 'Preview', kind: 'passkey', noPhrase: true, accounts: ['Rent'] },
    {
      id: 2,
      name: 'Locked',
      chain: 'Cardano',
      network: 'Mainnet',
      kind: 'passkey',
      needsOriginalRecovery: true,
      accounts: [],
    },
    { id: 4, name: 'My Ledger', chain: 'Cardano', network: 'Mainnet', kind: 'hardware', accounts: [] },
    { id: 3, name: 'Offline', chain: 'Bitcoin', network: 'Testnet', kind: 'password', unavailable: true, accounts: [] },
  ],
}));
beforeEach(async () => {
  prepare.mockReset().mockReturnValue([]);
  worker.mockReset();
  ui = render();
  await flushPromises();
});
const review = async () => {
  await ui.get('.export-all').setValue(true);
  await click('.review-wallets');
};
const fill = async () => {
  for (const field of ui.findAll('input[type=password]')) await field.setValue('Public test only 1234');
};
describe('Wallet backup dialog', () => {
  it('separates hardware records from keys and references in the picker and the review', async () => {
    expect(ui.text()).toContain('walletBackup.deviceHeading');
    const row = ui.findAll('.wallet-choice').find(w => w.text().includes('My Ledger'))!;
    expect(row.text()).toContain('walletBackup.hardware');
    await row.get('input').setValue(true);
    await click('.review-wallets');
    expect(ui.text()).toContain('reconnect.exportHint 1');
    expect(ui.text()).not.toContain('walletBackup.none');
    expect(ui.text()).not.toContain('walletBackup.counts 0');
  });
  it('separates temporarily unavailable networks from reference-only wallets', async () => {
    expect(ui.text()).toContain('walletBackup.waiting');
    const row = ui.findAll('.wallet-choice').find(x => x.text().includes('Offline'))!;
    await row.get('input').setValue(true);
    await click('.review-wallets');
    expect(ui.text()).toContain('walletBackup.later 1');
    expect(ui.text()).not.toContain('walletBackup.none');
    expect(ui.text()).not.toContain('walletBackup.someDetails');
  });
  it('separates extra locks, warns about reference-only selections, backs up and cancels', async () => {
    expect(ui.text()).toContain('walletImport.extraLock');
    expect(ui.text()).toContain('walletBackup.noPhrase');
    expect(ui.text()).toContain('Cardano · Preview');
    await ui
      .findAll('.wallet-choice')
      .find(x => x.text().includes('Locked'))!
      .get('input')
      .setValue(true);
    await click('.review-wallets');
    expect(ui.text()).toContain('walletBackup.none');
    expect(ui.text()).toContain('walletBackup.counts 0 1');
    await fill();
    const field = ui.get<HTMLInputElement>('input[type=password]').element;
    await click('.export-actions button');
    expect(field.value).toBe('');
    await click('.export-actions button');
    expect(ui.emitted('close')).toHaveLength(1);
    expect(worker).not.toHaveBeenCalled();
  });
  it('names the minimum in the hint, and one switch shows or hides both password boxes', async () => {
    await review();
    expect(ui.text()).toContain('walletBackup.hint 8');
    expect(ui.findAll('input[type=password]')).toHaveLength(2);
    const reveal = ui.get('[data-test="backup-password-reveal"]');
    expect(reveal.attributes('aria-pressed')).toBe('false');
    expect(reveal.attributes('aria-label')).toBe('common.showPassword');
    await fill();
    await reveal.trigger('click');
    expect(ui.findAll('input[type=password]')).toHaveLength(0);
    const shown = ui.findAll<HTMLInputElement>('.field-input input');
    expect(shown.map(input => input.attributes('type'))).toEqual(['text', 'text']);
    // Showing the text keeps what was typed.
    expect(shown.map(input => input.element.value)).toEqual(['Public test only 1234', 'Public test only 1234']);
    expect(reveal.attributes('aria-pressed')).toBe('true');
    expect(reveal.attributes('aria-label')).toBe('common.hidePassword');
    await ui.get('[data-test="backup-confirm-reveal"]').trigger('click');
    expect(ui.findAll('input[type=password]')).toHaveLength(2);
  });
  it('reports stale wallets and refreshes the picker without writing', async () => {
    prepare.mockImplementationOnce(() => {
      throw Error();
    });
    await review();
    await fill();
    await click('.download-wallets');
    expect(ui.text()).toContain('walletBackup.changed');
    expect(ui.findAll('.wallet-choice input:checked')).toHaveLength(0);
    expect(worker).not.toHaveBeenCalled();
  });
  it('cancels work on lock/unmount and clears both password inputs immediately', async () => {
    let finish!: (s: string) => void;
    worker.mockReturnValue(
      new Promise<string>(r => {
        finish = r;
      })
    );
    await review();
    await fill();
    await click('.download-wallets');
    const signal = worker.mock.calls[0][1];
    for (const input of ui.findAll<HTMLInputElement>('input[type=password]')) expect(input.element.value).toBe('');
    ui.unmount();
    expect(signal.aborted).toBe(true);
    finish('public');
    await flushPromises();
  });
  it('keeps the counts on completion and does not claim to have tested recovery', async () => {
    worker.mockResolvedValue('public');
    const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await review();
    await fill();
    await click('.download-wallets');
    expect(save).toHaveBeenCalledOnce();
    expect(ui.text()).toContain('reconnect.summary 4 2');
    expect(ui.text()).toContain('reconnect.exportHint 1');
    expect(ui.text()).toContain('walletBackup.later 1');
    expect(ui.text()).toContain('walletBackup.someDetails 1');
    expect(ui.find('.file-matches').exists()).toBe(false);
    await click('.backup-done');
    expect(ui.emitted('close')).toHaveLength(1);
  });
});
