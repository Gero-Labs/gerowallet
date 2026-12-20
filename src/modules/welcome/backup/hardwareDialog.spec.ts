import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { getAllWallets, getDb } from '@/db/gero-db';
import { Blockchain, Network, WalletType } from '@/models/types';
import { accountXpub, cardanoAccountPath } from '@/shared/utils/walletAccount';
import { sealWalletBackup, listWalletBackups } from '@/shared/utils/walletBackup';
import Dialog from './WalletRestoreDialog.vue';
const { read, trezor, discovery } = vi.hoisted(() => ({ read: vi.fn(), trezor: vi.fn(), discovery: vi.fn() }));
vi.mock('@/shared/utils/ledger', () => ({ default: { initLedgerAccounts: read } }));
vi.mock('@/plugins/hardwareLoading', () => ({ default: { begin: vi.fn(), setLoading: vi.fn(), setText: vi.fn() } }));
vi.mock('@/shared/utils/trezorDispatch', () => ({ dispatchTrezor: trezor }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: trezor } }));
vi.mock('@/shared/utils/accountDiscovery', () => ({ discoverAccounts: discovery }));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: { template: '<section><slot /></section>' } }));
vi.mock('@/shared/components/GButton/GButton.vue', () => ({ default: { template: '<button><slot /></button>' } }));
vi.mock('@/shared/components/GNote.vue', () => ({ default: { template: '<aside><slot /></aside>' } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/geroStore', () => ({ default: { setWallets: vi.fn() } }));
const mountDialog = () =>
  mount(Dialog, {
    global: {
      plugins: [createTestVuetify()],
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
    },
  });
const fixture = accountXpub('02'.repeat(32), '33'.repeat(32), cardanoAccountPath(0));
const rows = [
  {
    name: 'Offline Ledger',
    id: 231,
    type: WalletType.Ledger,
    chain: Blockchain.CARDANO,
    network: Network.MAINNET,
    publicKey: fixture.publicKey,
    accountIndex: 0,
  },
];
const filePassword = 'test fixture only password';
const archive = sealWalletBackup(rows, listWalletBackups(rows), filePassword);
const fromFile = async (data = archive) => {
  const ui = mountDialog();
  const input = ui.get('.restore-file');
  Object.defineProperty(input.element, 'files', { value: [{ size: data.length, text: async () => data }] });
  await input.trigger('change');
  await ui.get('input[type=password]').setValue(filePassword);
  await ui.get('.restore-next').trigger('click');
  await vi.waitFor(() => expect(ui.find('[data-restore="pick"]').exists()).toBe(true), { timeout: 8000 });
  await toDevice(ui);
  return ui;
};
async function toDevice(ui: ReturnType<typeof mountDialog>) {
  await ui.get('.restore-next').trigger('click');
  await vi.waitFor(() => expect(ui.find('.step-connect--guided').exists()).toBe(true), { timeout: 8000 });
  expect(ui.find('input[type=password]').exists()).toBe(false);
  expect(ui.find('.step-connect .step-next').exists()).toBe(false);
  expect(ui.text()).toContain('reconnect.backHint');
  expect(ui.find('.restore-later').exists()).toBe(false);
}
/** 2.8.3's "reconnect later" rows; from 2.8.4 nothing from a file is kept. */
async function reminderRows() {
  return (await getDb()).table('config').where('key').equals('gero.hardwareReconnect.v1').count();
}
enableAutoUnmount(afterEach);
beforeEach(async () => {
  read.mockReset();
  trezor.mockReset();
  discovery.mockReset();
  const db = await getDb();
  await db.table('wallets').clear();
  await db.table('config').clear();
});
describe('Guided hardware connection using the real pairing and restore components', () => {
  it('chooses a matching Trezor account locally after a mismatch and leaves another device out', async () => {
    const first = accountXpub('03'.repeat(32), '44'.repeat(32), cardanoAccountPath(0));
    const mixed = [
      ...rows,
      { ...rows[0], name: 'Alternate', id: 232, type: WalletType.Trezor, publicKey: first.publicKey },
    ];
    const ui = await fromFile(sealWalletBackup(mixed, listWalletBackups(mixed), filePassword));
    const wrong = { derivationType: 1, accounts: [fixture] };
    const right = { derivationType: 2, accounts: [first] };
    trezor
      .mockResolvedValueOnce({ data: { success: true, coldWalletProps: { derivations: [wrong] } } })
      .mockResolvedValueOnce({ data: { success: true, coldWalletProps: { derivations: [wrong, right] } } });
    const next = async () => {
      await ui.get('.restore-next').trigger('click');
      await flushPromises();
    };
    expect(ui.text()).toContain('Alternate');
    await next();
    expect(ui.text()).toContain('walletImport.deviceMismatch');
    await next();
    expect(ui.text()).toContain('Offline Ledger');
    expect(discovery).not.toHaveBeenCalled();
    // Leave the Ledger out: Back to the list, untick it, continue with the matched Trezor.
    await ui.get('.restore-back').trigger('click');
    const ledger = ui.findAll('.restore-row').find(row => row.text().includes('Offline Ledger'))!;
    await ledger.get('.restore-choice').setValue(false);
    await next();
    expect(ui.text()).toContain('reconnect.matched');
    expect(ui.text()).not.toContain('Offline Ledger');
    await next();
    await vi.waitFor(() => expect(ui.text()).toContain('walletImport.success'));
    expect(Object.values(await getAllWallets())).toMatchObject([
      { type: WalletType.Trezor, trezorDerivationType: 2, publicKey: first.publicKey },
    ]);
    expect(await reminderRows()).toBe(0);
    expect(read).not.toHaveBeenCalled();
  });
  it('keeps an interrupted or wrong device out of the catalog and retries with the right account', async () => {
    const ui = await fromFile();
    read
      .mockRejectedValueOnce(Error('cancelled'))
      .mockResolvedValueOnce({ accounts: [{ ...fixture, publicKey: 'mismatch' }] })
      .mockResolvedValueOnce({ accounts: [fixture], btSupported: false });
    const next = async () => {
      await ui.get('.restore-next').trigger('click');
      await flushPromises();
    };
    await next();
    expect(read).toHaveBeenCalledWith(false, [0]);
    expect(ui.text()).toContain('walletImport.deviceCancelled');
    await next();
    expect(ui.text()).toContain('walletImport.deviceMismatch');
    expect(await getAllWallets()).toEqual({});
    await next();
    expect(ui.text()).toContain('reconnect.matched');
    expect(await getAllWallets()).toEqual({});
    await next();
    await vi.waitFor(() => expect(ui.find('[data-restore="done"]').exists()).toBe(true));
    expect(Object.values(await getAllWallets())).toMatchObject([
      { type: WalletType.Ledger, name: 'Offline Ledger', publicKey: fixture.publicKey },
    ]);
    expect(await reminderRows()).toBe(0);
  });
  it('keeps nothing when the device is left out, and reconnects once the file is opened again', async () => {
    const ui = await fromFile();
    await ui.get('.restore-back').trigger('click');
    await ui.get('.restore-back').trigger('click');
    await ui.get('.restore-back').trigger('click');
    expect(ui.emitted('close')).toBeTruthy();
    ui.unmount();
    expect(read).not.toHaveBeenCalled();
    expect(await getAllWallets()).toEqual({});
    expect(await reminderRows()).toBe(0);
    const again = await fromFile();
    read.mockResolvedValueOnce({ accounts: [fixture], btSupported: false });
    await again.get('.restore-next').trigger('click');
    await flushPromises();
    expect(again.text()).toContain('reconnect.matched');
    await again.get('.restore-next').trigger('click');
    await vi.waitFor(() => expect(again.text()).toContain('walletImport.success'));
    expect(await reminderRows()).toBe(0);
    expect(Object.values(await getAllWallets())).toHaveLength(1);
  });
});
