// Change owners (GV-110), mounted: the dialog on the Owners card and the status that follows it.
// Template text renders as keys (parameters appended as JSON); text set in the script renders in English.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { Blockchain, WalletType, type Wallet } from '@/models/types';
import type { VaultRecord, VaultRecordPatch, VaultStore } from '@/modules/gerovault/contracts';
import { GEROVAULT_CREATE_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { testOwner, testVaultRecord, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { currentOwners, encodeOwnerChange } from './changeOwnersModel';
import ChangeOwnersDialog from './ChangeOwnersDialog.vue';
import ChangeOwnersStatus from './ChangeOwnersStatus.vue';

enableAutoUnmount(afterEach);

const WALLET_ID = 7;
const NOW = 1_800_000_000_000;
let owners: TestOwner[];
let record: VaultRecord;
let successor: VaultRecord;

beforeAll(async () => {
  owners = await Promise.all([0, 1, 2, 3].map(i => testOwner(i)));
  record = await testVaultRecord(owners.slice(0, 3), 2, 0, { name: 'Family' });
  successor = await testVaultRecord([owners[3], owners[1], owners[2]], 2, 0, { name: 'Family, new owners' });
});

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);

/** A wallet record of this device that can create a vault on preprod. */
const wallet = (id: number, name: string): Wallet => ({ id, name, chain: Blockchain.CARDANO, network: 'Preprod', type: WalletType.Normal, encryptionMethod: 'password', publicKey: `xpub-${id}` } as unknown as Wallet);
const WALLETS: Record<number, Wallet> = { [WALLET_ID]: wallet(WALLET_ID, 'Main'), 9: wallet(9, 'Hardware-backed') };

/** A store over one wallet's rows that applies an owner-change patch as the real one does. */
function store(rows: VaultRecord[]) {
  return {
    // This wallet's rows only: another wallet of the device holds none of them.
    get: vi.fn(async (walletId: number, vaultId: string) => (walletId === WALLET_ID ? rows.find(r => r.vaultId === vaultId) : undefined)),
    update: vi.fn(async (_w: number, vaultId: string, patch: VaultRecordPatch) => {
      const at = rows.findIndex(r => r.vaultId === vaultId);
      const { ownerChange: _old, ...rest } = rows[at];
      const next: VaultRecord = patch.ownerChange === null ? rest : { ...rows[at], ...(patch.ownerChange ? { ownerChange: patch.ownerChange } : {}) };
      rows[at] = next;
      return next;
    }),
  };
}

async function routerAt() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/vaults/create', name: GEROVAULT_CREATE_ROUTE, component: { render: () => null } },
      { path: '/vaults/:vaultId/settings', name: GEROVAULT_TAB_ROUTES.settings, component: { render: () => null } },
    ],
  });
  await router.push('/');
  return router;
}

const q = (sel: string) => document.body.querySelector(sel) as HTMLElement | null;
const click = async (sel: string) => { q(sel)!.click(); await flushPromises(); };
/** The test id of `label`'s row, in script order. */
const rowOf = (label: string) => `change-owner-${currentOwners(record)!.findIndex(o => o.label === label)}`;

async function mountDialog(rows = [record], login = vi.fn(async () => true)) {
  const router = await routerAt();
  const s = store(rows);
  const wrapper = mount(ChangeOwnersDialog, {
    props: { isOpen: true, record: rows[0], walletId: WALLET_ID, wallets: WALLETS, store: s as unknown as VaultStore, login, now: () => NOW },
    global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t }) } },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, router, store: s, login };
}

describe('the Change owners dialog', () => {
  it('starts with nothing changed, and Continue waits for a change', async () => {
    await mountDialog();
    expect(q('[data-test="change-owners-continue"]')?.hasAttribute('disabled')).toBe(true);
    expect(q('[data-test="change-owners-problem"]')?.textContent).toContain('Choose what to change');
    // This wallet can be kept or move its key; it never removes itself.
    expect(q(`[data-test="${rowOf('Owner 1')}-remove"]`)).toBeNull();
    expect(q(`[data-test="${rowOf('Owner 2')}-remove"]`)).not.toBeNull();
  });

  it('keeps both steps in one place, so the dialog keeps one height from the first step to the review', async () => {
    await mountDialog();
    await click(`[data-test="${rowOf('Owner 2')}-remove"]`);
    await click('[data-test="change-owners-continue"]');
    const choose = q('[data-test="change-owners-choose"]')!;
    const review = q('[data-test="change-owners-review"]')!;
    // Both stay mounted in one grid cell; only the one away is hidden.
    expect(choose.classList.contains('change-owners__step--away')).toBe(true);
    expect(review.classList.contains('change-owners__step--away')).toBe(false);
    expect(Array.from(document.body.querySelectorAll('[data-test^="carry-"]')).map(e => e.getAttribute('data-test'))).toEqual([
      'carry-funds', 'carry-staking', 'carry-vote', 'carry-drep', 'carry-recovery', 'carry-contacts', 'carry-look', 'carry-owners', 'carry-firstSpend', 'carry-history',
    ]);
  });

  it('records the change on this vault and opens Create with the new vault prefilled', async () => {
    const rows = [record];
    const { router, store: s } = await mountDialog(rows);
    await click(`[data-test="${rowOf('Owner 2')}-remove"]`);
    await click('[data-test="change-owners-continue"]');
    await click('[data-test="change-owners-start"]');
    expect(q('[data-test="change-owners-problem"]')?.textContent?.trim()).toBe('');
    const change = encodeOwnerChange({ actions: currentOwners(record)!.map(o => (o.label === 'Owner 2' ? 'remove' : 'keep')), added: 0, threshold: 2 });
    expect(s.update).toHaveBeenCalledWith(WALLET_ID, record.vaultId, { ownerChange: { startedAt: NOW, change, walletId: WALLET_ID } });
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe(GEROVAULT_CREATE_ROUTE));
    expect(router.currentRoute.value.query).toEqual({ successor: record.vaultId, change });
  });

  it('lays out the wallet list and the message line from the start, so choosing "New key" moves nothing', async () => {
    await mountDialog();
    const wallets = q('[data-test="change-owners-wallets"]')!;
    expect(wallets.classList.contains('change-owners__field--away')).toBe(true);
    expect(q('[data-test="change-owners-problem"]')).not.toBeNull();
    await click(`[data-test="${rowOf('Owner 1')}-replace"]`);
    expect(wallets.isConnected).toBe(true);
    expect(wallets.classList.contains('change-owners__field--away')).toBe(false);
  });

  it('never offers a wallet that already holds this vault, or another record of this recovery phrase', async () => {
    const coOwner = wallet(11, 'Also an owner');
    const sameSeed = { ...wallet(12, 'Same phrase'), publicKey: 'xpub-main' } as unknown as Wallet;
    const router = await routerAt();
    const s = store([record]);
    s.get.mockImplementation(async (walletId: number) => (walletId === 11 ? record : undefined));
    mount(ChangeOwnersDialog, {
      props: {
        isOpen: true, record, walletId: WALLET_ID, store: s as unknown as VaultStore, login: vi.fn(async () => true), now: () => NOW,
        wallets: { ...WALLETS, [WALLET_ID]: { ...WALLETS[WALLET_ID], publicKey: 'xpub-main' } as unknown as Wallet, 11: coOwner, 12: sameSeed },
      },
      global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t }) } },
      attachTo: document.body,
    });
    await flushPromises();
    await click(`[data-test="${rowOf('Owner 1')}-replace"]`);
    expect(Array.from(document.body.querySelectorAll('[data-test="change-owners-wallet"]')).map(e => e.textContent?.replace(/[⁦-⁩]/g, '').trim())).toEqual(['Hardware-backed']);
  });

  it('"Replace my key": the wallet taking it creates the new vault, after logging in to it', async () => {
    const { router, store: s, login } = await mountDialog([record]);
    await click(`[data-test="${rowOf('Owner 1')}-replace"]`);
    expect(q('[data-test="change-owners-continue"]')?.hasAttribute('disabled')).toBe(true);
    expect(Array.from(document.body.querySelectorAll('[data-test="change-owners-wallet"]')).map(e => e.textContent?.replace(/[⁦-⁩]/g, '').trim())).toEqual(['Hardware-backed']);
    await click('[data-test="change-owners-wallet"]');
    await click('[data-test="change-owners-continue"]');
    expect(q('[data-test="change-owners-switch"]')).not.toBeNull();
    await click('[data-test="change-owners-start"]');
    expect(s.update.mock.calls[0][2].ownerChange).toMatchObject({ walletId: 9 });
    expect(login).toHaveBeenCalledWith(WALLETS[9]);
    await vi.waitFor(() => expect(router.currentRoute.value.query).toMatchObject({ successor: record.vaultId, from: String(WALLET_ID) }));
  });

  it('stays here when the switch is refused, the change recorded for "Continue in"', async () => {
    const { router } = await mountDialog([record], vi.fn(async () => false));
    await click(`[data-test="${rowOf('Owner 1')}-replace"]`);
    await click('[data-test="change-owners-wallet"]');
    await click('[data-test="change-owners-continue"]');
    await click('[data-test="change-owners-start"]');
    expect(router.currentRoute.value.path).toBe('/');
    expect(q('[data-test="change-owners-problem"]')?.textContent).toContain('switch to');
  });
});

async function mountStatus(prop: VaultRecord, options: { setup?: { state: string; accepted: number; vaultId?: string }; rows?: VaultRecord[]; getSetupFails?: boolean } = {}) {
  const router = await routerAt();
  const rows = options.rows ?? [prop];
  const s = store(rows);
  const client = {
    getSetup: vi.fn(async () => {
      if (options.getSetupFails) throw new Error('offline');
      return { state: options.setup?.state ?? 'open', vaultId: options.setup?.vaultId, slots: [{ accept: options.setup && options.setup.accepted > 0 ? {} : undefined }, {}] };
    }),
    cancelSetup: vi.fn(async () => ({})),
  };
  const wrapper = mount(ChangeOwnersStatus, {
    props: { record: prop, walletId: WALLET_ID, wallets: WALLETS, store: s as unknown as VaultStore, client: client as never },
    global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t }) } },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, router, store: s, client, rows };
}

describe('where a change of owners stands', () => {
  const change = () => ({ startedAt: NOW, change: encodeOwnerChange({ actions: ['keep', 'keep', 'keep'], added: 1, threshold: 2 }), walletId: WALLET_ID });

  it('reads the record from the store, not the page\'s copy: progress written from Create shows', async () => {
    const stale = { ...record, ownerChange: change() };
    const stored = { ...record, ownerChange: { ...change(), setupId: 'a'.repeat(32) } };
    const { router } = await mountStatus(stale, { rows: [stored], setup: { state: 'open', accepted: 1 } });
    expect(q('[data-test="change-owners-stage"]')?.textContent).toContain('Waiting for co-owners: 1 of 2 joined.');
    await click('[data-test="change-owners-continue-create"]');
    await vi.waitFor(() => expect(router.currentRoute.value.query).toEqual({ successor: record.vaultId, change: stored.ownerChange.change, setup: 'a'.repeat(32) }));
  });

  it('links a saved new vault the setup names, when Create was left before it could', async () => {
    const rec = { ...record, ownerChange: { ...change(), setupId: 'a'.repeat(32) } };
    const { store: s } = await mountStatus(rec, { rows: [rec, successor], setup: { state: 'completed', accepted: 2, vaultId: successor.vaultId } });
    expect(s.update).toHaveBeenCalledWith(WALLET_ID, record.vaultId, { ownerChange: { ...rec.ownerChange, successorVaultId: successor.vaultId } });
    expect(q('[data-test="change-owners-stage"]')?.textContent).toContain('is ready');
  });

  it('says so when the setup cannot be read, and never starts a second draft from that', async () => {
    const rec = { ...record, ownerChange: { ...change(), setupId: 'a'.repeat(32) } };
    await mountStatus(rec, { getSetupFails: true });
    expect(q('[data-test="change-owners-stage"]')?.textContent).toContain('check the status of this change');
    expect(q('[data-test="change-owners-continue-create"]')).toBeNull();
    expect(q('[data-test="change-owners-stop"]')).not.toBeNull();
  });

  it('offers the move once the new vault is accepted here, its first spend named first', async () => {
    const rec = { ...record, ownerChange: { ...change(), successorVaultId: successor.vaultId } };
    await mountStatus(rec, { rows: [rec, successor] });
    expect(q('[data-test="change-owners-stage"]')?.textContent).toContain('is ready. Gero recommends a small test first');
    expect(q('[data-test="change-owners-move"]')?.getAttribute('href')).toBe(`/vaults/${record.vaultId}/settings?migrate=1&to=${successor.vaultId}`);
  });

  it('is gone once the move into the new vault started: the close-out notice takes over', async () => {
    const rec = { ...record, ownerChange: { ...change(), successorVaultId: successor.vaultId }, closeOut: { destination: 'addr_test1x', startedAt: NOW, toVaultId: successor.vaultId } };
    await mountStatus(rec, { rows: [rec, successor] });
    expect(q('[data-test="change-owners-status"]')).toBeNull();
  });

  it('says a close-out to anywhere else supersedes it, and still lets it be stopped', async () => {
    const rec = { ...record, ownerChange: change(), closeOut: { destination: 'addr_test1x', startedAt: NOW } };
    await mountStatus(rec);
    expect(q('[data-test="change-owners-stage"]')?.textContent).toContain('closed out or moved elsewhere');
    expect(q('[data-test="change-owners-stop"]')).not.toBeNull();
  });

  it('leaves the vault untouched and usable when stopped before the move: only the change is forgotten, its invitations cancelled', async () => {
    const rec: VaultRecord = { ...record, ownerChange: { ...change(), setupId: 'b'.repeat(32) } };
    const { wrapper, store: s, client, rows } = await mountStatus(rec, { setup: { state: 'open', accepted: 0 } });
    await click('[data-test="change-owners-stop"]');
    expect(client.cancelSetup).toHaveBeenCalledWith('b'.repeat(32));
    expect(s.update).toHaveBeenCalledWith(WALLET_ID, record.vaultId, { ownerChange: null });
    // Everything else is exactly the vault as it was: no close-out, the same scripts, owners and status.
    expect(rows[0]).toEqual(record);
    expect(wrapper.emitted('changed')?.[0]).toEqual([record]);
  });
});
