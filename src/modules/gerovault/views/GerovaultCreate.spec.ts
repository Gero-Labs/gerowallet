// The create screen, driven through its controls: who may open it, then template, cosigners,
// verify and save against the real vault store (fake IndexedDB). Test keys only; the background
// key request and the chain reader are stand-ins.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h, KeepAlive, reactive } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { multisigAccountPublicKey, type MultisigAccountPublicKey } from '@/shared/gerovault';
import { testAccounts } from '@/shared/gerovault/__fixtures__/manifest';
import { Blockchain, Network, WalletType } from '@/models/types';

const mocks = vi.hoisted(() => ({
  account: undefined as unknown,
  history: vi.fn(),
  request: vi.fn(),
  room: null as null | ((network: string, request?: unknown) => Promise<unknown>),
}));

vi.mock('@/stores/walletStore', async () => ({ walletStore: (await import('vue')).reactive({ loggedWallet: null as unknown }) }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/modules/gerovault/create/ownAccountKey', () => ({
  requestMultisigAccountKey: mocks.request,
  passKeyMultisigAccountKey: vi.fn(),
}));
vi.mock('@/modules/gerovault/chain/vaultChainReader', () => ({
  createVaultChainReader: () => ({ history: mocks.history }),
}));
// No vault on chain uses this wallet's keys (the scan itself: registrationScan.spec.ts).
vi.mock('@/modules/gerovault/chain/registrationScan', () => ({
  walletRegisteredKeyHashes: async () => new Set<string>(),
}));
// The registration dialog signs through the wallet's own signing path, covered by registrationTx.spec.ts.
// Invitations do not answer on this page (the key-by-paste flow is what is tested); the indexes
// they hold are this device's own records and are read all the same.
vi.mock('@/modules/gerovault/invites/inviteClient', async importOriginal => {
  const real = await importOriginal<typeof import('@/modules/gerovault/invites/inviteClient')>();
  return {
    ...real,
    inviteClient: {
      ...real.inviteClient,
      status: async () => { throw new real.InviteClientError('UNAVAILABLE'); },
      holds: async () => ({ held: [], released: [] }),
    },
  };
});
// The stage's vault count reads the real stores unless a test hands in its own answer.
vi.mock('@/modules/gerovault/release/stageVaultCount', async importOriginal => {
  const actual = await importOriginal<typeof import('@/modules/gerovault/release/stageVaultCount')>();
  return { ...actual, stageVaultRoom: (network: never, request?: never) => (mocks.room ? mocks.room(network, request) : actual.stageVaultRoom(network, request)) as never };
});
vi.mock('@/modules/gerovault/create/RegistrationDialog.vue', () => ({ default: { template: '<div data-test="registration-dialog" />' } }));
vi.mock('@/shared/components/AnimatedQRScanner.vue', () => ({ default: { template: '<div />' } }));

import { walletStore } from '@/stores/walletStore';
import { clearDbCache } from '@/db/wallet-db';
import { vaultStore } from '@/db/vaultStore';
import { ownVaultKeys, shareText } from '@/modules/gerovault/create/createVault';
import { OwnAccountKeyError } from '@/modules/gerovault/create/ownAccountKeyFlow';
import { testOwner, testVaultRecord } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { currentOwners, encodeOwnerChange } from '@/modules/gerovault/changeOwners/changeOwnersModel';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import GerovaultCreate from './GerovaultCreate.vue';

enableAutoUnmount(afterEach);

const WALLET_ID = 531200;
let accounts: MultisigAccountPublicKey[];
let texts: string[];

beforeAll(async () => {
  accounts = (await testAccounts()).map(a => multisigAccountPublicKey(a.toPublic().hex()));
  texts = await Promise.all(accounts.map(async (a, i) => shareText((await ownVaultKeys(a, { index: i + 1, reused: false })).encoded)));
});

beforeEach(() => {
  localStorage.clear();
  mocks.request.mockReset().mockImplementation(async (_walletId: number, password?: string) => {
    if (password !== 'right') throw new OwnAccountKeyError('wrong-password');
    return accounts[0];
  });
  mocks.history.mockReset().mockResolvedValue([]);
  (walletStore as unknown as { loggedWallet: unknown }).loggedWallet = reactive({
    id: WALLET_ID,
    chain: Blockchain.CARDANO,
    network: Network.PREPROD,
    type: WalletType.Normal,
    encryptionMethod: 'password',
  });
});

afterEach(async () => {
  clearDbCache(WALLET_ID);
  await Dexie.delete(`wallet-${WALLET_ID}`);
});

const $t = (key: string, values?: Record<string, unknown>): string => (values ? `${key} ${JSON.stringify(values)}` : key);

async function mountCreate(query: Record<string, string> = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/vaults', name: 'gerovault', component: { render: () => null } },
      { path: '/vaults/create', name: 'gerovaultCreate', component: GerovaultCreate },
      { path: '/vaults/:vaultId', name: 'gerovaultVault', component: { render: () => null } },
      { path: '/vaults/:vaultId/settings', name: 'gerovaultSettings', component: { render: () => null } },
    ],
  });
  await router.push({ path: '/vaults/create', query });
  await router.isReady();
  const wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
    global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t }) } },
  });
  await flushPromises();
  return { wrapper, router };
}

const byTest = (wrapper: VueWrapper, id: string) => wrapper.find(`[data-test="${id}"]`);

async function click(wrapper: VueWrapper, id: string): Promise<void> {
  await byTest(wrapper, id).trigger('click');
  await flushPromises();
}

async function unlock(wrapper: VueWrapper, password: string): Promise<void> {
  const calls = mocks.request.mock.calls.length;
  await type(wrapper, '[data-test="create-password"]', password);
  await click(wrapper, 'create-unlock');
  await vi.waitFor(() => expect(mocks.request.mock.calls.length).toBe(calls + 1));
  await flushPromises();
}

async function type(wrapper: VueWrapper, selector: string, value: string): Promise<void> {
  const field = wrapper.find(`${selector} input, ${selector} textarea`);
  await field.setValue(value);
  await flushPromises();
}

describe('who may create a vault here', () => {
  it.each([
    ['a mainnet wallet the staged release has not reached', { network: Network.MAINNET }, 'gerovault.create.unavailable.staged'],
    ['a preview wallet', { network: Network.PREVIEW }, 'gerovault.create.unavailable.network'],
    ['a watch wallet', { type: WalletType.Watch }, 'gerovault.create.unavailable.wallet'],
    // Listed (`vaultHardware.ts`), but a new Trezor key waits on its flag, off here (GV-107).
    ['a Trezor wallet before its flag', { type: WalletType.Trezor, encryptionMethod: undefined }, 'gerovault.create.unavailable.device'],
    ['an added account', { accountIndex: 1 }, 'gerovault.create.unavailable.wallet'],
  ])('refuses %s and says why', async (_name, overrides, key) => {
    Object.assign((walletStore as unknown as { loggedWallet: object }).loggedWallet, overrides);
    const { wrapper } = await mountCreate();
    expect(byTest(wrapper, 'create-unavailable').text()).toContain('gerovault.createUnavailable');
    expect(wrapper.text()).toContain(key);
    expect(byTest(wrapper, 'create-continue').exists()).toBe(false);
  });
});

describe('a Ledger wallet and its gero-sync flag', () => {
  it('opens Create when the flag arrives after the page did, and closes it again with the flag', async () => {
    const { featureFlagsStore } = await import('@/stores/featureFlagsStore');
    const flags = featureFlagsStore.state.flags as unknown as Record<string, unknown>;
    const before = flags['isVaultsLedgerEnabled'];
    try {
      flags['isVaultsLedgerEnabled'] = false;
      Object.assign((walletStore as unknown as { loggedWallet: object }).loggedWallet, { type: WalletType.Ledger, encryptionMethod: undefined });
      const { wrapper } = await mountCreate();
      expect(byTest(wrapper, 'create-unavailable').exists()).toBe(true);
      expect(wrapper.text()).toContain('gerovault.create.unavailable.device');

      // The flags load: the same page opens, without a reload.
      flags['isVaultsLedgerEnabled'] = true;
      await flushPromises();
      expect(byTest(wrapper, 'create-unavailable').exists()).toBe(false);
      expect(wrapper.text()).toContain('gerovault.create.template.title');

      flags['isVaultsLedgerEnabled'] = false;
      await flushPromises();
      expect(wrapper.text()).toContain('gerovault.create.unavailable.device');
    } finally {
      flags['isVaultsLedgerEnabled'] = before;
    }
  });
});

describe('creating a vault on mainnet (the limited release)', () => {
  it('opens for a mainnet wallet only while isVaultsMainnetEnabled is on', async () => {
    const { featureFlagsStore } = await import('@/stores/featureFlagsStore');
    const flag = vi.spyOn(featureFlagsStore, 'isVaultsMainnetEnabled');
    // Room in the stage's vault count: this test is about the flag.
    mocks.room = async () => ({ ok: true, max: 5, held: 0 });
    try {
      Object.assign((walletStore as unknown as { loggedWallet: object }).loggedWallet, { network: Network.MAINNET });
      flag.mockReturnValue(false);
      const closed = await mountCreate();
      expect(closed.wrapper.text()).toContain('gerovault.create.unavailable.staged');
      expect(closed.wrapper.text()).not.toContain('gerovault.create.unavailable.network');
      expect(byTest(closed.wrapper, 'create-continue').exists()).toBe(false);
      closed.wrapper.unmount();

      flag.mockReturnValue(true);
      const open = await mountCreate();
      expect(byTest(open.wrapper, 'create-unavailable').exists()).toBe(false);
      expect(open.wrapper.text()).toContain('gerovault.create.template.title');
      expect(byTest(open.wrapper, 'create-continue').exists()).toBe(true);
      // The limited release is said before anything is made: stage, cap per vault, vault count.
      expect(byTest(open.wrapper, 'create-release-limits').text()).toContain('gerovault.release.createNote');
      expect(byTest(open.wrapper, 'create-release-limits').text()).toContain('"count":5');
    } finally {
      mocks.room = null;
      flag.mockRestore();
    }
  });

  // The stage's vault count (GV-37), with the flag on and the count handed in.
  const FULL = { ok: false, reason: 'STAGE_FULL', stage: 0, max: 5, held: 5 };
  const ROOM = { ok: true, max: 5, held: 4 };
  async function onMainnet(room: (network: string, request?: unknown) => Promise<unknown>, run: () => Promise<void>): Promise<void> {
    const { featureFlagsStore } = await import('@/stores/featureFlagsStore');
    const flag = vi.spyOn(featureFlagsStore, 'isVaultsMainnetEnabled').mockReturnValue(true);
    mocks.room = room;
    try {
      Object.assign((walletStore as unknown as { loggedWallet: object }).loggedWallet, { network: Network.MAINNET });
      await run();
    } finally {
      mocks.room = null;
      flag.mockRestore();
    }
  }

  it('closes when this device already takes part in the vault count of the stage (GV-37)', async () => {
    const room = vi.fn(async () => FULL);
    await onMainnet(room, async () => {
      const { wrapper } = await mountCreate();
      expect(room).toHaveBeenCalledWith('mainnet', { adding: [] });
      expect(byTest(wrapper, 'create-unavailable').text()).toContain('gerovault.release.countFull');
      expect(byTest(wrapper, 'create-continue').exists()).toBe(false);
    });
  });

  it('frees no place for a renewal link alone: only a renewal this wallet holds (review finding 3)', async () => {
    const room = vi.fn(async () => FULL);
    await onMainnet(room, async () => {
      // An accepted vault of nobody here: the link is only shaped right.
      const { wrapper } = await mountCreate({ renew: 'ab'.repeat(32) });
      await flushPromises();
      for (const call of room.mock.calls as unknown as [string, { replacing?: string }][]) expect(call[1].replacing).toBeUndefined();
      expect(byTest(wrapper, 'create-unavailable').text()).toContain('gerovault.release.countFull');
    });
  });

  it('stays closed while the count is being read', async () => {
    await onMainnet(() => new Promise(() => undefined), async () => {
      const { wrapper } = await mountCreate();
      expect(byTest(wrapper, 'create-stage-loading').exists()).toBe(true);
      expect(byTest(wrapper, 'create-continue').exists()).toBe(false);
    });
  });

  it('counts again when the keys are unlocked, and starts nothing once the count is full (review finding 1)', async () => {
    const room = vi.fn(async () => ROOM).mockResolvedValueOnce(ROOM).mockResolvedValue(FULL);
    await onMainnet(room, async () => {
      const { wrapper } = await mountCreate();
      await click(wrapper, 'create-continue');
      await type(wrapper, '[data-test="create-password"]', 'right');
      await click(wrapper, 'create-unlock');
      await vi.waitFor(() => expect(wrapper.text()).toContain('gerovault.release.countFull'));
      expect(mocks.request).not.toHaveBeenCalled();
    });
  });

  it('counts again each time the kept-alive page is shown', async () => {
    const room = vi.fn(async () => ROOM);
    await onMainnet(room, async () => {
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/vaults', name: 'gerovault', component: { render: () => null } },
          { path: '/vaults/create', name: 'gerovaultCreate', component: GerovaultCreate },
        ],
      });
      await router.push('/vaults/create');
      await router.isReady();
      const Shell = defineComponent({
        render: () => h(RouterView, null, { default: ({ Component }: { Component: unknown }) => h(KeepAlive, null, [Component ? h(Component as never) : null]) }),
      });
      mount(Shell, { global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t }) } } });
      await flushPromises();
      const opened = room.mock.calls.length;
      await router.push('/vaults');
      await flushPromises();
      await router.push('/vaults/create');
      await flushPromises();
      expect(room.mock.calls.length).toBeGreaterThan(opened);
    });
  });

  it('says nothing about the limited release on preprod', async () => {
    const { wrapper } = await mountCreate();
    expect(byTest(wrapper, 'create-release-limits').exists()).toBe(false);
    expect(byTest(wrapper, 'create-continue').exists()).toBe(true);
  });
});

describe('creating a vault', () => {
  async function toCosigners() {
    const mounted = await mountCreate();
    const { wrapper } = mounted;
    expect(wrapper.text()).toContain('gerovault.create.template.title');
    await click(wrapper, 'create-continue');
    expect(byTest(wrapper, 'create-own').exists()).toBe(true);
    return mounted;
  }

  async function fillCosigners(wrapper: VueWrapper): Promise<void> {
    await unlock(wrapper, 'right');
    await vi.waitFor(() => expect(byTest(wrapper, 'create-own-keys').text()).toBe(texts[0]));
    for (const [n, label, keys] of [[2, 'Dana', texts[1]], [3, 'Yuval', texts[2]]] as const) {
      await type(wrapper, `[data-test="create-cosigner-${n}"] [data-test="create-cosigner-label"]`, label);
      await type(wrapper, `[data-test="create-cosigner-${n}"] [data-test="create-cosigner-keys"]`, keys);
    }
    await vi.waitFor(() => expect(wrapper.findAll('[data-test="create-cosigner-ready"]')).toHaveLength(2));
  }

  it('asks for the acknowledgement before an all-owners vault', async () => {
    const { wrapper } = await mountCreate();
    await byTest(wrapper, 'create-threshold').get('[data-test="count-increase"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('gerovault.create.template.allOwnersWarning');
    expect(byTest(wrapper, 'create-continue').attributes('disabled')).toBeDefined();
    await byTest(wrapper, 'create-acknowledge').find('input').setValue(true);
    await flushPromises();
    expect(byTest(wrapper, 'create-continue').attributes('disabled')).toBeUndefined();
  });

  it('says when the password is wrong, and shows the keys to share once it is right', async () => {
    const { wrapper } = await toCosigners();
    await unlock(wrapper, 'wrong');
    await vi.waitFor(() => expect(wrapper.text()).toContain('gerovault.create.own.problem.wrongPassword'));
    expect(mocks.request).toHaveBeenCalledWith(WALLET_ID, 'wrong');
    await unlock(wrapper, 'right');
    await vi.waitFor(() => expect(byTest(wrapper, 'create-own-keys').text()).toBe(texts[0]));
  });

  it('flags a cosigner who sent this wallet\'s own keys and keeps Continue off', async () => {
    const { wrapper } = await toCosigners();
    await unlock(wrapper, 'right');
    await vi.waitFor(() => expect(byTest(wrapper, 'create-own-keys').exists()).toBe(true));
    await type(wrapper, '[data-test="create-cosigner-2"] [data-test="create-cosigner-label"]', 'Me');
    await type(wrapper, '[data-test="create-cosigner-2"] [data-test="create-cosigner-keys"]', texts[0]);
    await vi.waitFor(() => expect(wrapper.text()).toContain('gerovault.create.cosigner.problem.sameAsYours'));
    expect(byTest(wrapper, 'create-continue').attributes('disabled')).toBeDefined();
  });

  it('verifies, warns while not everyone is verified, saves, and shows the technical layer on demand', async () => {
    mocks.history.mockResolvedValue([{ txHash: 'ab'.repeat(32), blockHeight: 1, blockTime: 1 }]);
    const { wrapper } = await toCosigners();
    await fillCosigners(wrapper);
    await click(wrapper, 'create-continue');

    // The check of the first cosigner is open by itself: the eight groups are shown once, in it.
    const check = byTest(wrapper, 'verify-together-initiator');
    const groups = check.findAll('.g-num').map(group => group.text());
    expect(groups).toHaveLength(8);
    for (const group of groups) expect(group).toMatch(/^[0-9]{5}$/);
    expect(byTest(wrapper, 'create-verify-number').exists()).toBe(false);
    expect(wrapper.text()).toContain('gerovault.invite.verify.notRecoveryWords');
    expect(byTest(wrapper, 'create-verify-qr').exists()).toBe(true);
    await vi.waitFor(() => expect(byTest(wrapper, 'create-address-used').exists()).toBe(true));

    // Closed, it stays closed until opened again from the cosigner's row.
    await click(wrapper, 'create-number-close');
    expect(byTest(wrapper, 'verify-together-initiator').exists()).toBe(false);
    await click(wrapper, 'create-number-match');

    // Dana read the same number: read in turns, this side ticks groups 5 to 8, then confirms.
    expect(byTest(wrapper, 'create-number-yes').attributes('disabled')).toBeDefined();
    for (const n of [5, 6, 7, 8]) await click(wrapper, `verify-tick-${n}`);
    await click(wrapper, 'create-number-yes');
    expect(wrapper.text()).toContain('gerovault.create.holders.state.byNumber');
    expect(wrapper.text()).toContain('gerovault.create.holders.progress {"verified":1,"total":2}');
    // Not everyone is verified: a warning, and Save is still offered (anyone can fund a vault).
    expect(wrapper.text()).toContain('gerovault.create.funding.closed');
    expect(byTest(wrapper, 'create-funding-save').exists()).toBe(true);

    // The technical layer: the full vault id and the scripts.
    expect(byTest(wrapper, 'create-vault-details').exists()).toBe(false);
    await wrapper.get('[role="switch"]').trigger('click');
    expect(byTest(wrapper, 'create-vault-details').exists()).toBe(true);

    await click(wrapper, 'create-save');
    await vi.waitFor(() => expect(byTest(wrapper, 'create-saved').exists()).toBe(true));
    const [stored] = await vaultStore.list(WALLET_ID);
    expect(stored).toMatchObject({ status: 'accepted', ownIndex: 1, origin: 'created' });
    expect(stored.verifications.map(r => r.method)).toEqual(['number']);
    expect(byTest(wrapper, 'create-open').attributes('href')).toContain(stored.vaultId);
    expect(byTest(wrapper, 'create-back').attributes('disabled')).toBeDefined();

    await click(wrapper, 'create-register');
    expect(byTest(wrapper, 'registration-dialog').exists()).toBe(true);
  });
});

describe('the new vault of a change of owners (GV-110)', () => {
  /** A 2-of-3 vault this wallet holds, stored, with one co-owner's key to be replaced. */
  async function storeOld(withChange: boolean): Promise<{ old: VaultRecord; change: string }> {
    const people = await Promise.all([5, 6, 7].map(i => testOwner(i)));
    const record = await testVaultRecord(people, 2, 0, { name: 'Family' });
    await vaultStore.addCandidate(WALLET_ID, {
      vaultId: record.vaultId,
      network: 'preprod',
      origin: 'created',
      name: 'Family',
      paymentScriptCbor: record.paymentScriptCbor,
      stakeScriptCbor: record.stakeScriptCbor,
      participants: people.map((p, i) => ({ role: 'owner' as const, vaultKeys: p.keys, label: `Owner ${i + 1}`, ...(i === 0 ? { self: true } : {}) })),
      ownIndex: people[0].index,
    });
    await vaultStore.accept(WALLET_ID, record.vaultId);
    const change = encodeOwnerChange({ actions: currentOwners(record)!.map(o => (o.label === 'Owner 3' ? 'replace' : 'keep')), added: 0, threshold: 2 });
    const old = withChange
      ? await vaultStore.update(WALLET_ID, record.vaultId, { ownerChange: { startedAt: 1, change, walletId: WALLET_ID } })
      : (await vaultStore.get(WALLET_ID, record.vaultId))!;
    return { old, change };
  }

  it('starts nothing from a link alone: the change must be the one stored on the old vault', async () => {
    const { old, change } = await storeOld(false);
    const { wrapper } = await mountCreate({ successor: old.vaultId, change });
    await flushPromises();
    expect(byTest(wrapper, 'create-successor').exists()).toBe(false);
  });

  it('claims the old vault for the count as the change stored on it, by its start time (review 3, finding 2)', async () => {
    const { old, change } = await storeOld(true);
    const room = vi.fn(async () => ({ ok: true, max: 5, held: 4 }));
    mocks.room = room;
    try {
      const { wrapper } = await mountCreate({ successor: old.vaultId, change });
      await vi.waitFor(() => expect(byTest(wrapper, 'create-successor').exists()).toBe(true));
      await vi.waitFor(() => expect(room).toHaveBeenCalledWith('preprod', { adding: [], replacing: { kind: 'ownerChange', walletId: WALLET_ID, vaultId: old.vaultId, startedAt: 1 } }));
    } finally {
      mocks.room = null;
    }
  });

  it('links a setup reopened by "Continue setup", whose link names only the setup, to its change', async () => {
    const { old } = await storeOld(true);
    const setupId = 'e'.repeat(32);
    await vaultStore.update(WALLET_ID, old.vaultId, { ownerChange: { ...old.ownerChange!, setupId } });
    const { wrapper } = await mountCreate({ setup: setupId });
    await vi.waitFor(() => expect(byTest(wrapper, 'create-successor').exists()).toBe(true));
    // Another setup's link names no change.
    wrapper.unmount();
    const other = await mountCreate({ setup: 'f'.repeat(32) });
    await flushPromises();
    expect(byTest(other.wrapper, 'create-successor').exists()).toBe(false);
  });

  it('prefills the changed owners, then names the saved vault on the old one and offers the move', async () => {
    const { old, change } = await storeOld(true);
    const { wrapper } = await mountCreate({ successor: old.vaultId, change });
    await vi.waitFor(() => expect(byTest(wrapper, 'create-successor').exists()).toBe(true));
    expect(byTest(wrapper, 'create-successor').text()).toContain('gerovault.changeOwners.create.replaced');
    await click(wrapper, 'create-continue');
    await unlock(wrapper, 'right');
    const labels = wrapper.findAll('[data-test="create-cosigner-label"] input').map(i => (i.element as HTMLInputElement).value).sort();
    expect(labels).toEqual(['Owner 2', 'Owner 3']);
    for (const [n, keys] of [[2, texts[1]], [3, texts[2]]] as const) {
      await type(wrapper, `[data-test="create-cosigner-${n}"] [data-test="create-cosigner-keys"]`, keys);
    }
    await vi.waitFor(() => expect(wrapper.findAll('[data-test="create-cosigner-ready"]')).toHaveLength(2));
    await click(wrapper, 'create-continue');
    await click(wrapper, 'create-save');
    await vi.waitFor(() => expect(byTest(wrapper, 'create-successor-move').exists()).toBe(true));
    const saved = (await vaultStore.list(WALLET_ID)).find(v => v.vaultId !== old.vaultId)!;
    await vi.waitFor(async () => expect((await vaultStore.get(WALLET_ID, old.vaultId))?.ownerChange?.successorVaultId).toBe(saved.vaultId));
    // The old vault is otherwise as it was: no close-out until its owners propose the move.
    expect((await vaultStore.get(WALLET_ID, old.vaultId))?.closeOut).toBeUndefined();
    expect(byTest(wrapper, 'create-successor-move-button').attributes('href')).toBe(`/vaults/${old.vaultId}/settings?migrate=1&to=${saved.vaultId}`);
  });
});
