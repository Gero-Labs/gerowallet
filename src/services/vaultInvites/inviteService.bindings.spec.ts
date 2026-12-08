// GV-22: device bindings and the setup state, both sides, through a fake gero-sync and the real
// vault store. A two-owner vault finishes in one round (the binding rides in the ACCEPT), a vault
// with three owners needs each cosigner's one approval, sending survives a failed PUT, a lost 202
// and a worker restart, and deposits open only with every binding and every cosigner verified.
// Test keys only.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Bip32PrivateKey, ready } from '@cardano-sdk/crypto';
import { blake2b } from '@noble/hashes/blake2.js';
import { bytesToHex } from '@/shared/gerovault/cbor';
import {
  decodeManifest,
  deriveRoleKeys,
  deriveVaultPublicKeys,
  encodeManifest,
  manifestScripts,
  multisigAccountPublicKey,
  newManifest,
  numberVerification,
  vaultKeyHashes,
  type CosignerVerification,
} from '@/shared/gerovault';
import { testAccounts } from '@/shared/gerovault/__fixtures__/manifest';
import { clearDbCache } from '@/db/wallet-db';
import { vaultStore } from '@/db/vaultStore';
import { Blockchain, Network, WalletType, type Wallet } from '@/models/types';
import { OwnAccountKeyError } from '@/modules/gerovault/create/ownAccountKeyFlow';
import { LedgerVaultError } from '@/modules/gerovault/ledger/ledgerVaultRules';
import { KeystoneVaultError, type KeystoneVaultErrorCode } from '@/modules/gerovault/keystone/keystoneVaultRules';
import { TrezorVaultError, type TrezorVaultErrorCode } from '@/modules/gerovault/trezor/trezorVaultRules';
import { FakeSync, FakeSyncError } from './__fixtures__/fakeSync';
import { createInviteApi } from './inviteApi';
import { cip8AttestationOf, type VaultIndexChooser, type VaultKeyMaterial } from './inviteKeys';
import { ACK_PREFIX, VAULT_DEVICE_KEY, createInviteRecords, memoryInviteKv, type StoredSetup } from './inviteRecords';
import { stakeAddressOf } from '@/modules/gerovault/invites/blockedDisplay';
import { setupManifest } from './bindingFlow';
import { createInviteService, type InviteService, type SetupViewModel } from './inviteService';

const NETWORK = 'cardano-preprod';
const fixed = (label: string, n = 32) => blake2b(new TextEncoder().encode(`binding spec|${label}`), { dkLen: n });
const credentialOf = (label: string) => bytesToHex(fixed(`stake ${label}`, 28));

let accounts: Bip32PrivateKey[];
beforeAll(async () => {
  await ready();
  accounts = await testAccounts();
});

/** Wallet id -> test account: Adam starts the vault, Dana and Yuval join. */
const ADAM = 642201;
const DANA = 642202;
const YUVAL = 642203;
const ACCOUNT_OF: Record<number, number> = { [ADAM]: 0, [DANA]: 1, [YUVAL]: 2 };
const NAMES: Record<number, string> = { [ADAM]: 'Adam', [DANA]: 'Dana', [YUVAL]: 'Yuval' };

async function material(walletId: number, chooseOrIndex: number | VaultIndexChooser): Promise<VaultKeyMaterial> {
  const account = accounts[ACCOUNT_OF[walletId]];
  const accountKey = multisigAccountPublicKey(account.toPublic().hex());
  // The service hands over a chooser for a new index, as the worker's `openVaultKey` takes it.
  const index = typeof chooseOrIndex === 'function' ? await chooseOrIndex(accountKey) : chooseOrIndex;
  const keys = await deriveVaultPublicKeys(await deriveRoleKeys(accountKey), index);
  const credential = (await vaultKeyHashes(keys)).payment;
  const signer = account.derive([0, index]).toRawKey();
  let wiped = false;
  return {
    index,
    accountKey: account.toPublic().hex(),
    payment: keys.payment,
    stake: keys.stake,
    credential,
    attest: async subject => {
      if (wiped) throw new OwnAccountKeyError('locked');
      return cip8AttestationOf(signer, credential, subject);
    },
    // The DRep key (GV-93) is not used by invitations.
    drepKey: '00'.repeat(32),
    proveDRepKey: async () => ({ v: 1, possession: '00'.repeat(64) }),
    wipe: () => { wiped = true; },
  };
}

interface Device {
  name: string;
  walletId: number;
  service: InviteService;
  kv: ReturnType<typeof memoryInviteKv>;
  /** A new service over the same private store and gero-sync: a worker restart (keys closed). */
  restart(): void;
}

let clock = 1_790_000_000_000;
let sync: FakeSync;
let seed = 0;

function device(walletId: number, more: readonly number[] = [], wrap: (m: VaultKeyMaterial) => VaultKeyMaterial = m => m): Device {
  const name = NAMES[walletId].toLowerCase();
  const kv = memoryInviteKv();
  const records = createInviteRecords(kv);
  const wallets: Record<number, Wallet> = Object.fromEntries([walletId, ...more].map(id => [
    id,
    { id, name: NAMES[id], chain: Blockchain.CARDANO, network: Network.PREPROD, type: WalletType.Normal, encryptionMethod: 'password' } as Wallet,
  ]));
  // Every wallet of the profile is linked to the one device.
  sync.device(name, { links: [walletId, ...more].map(id => `${NETWORK}|${credentialOf(NAMES[id])}`) });
  const build = (): InviteService => createInviteService({
    api: createInviteApi(sync.transport(name, async () => (await records.deviceKey())?.publicKey ?? null)),
    records,
    newVaultKeyOpen: async type => deviceGate.open(type),
    keys: {
      open: async (id, auth, index) => {
        if (auth.password !== 'right') throw new OwnAccountKeyError('wrong-password');
        return wrap(await material(id, index));
      },
    },
    wallets: {
      all: async () => wallets,
      stakeCredential: w => credentialOf(w.name),
      backedUp: async () => true,
      contactCredentials: async () => new Set<string>(),
    },
    vaultIndexes: id => vaultStore.indexes(id),
    keyGroup: async () => [],
    registeredKeyHashes: async () => new Set<string>(),
    vaults: vaultStore,
    resolveHandle: async () => null,
    random: n => fixed(`${name} random ${++seed}`, n),
    now: () => clock,
    onDeviceKeyCreated: () => { void records.deviceKey().then(k => sync.device(name, { inviteKey: k?.publicKey })); },
  });
  const d: Device = { name, walletId, kv, service: build(), restart: () => { d.service = build(); } };
  return d;
}

const RIGHT = { password: 'right' };

/** The vault hardware flag gate the services ask (vaultHardware.ts); open unless a test closes it. */
const deviceGate = { asked: [] as (string | undefined)[], closed: false, open(type: string | undefined): boolean { this.asked.push(type); return !this.closed; } };

beforeEach(() => {
  deviceGate.asked = [];
  deviceGate.closed = false;
  clock += 60_000;
  sync = new FakeSync(() => clock);
});

afterEach(async () => {
  for (const id of [ADAM, DANA, YUVAL]) {
    clearDbCache(id);
    await Dexie.delete(`wallet-${id}`);
  }
});

async function start(adam: Device, owners: number, threshold = 2): Promise<SetupViewModel> {
  return (await adam.service.startSetup({ walletId: ADAM, auth: RIGHT, name: 'Ops petty cash', owners, threshold })).setup;
}

/** Invites `who` into slot `n` by name; they open their mailbox and accept. */
async function joinByName(adam: Device, who: Device, setupId: string, n: number): Promise<void> {
  await who.service.status();
  await adam.service.invite({ setupId, n, stakeCredential: credentialOf(NAMES[who.walletId]) });
  const { invites } = await who.service.refreshInvites();
  await who.service.accept({ ref: invites.find(i => i.setupId === setupId)!.ref, walletId: who.walletId, auth: RIGHT });
}

/** What the Create page does on Save: the vault record from the manifest, then `completeSetup`. */
async function saveInitiatorVault(adam: Device, setup: SetupViewModel, verifications: readonly CosignerVerification[] = []): Promise<string> {
  const view = await adam.service.getSetup({ setupId: setup.setupId });
  const stored = await createInviteRecords(adam.kv).setup(setup.setupId) as StoredSetup;
  const decoded = decodeManifest(stored.relay!.manifest);
  if (!decoded.ok) throw new Error('fixture: the relay manifest does not decode');
  const m = decoded.manifest;
  await vaultStore.addCandidate(ADAM, {
    vaultId: m.vaultId,
    network: 'preprod',
    origin: 'created',
    name: 'Ops petty cash',
    paymentScriptCbor: m.paymentScript,
    stakeScriptCbor: m.stakeScript,
    participants: m.roles.owners.map(e => ({ role: 'owner' as const, vaultKeys: e.vaultKeys, ...(e.vaultKeys.payment === view.ownPayment ? { self: true } : {}) })),
    ownIndex: view.ownIndex,
    // The page's own first manifest: the same vault, no device bindings yet.
    manifest: encodeManifest(newManifest({ vault: manifestScripts(m), network: 'preprod', owners: m.roles.owners.map(e => ({ vaultKeys: e.vaultKeys })), revisedAt: 1 })),
  });
  await vaultStore.accept(ADAM, m.vaultId, { verifications });
  await adam.service.completeSetup({ setupId: setup.setupId, vaultId: m.vaultId });
  return m.vaultId;
}

/** A number record for every other owner of a stored vault, as the verify screens write them. */
async function verifyEveryone(walletId: number, vaultId: string): Promise<void> {
  const record = (await vaultStore.get(walletId, vaultId))!;
  const decoded = decodeManifest(record.manifest!.cbor);
  if (!decoded.ok) throw new Error('fixture: the stored manifest does not decode');
  const verifications = record.participants.filter(p => !p.self).map(p => numberVerification(decoded.manifest, p.credential as CosignerVerification['credential'], Math.floor(clock / 1000)));
  await vaultStore.update(walletId, vaultId, { verifications });
}

const bound = (cbor: string): number[] => {
  const decoded = decodeManifest(cbor);
  return decoded.ok ? decoded.manifest.roles.owners.map(e => e.devices.length) : [];
};

describe('the vault device key (D1)', () => {
  it('is made once, kept in the private store only, and named in every ACCEPT of the device', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    const setup = await start(adam, 2);
    await joinByName(adam, dana, setup.setupId, 0);
    const key = dana.kv.map.get(VAULT_DEVICE_KEY) as { secret: string; publicKey: string };
    expect(key.secret).toMatch(/^[0-9a-f]{64}$/);
    const after = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(after.slots[0].status).toBe('accepted');
    const stored = await createInviteRecords(adam.kv).setup(setup.setupId) as StoredSetup;
    expect(stored.slots[0].accept?.device?.ed25519Pub).toBe(key.publicKey);
    // The invite key (X25519) is another key: a notify reset or an invite re-key never re-keys the vault device.
    expect(stored.slots[0].accept?.device?.x25519Pub).not.toBe(key.publicKey);
    // No page view carries the secret.
    expect(JSON.stringify(after)).not.toContain(key.secret);
    expect(JSON.stringify((await dana.service.refreshInvites()).invites)).not.toContain(key.secret);
  });
});

describe('a closed vault hardware flag (isVaults<Device>Enabled)', () => {
  const codeOf = async (work: Promise<unknown>) => work.then(() => 'none', (e: unknown) => (e as { code?: string }).code);

  it('refuses a new vault key at Create, Join and Link this device, asking with the wallet\'s type', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    const setup = await start(adam, 2);
    expect(deviceGate.asked).toEqual(['Normal']);
    await dana.service.status();
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    const { invites } = await dana.service.refreshInvites();

    deviceGate.closed = true;
    expect(await codeOf(adam.service.startSetup({ walletId: ADAM, auth: RIGHT, name: 'Another', owners: 2, threshold: 2 }))).toBe('DEVICE_NOT_OPEN');
    expect(await codeOf(dana.service.accept({ ref: invites[0].ref, walletId: DANA, auth: RIGHT }))).toBe('DEVICE_NOT_OPEN');
    expect(await codeOf(adam.service.unlockSetup({ setupId: setup.setupId, auth: RIGHT }))).toBe('DEVICE_NOT_OPEN');
    expect(sync.setups.get(setup.setupId)!.responses).toHaveLength(0);

    // Open again, the same invitation goes through: nothing was used up.
    deviceGate.closed = false;
    await dana.service.accept({ ref: invites[0].ref, walletId: DANA, auth: RIGHT });
    expect(sync.setups.get(setup.setupId)!.responses).toHaveLength(1);
  });
});

describe('a vault key held on a Ledger: the own binding only from a click (GV-105)', () => {
  /** A device-held key (`live` set) that counts its binding requests and refuses the first `refusals`. */
  function ledgerKey(refusals = 0) {
    const asked = { bindings: 0 };
    const wrap = (m: VaultKeyMaterial): VaultKeyMaterial => ({
      ...m,
      live: () => true,
      attest: async subject => {
        if (subject.kind === 'binding' && ++asked.bindings <= refusals) throw new LedgerVaultError('LEDGER_REJECTED');
        return m.attest(subject);
      },
    });
    return { asked, wrap };
  }

  it('never asks the device from a poll; the next click does', async () => {
    const ledger = ledgerKey();
    const adam = device(ADAM, [], ledger.wrap);
    const dana = device(DANA);
    const setup = await start(adam, 2);
    await joinByName(adam, dana, setup.setupId, 0);

    // Every cosigner joined: a software key would make its binding here. The Ledger is not asked;
    // its key closes, so the page offers "Continue with Ledger" (signerReady false).
    const polled = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(polled.slots[0].status).toBe('accepted');
    expect(polled.relay).toMatchObject({ status: 'locked' });
    expect(polled.signerReady).toBe(false);
    await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(ledger.asked.bindings).toBe(0);
    expect(sync.calls.filter(c => c.method === 'PUT' && /\/state\//.test(c.path))).toHaveLength(0);

    // "Continue with Ledger": one request, and the final state goes out.
    const { setup: clicked } = await adam.service.unlockSetup({ setupId: setup.setupId, auth: RIGHT });
    expect(ledger.asked.bindings).toBe(1);
    expect(clicked.relay).toMatchObject({ status: 'final', unsent: [] });
  });

  it('asks once when the owner declines on the device, says so, and closes the key so nothing asks again', async () => {
    const ledger = ledgerKey(1);
    const adam = device(ADAM, [], ledger.wrap);
    const dana = device(DANA);
    const setup = await start(adam, 2);
    await joinByName(adam, dana, setup.setupId, 0);
    await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(ledger.asked.bindings).toBe(0);

    const refused = await adam.service.unlockSetup({ setupId: setup.setupId, auth: RIGHT }).catch((e: unknown) => e);
    expect((refused as LedgerVaultError).code).toBe('LEDGER_REJECTED');
    expect(ledger.asked.bindings).toBe(1);
    // The key is forgotten: the page offers the Ledger again, and the poll does not ask it.
    const after = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(after.signerReady).toBe(false);
    expect(after.relay).toMatchObject({ status: 'locked' });
    expect(ledger.asked.bindings).toBe(1);

    // The owner tries again and approves.
    const { setup: again } = await adam.service.unlockSetup({ setupId: setup.setupId, auth: RIGHT });
    expect(ledger.asked.bindings).toBe(2);
    expect(again.relay).toMatchObject({ status: 'final' });
  });

  it('keeps polls and push lookups answering while the owner sits on the device screen', async () => {
    let approve = () => undefined as void;
    const onScreen = new Promise<void>(resolve => { approve = resolve; });
    const asked = { bindings: 0 };
    const adam = device(ADAM, [], m => ({
      ...m,
      live: () => true,
      attest: async subject => {
        if (subject.kind === 'binding') {
          asked.bindings++;
          await onScreen;
        }
        return m.attest(subject);
      },
    }));
    const dana = device(DANA);
    const setup = await start(adam, 2);
    await joinByName(adam, dana, setup.setupId, 0);
    await adam.service.refreshSetup({ setupId: setup.setupId });

    // "Continue with Ledger": the device asks, and the owner has not answered yet.
    const clicked = adam.service.unlockSetup({ setupId: setup.setupId, auth: RIGHT });
    // A lookup asked in the same moment, queued before or after the click's own step, returns too.
    const early = adam.service.refreshSetup({ setupId: setup.setupId });
    await vi.waitFor(() => expect(asked.bindings).toBe(1));
    expect((await early).setupId).toBe(setup.setupId);

    // A poll, another tab and a push lookup answer from what is stored instead of waiting.
    const polled = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(polled.relay).toMatchObject({ status: 'locked' });
    expect((await adam.service.refreshInvites()).invites).toEqual([]);
    expect(await adam.service.forPush('vault_response', setup.setupId)).toBeNull();

    // The owner approves on the device: the binding goes out.
    approve();
    const { setup: done } = await clicked;
    expect(done.relay).toMatchObject({ status: 'final', unsent: [] });
    expect((await adam.service.refreshSetup({ setupId: setup.setupId })).relay).toMatchObject({ status: 'final' });
  });
});

describe('a vault key held on a Keystone: a refusal at the binding is a device failure (GV-108)', () => {
  /** A device-held key (`live` set) whose binding requests fail with `codes`, one per request, then sign. */
  function keystoneKey(codes: KeystoneVaultErrorCode[]) {
    const asked = { bindings: 0 };
    const wrap = (m: VaultKeyMaterial): VaultKeyMaterial => ({
      ...m,
      live: () => true,
      attest: async subject => {
        if (subject.kind === 'binding') {
          const code = codes[asked.bindings++];
          if (code) throw new KeystoneVaultError(code);
        }
        return m.attest(subject);
      },
    });
    return { asked, wrap };
  }

  it.each<KeystoneVaultErrorCode>(['KEYSTONE_CANCELLED', 'KEYSTONE_WRONG_KEY', 'KEYSTONE_BAD_SIGNATURE'])(
    'throws %s to the click and forgets the key, so the page offers the Keystone again',
    async code => {
      const keystone = keystoneKey([code]);
      const adam = device(ADAM, [], keystone.wrap);
      const dana = device(DANA);
      const setup = await start(adam, 2);
      await joinByName(adam, dana, setup.setupId, 0);
      // The poll learns that Dana joined and does not ask the device.
      await adam.service.refreshSetup({ setupId: setup.setupId });
      expect(keystone.asked.bindings).toBe(0);

      const refused = await adam.service.unlockSetup({ setupId: setup.setupId, auth: RIGHT }).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(KeystoneVaultError);
      expect((refused as KeystoneVaultError).code).toBe(code);
      expect(keystone.asked.bindings).toBe(1);
      // Forgotten: the poll does not ask again, and the page shows "Continue with Keystone".
      const after = await adam.service.refreshSetup({ setupId: setup.setupId });
      expect(after.signerReady).toBe(false);
      expect(after.relay).toMatchObject({ status: 'locked' });
      expect(keystone.asked.bindings).toBe(1);

      const { setup: again } = await adam.service.unlockSetup({ setupId: setup.setupId, auth: RIGHT });
      expect(keystone.asked.bindings).toBe(2);
      expect(again.relay).toMatchObject({ status: 'final' });
    },
  );
});

describe('a vault key held on a Trezor: a refusal on the device reaches the page (GV-107)', () => {
  /** A Trezor-held key that fails its first binding request with `code`, then signs. */
  function trezorKey(code: TrezorVaultErrorCode) {
    const asked = { bindings: 0 };
    const wrap = (m: VaultKeyMaterial): VaultKeyMaterial => ({
      ...m,
      live: () => true,
      attest: async subject => {
        if (subject.kind === 'binding' && ++asked.bindings === 1) throw new TrezorVaultError(code);
        return m.attest(subject);
      },
    });
    return { asked, wrap };
  }

  for (const code of ['TREZOR_REJECTED', 'TREZOR_UNREACHABLE'] as const) {
    it(`three owners, ${code} on the binding: the click fails with that code, the key closes, nothing is sent`, async () => {
      const trezor = trezorKey(code);
      const adam = device(ADAM, [], trezor.wrap);
      const dana = device(DANA);
      const yuval = device(YUVAL);
      const setup = await start(adam, 3);
      await joinByName(adam, dana, setup.setupId, 0);
      await joinByName(adam, yuval, setup.setupId, 1);
      await adam.service.refreshSetup({ setupId: setup.setupId });
      expect(trezor.asked.bindings).toBe(0);

      // Before the fix the refusal was logged and the page got a success with no progress.
      const refused = await adam.service.unlockSetup({ setupId: setup.setupId, auth: RIGHT }).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(TrezorVaultError);
      expect((refused as TrezorVaultError).code).toBe(code);
      expect(sync.calls.filter(c => c.method === 'PUT' && /\/state\//.test(c.path))).toHaveLength(0);
      const after = await adam.service.refreshSetup({ setupId: setup.setupId });
      expect(after.signerReady).toBe(false);
      expect(trezor.asked.bindings).toBe(1);

      // The owner tries again and approves: the round starts.
      const { setup: again } = await adam.service.unlockSetup({ setupId: setup.setupId, auth: RIGHT });
      expect(trezor.asked.bindings).toBe(2);
      expect(again.relay).toMatchObject({ status: 'bindings' });
    });
  }
});

describe('an invitation from a co-owner of a vault held here (GV-110)', () => {
  it('names that vault as the one it may succeed, decided on the device; anyone else sees an ordinary invitation', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    const yuval = device(YUVAL);
    const first = await start(adam, 2);
    await joinByName(adam, dana, first.setupId, 0);
    const done = await adam.service.refreshSetup({ setupId: first.setupId });
    await dana.service.refreshInvites();
    const oldVault = await saveInitiatorVault(adam, first);
    expect((await vaultStore.get(DANA, oldVault))?.status).toBe('accepted');
    expect(done.relay?.vaultId).toBe(oldVault);

    // Adam's device invites Dana and Yuval to a new vault ("Change owners": one owner added).
    const next = (await adam.service.startSetup({ walletId: ADAM, auth: RIGHT, name: 'Ops petty cash, new owners', owners: 3, threshold: 2 })).setup;
    await yuval.service.status();
    await adam.service.invite({ setupId: next.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    await adam.service.invite({ setupId: next.setupId, n: 1, stakeCredential: credentialOf('Yuval') });

    const forDana = (await dana.service.refreshInvites()).invites;
    expect(forDana.find(i => i.setupId === next.setupId)?.successorOf).toMatchObject([{ vaultId: oldVault, name: 'Ops petty cash' }]);
    // The invitation she already answered is not a successor of anything.
    expect(forDana.find(i => i.setupId === first.setupId)?.successorOf).toBeUndefined();
    // Yuval holds no vault with Adam: an ordinary invitation.
    const forYuval = (await yuval.service.refreshInvites()).invites;
    expect(forYuval.find(i => i.setupId === next.setupId)?.successorOf).toBeUndefined();
  });
});

describe('two owners: the binding rides in the ACCEPT', () => {
  it('finishes in one round, stores the final manifest on both sides, and opens deposits only when both verified', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    const setup = await start(adam, 2);
    await joinByName(adam, dana, setup.setupId, 0);

    // The last ACCEPT: Adam's own binding, the manifest, and the final state for Dana, with no extra approval.
    const after = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(after.slots[0]).toMatchObject({ status: 'accepted', linked: true, verified: false });
    expect(after.relay).toMatchObject({ status: 'final', waiting: [], unsent: [] });
    expect(bound(after.relay!.manifest!)).toEqual([1, 1]);
    expect(sync.calls.filter(c => c.method === 'PUT' && /\/state\//.test(c.path))).toHaveLength(1);

    // Dana reads her mailbox: the state checks out and the vault is stored with it, not verified yet.
    const [joined] = (await dana.service.refreshInvites()).invites;
    expect(joined.join).toMatchObject({ link: 'done', verified: false, vaultId: after.relay!.vaultId });
    expect(joined.state).toBe('accepted');
    const danaVault = (await vaultStore.get(DANA, after.relay!.vaultId))!;
    expect(danaVault.status).toBe('accepted');
    expect(bound(danaVault.manifest!.cbor)).toEqual([1, 1]);
    expect(await dana.service.fundingVerifiedFor({ walletId: DANA, vaultId: danaVault.vaultId })).toBe(false);

    const vaultId = await saveInitiatorVault(adam, setup);
    expect(vaultId).toBe(danaVault.vaultId);
    expect(bound((await vaultStore.get(ADAM, vaultId))!.manifest!.cbor)).toEqual([1, 1]);
    expect(await adam.service.vaultLinking({ walletId: ADAM, vaultId })).toBe('done');
    expect(await adam.service.fundingVerifiedFor({ walletId: ADAM, vaultId })).toBe(false);

    // The number is read on both sides: deposits open, each on its own device.
    await verifyEveryone(ADAM, vaultId);
    await verifyEveryone(DANA, vaultId);
    expect(await adam.service.fundingVerifiedFor({ walletId: ADAM, vaultId })).toBe(true);
    expect(await dana.service.fundingVerifiedFor({ walletId: DANA, vaultId })).toBe(true);
    // After a worker restart the acknowledgement is made again from what the device kept.
    dana.restart();
    expect(await dana.service.fundingVerifiedFor({ walletId: DANA, vaultId })).toBe(true);
    // Another wallet's vault id, or a vault this device keeps nothing for, never opens.
    expect(await dana.service.fundingVerifiedFor({ walletId: DANA, vaultId: 'ab'.repeat(32) })).toBe(false);
    expect([...dana.kv.map.keys()].filter(k => k.startsWith(ACK_PREFIX))).toEqual([`${ACK_PREFIX}${DANA}:${vaultId}`]);
  });

  it('a vault the cosigner saved from the number first takes the final manifest later (same version, bindings added)', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    const setup = await start(adam, 2);
    await joinByName(adam, dana, setup.setupId, 0);
    const after = await adam.service.refreshSetup({ setupId: setup.setupId });
    const final = decodeManifest(after.relay!.manifest!);
    if (!final.ok) throw new Error('fixture');
    // Dana's screen saved the vault with a manifest it built itself, without bindings, before the state arrived.
    const bare = newManifest({ vault: manifestScripts(final.manifest), network: 'preprod', owners: final.manifest.roles.owners.map(e => ({ vaultKeys: e.vaultKeys })), revisedAt: 1 });
    const danaJoin = (await createInviteRecords(dana.kv).receivedAll())[0].join!;
    await vaultStore.addCandidate(DANA, {
      vaultId: bare.vaultId, network: 'preprod', origin: 'created', name: 'Ops petty cash', paymentScriptCbor: bare.paymentScript, stakeScriptCbor: bare.stakeScript,
      participants: bare.roles.owners.map(e => ({ role: 'owner' as const, vaultKeys: e.vaultKeys, ...(e.vaultKeys.payment === danaJoin.payment ? { self: true } : {}) })),
      ownIndex: danaJoin.ownIndex, manifest: encodeManifest(bare),
    });
    const number = numberVerification(bare, final.manifest.roles.owners.find(e => e.vaultKeys.payment !== danaJoin.payment)!.credential, Math.floor(clock / 1000));
    await vaultStore.accept(DANA, bare.vaultId, { verifications: [number] });

    await dana.service.refreshInvites();
    const kept = (await vaultStore.get(DANA, bare.vaultId))!;
    expect(bound(kept.manifest!.cbor)).toEqual([1, 1]);
    // The number record still counts: the verification digest covers keys, not devices.
    expect(kept.verifications).toEqual([number]);
    expect(await dana.service.fundingVerifiedFor({ walletId: DANA, vaultId: bare.vaultId })).toBe(true);
  });
});

describe('GV-61 amendment 2: the in-person invite QR verifies, in a two-owner vault only', () => {
  async function byLink(kind: 'qr' | 'link', scanned: boolean, owners = 2) {
    const adam = device(ADAM);
    const dana = device(DANA);
    const setup = await start(adam, owners);
    const made = await adam.service.link({ setupId: setup.setupId, kind });
    await dana.service.status();
    const opened = await dana.service.openLink({ text: made.payload, scanned });
    await dana.service.accept({ ref: opened.ref, walletId: DANA, auth: RIGHT });
    const after = await adam.service.refreshSetup({ setupId: setup.setupId });
    return { adam, dana, setup, after, ref: opened.ref };
  }

  it('a scanned QR counts on both sides, recorded as a QR check over the final manifest', async () => {
    const { adam, dana, setup, after, ref } = await byLink('qr', true);
    expect(after.slots[0]).toMatchObject({ status: 'accepted', verified: true, verifiedBy: 'qr' });
    const vaultId = await saveInitiatorVault(adam, setup);
    const adamVault = (await vaultStore.get(ADAM, vaultId))!;
    expect(adamVault.verifications.map(v => v.method)).toEqual(['qr']);
    expect(await adam.service.fundingVerifiedFor({ walletId: ADAM, vaultId })).toBe(true);

    await dana.service.refreshInvites();
    const view = await dana.service.getReceived({ ref });
    expect(view).toMatchObject({ state: 'completed', join: { verified: true, verifiedBy: 'qr', link: 'done', vaultId } });
    expect((await vaultStore.get(DANA, vaultId))!.verifications.map(v => v.method)).toEqual(['qr']);
    expect(await dana.service.fundingVerifiedFor({ walletId: DANA, vaultId })).toBe(true);
  });

  it('a pasted QR text does not count for the cosigner, and a copied link counts for nobody', async () => {
    const pasted = await byLink('qr', false);
    await pasted.dana.service.refreshInvites();
    expect((await pasted.dana.service.getReceived({ ref: pasted.ref })).join).toMatchObject({ verified: false, link: 'done' });
    expect(await pasted.dana.service.fundingVerifiedFor({ walletId: DANA, vaultId: pasted.after.relay!.vaultId! })).toBe(false);
  });

  it('a copied link never verifies, even when the cosigner scanned a QR made from it', async () => {
    const { adam, dana, setup, after, ref } = await byLink('link', true);
    expect(after.slots[0]).toMatchObject({ status: 'accepted', verified: false });
    const vaultId = await saveInitiatorVault(adam, setup);
    expect((await vaultStore.get(ADAM, vaultId))!.verifications).toEqual([]);
    expect(await adam.service.fundingVerifiedFor({ walletId: ADAM, vaultId })).toBe(false);
    // The cosigner's side is its own evidence: it did scan a QR in person.
    await dana.service.refreshInvites();
    expect((await dana.service.getReceived({ ref })).join?.verifiedBy).toBe('qr');
  });

  it('three owners: a scanned QR joins, and the number is still read with every owner', async () => {
    const { after } = await byLink('qr', true, 3);
    expect(after.slots.find(s => s.status === 'accepted')).toMatchObject({ verified: false });
  });
});

describe('three owners: bindings, each cosigner\'s approval, final', () => {
  async function threeJoined() {
    const adam = device(ADAM);
    const dana = device(DANA);
    const yuval = device(YUVAL);
    const setup = await start(adam, 3);
    await joinByName(adam, dana, setup.setupId, 0);
    await joinByName(adam, yuval, setup.setupId, 1);
    const after = await adam.service.refreshSetup({ setupId: setup.setupId });
    return { adam, dana, yuval, setup, after };
  }

  it('runs the whole exchange and stores the vault on every device', async () => {
    const { adam, dana, yuval, setup, after } = await threeJoined();
    // No ACCEPT carried a binding (nobody knew the vault id): the manifest so far goes to both.
    expect(after.slots.map(s => s.linked)).toEqual([false, false]);
    expect(after.relay).toMatchObject({ status: 'bindings', waiting: [0, 1], unsent: [] });
    expect(after.relay!.manifest).toBeUndefined();

    // Each cosigner sees it needs one approval; a wrong password changes nothing.
    const [danaInvite] = (await dana.service.refreshInvites()).invites;
    expect(danaInvite.join?.link).toBe('needsApproval');
    // A joining owner's device binding is a new key going in: held back while the device flag is off.
    deviceGate.closed = true;
    await expect(dana.service.linkDevice({ ref: danaInvite.ref, auth: RIGHT })).rejects.toMatchObject({ code: 'DEVICE_NOT_OPEN' });
    deviceGate.closed = false;
    await expect(dana.service.linkDevice({ ref: danaInvite.ref, auth: { password: 'wrong' } })).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    expect((await dana.service.linkDevice({ ref: danaInvite.ref, auth: RIGHT })).join?.link).toBe('sent');
    const half = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(half.relay).toMatchObject({ status: 'bindings', waiting: [1] });
    expect(half.slots.map(s => s.linked)).toEqual([true, false]);

    const [yuvalInvite] = (await yuval.service.refreshInvites()).invites;
    await yuval.service.linkDevice({ ref: yuvalInvite.ref, auth: RIGHT });
    const done = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(done.relay).toMatchObject({ status: 'final', waiting: [], unsent: [] });
    expect(bound(done.relay!.manifest!)).toEqual([1, 1, 1]);

    // Both cosigners get the final manifest and their vault, which they could not save before.
    for (const [who, id] of [[dana, DANA], [yuval, YUVAL]] as const) {
      const [view] = (await who.service.refreshInvites()).invites;
      expect(view.join).toMatchObject({ link: 'done', verified: false, vaultId: done.relay!.vaultId });
      const record = (await vaultStore.get(id, done.relay!.vaultId!))!;
      expect(record.participants).toHaveLength(3);
      expect(record.participants.filter(p => p.self)).toHaveLength(1);
      expect(record.participants.find(p => p.label === 'Adam')).toBeDefined();
      expect(await who.service.fundingVerifiedFor({ walletId: id, vaultId: record.vaultId })).toBe(false);
      // The cosigner reads the number with every other owner, then deposits open here.
      await verifyEveryone(id, record.vaultId);
      expect(await who.service.fundingVerifiedFor({ walletId: id, vaultId: record.vaultId })).toBe(true);
    }
  });

  it('a vault saved before the bindings are in keeps collecting them, and says it waits for the owners\' devices', async () => {
    const { adam, dana, yuval, setup } = await threeJoined();
    const vaultId = await saveInitiatorVault(adam, setup);
    await verifyEveryone(ADAM, vaultId);
    expect(await adam.service.vaultLinking({ walletId: ADAM, vaultId })).toBe('waiting');
    expect(await adam.service.fundingVerifiedFor({ walletId: ADAM, vaultId })).toBe(false);
    // The setup stays on gero-sync: the bindings travel through it.
    expect(sync.setups.get(setup.setupId)!.state).toBe('open');

    for (const who of [dana, yuval]) {
      const [view] = (await who.service.refreshInvites()).invites;
      await who.service.linkDevice({ ref: view.ref, auth: RIGHT });
    }
    const done = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(done).toMatchObject({ state: 'completed', relay: { status: 'final', unsent: [] } });
    expect(await adam.service.vaultLinking({ walletId: ADAM, vaultId })).toBe('done');
    expect(await adam.service.fundingVerifiedFor({ walletId: ADAM, vaultId })).toBe(true);
  });

  it('refuses a binding for another device than the ACCEPT named', async () => {
    const { adam, dana, setup } = await threeJoined();
    const [view] = (await dana.service.refreshInvites()).invites;
    // Dana's device loses its vault device key after accepting: the inviter sealed for the old one.
    dana.kv.map.delete(VAULT_DEVICE_KEY);
    await expect(dana.service.linkDevice({ ref: view.ref, auth: RIGHT })).rejects.toMatchObject({ code: 'DEVICE_NOT_READY' });
    expect((await adam.service.refreshSetup({ setupId: setup.setupId })).relay?.waiting).toEqual([0, 1]);
  });
});

describe('sending survives a failed PUT, a lost reply and a worker restart', () => {
  it('a state gero-sync did not take is sent again, and one cosigner failing does not hold the other', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    const yuval = device(YUVAL);
    const setup = await start(adam, 3);
    await joinByName(adam, dana, setup.setupId, 0);
    await joinByName(adam, yuval, setup.setupId, 1);
    // The first PUT (Dana's) fails; Yuval's goes through.
    sync.failNext = { path: /\/state\//, error: new FakeSyncError(503, 'unavailable') };
    const first = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(first.relay).toMatchObject({ status: 'bindings', unsent: [0] });
    expect((await yuval.service.refreshInvites()).invites[0].join?.link).toBe('needsApproval');
    expect((await dana.service.refreshInvites()).invites[0].join?.link).toBe('waiting');
    // The next read sends it, with the same seq.
    expect((await adam.service.refreshSetup({ setupId: setup.setupId })).relay?.unsent).toEqual([]);
    expect((await dana.service.refreshInvites()).invites[0].join?.link).toBe('needsApproval');
  });

  it('a 202 that was lost reads as sent on the retry (409 stale_seq)', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    const setup = await start(adam, 2);
    await joinByName(adam, dana, setup.setupId, 0);
    await adam.service.refreshSetup({ setupId: setup.setupId });
    // As if the worker died between gero-sync's 202 and writing it down.
    const records = createInviteRecords(adam.kv);
    const stored = await records.setup(setup.setupId) as StoredSetup;
    await records.putSetup({ ...stored, relay: { ...stored.relay!, sent: {} } });
    adam.restart();
    const puts = () => sync.calls.filter(c => c.method === 'PUT' && /\/state\//.test(c.path)).length;
    const before = puts();
    const again = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(puts()).toBe(before + 1);
    expect(again.relay).toMatchObject({ status: 'final', unsent: [] });
  });

  it('after a restart the binding needs the vault key again, and syncAll finishes what was owed', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    const setup = await start(adam, 2);
    await joinByName(adam, dana, setup.setupId, 0);
    // The worker restarts before it read the ACCEPT: the vault key is closed.
    adam.restart();
    const locked = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(locked.relay).toMatchObject({ status: 'locked' });
    expect(locked.signerReady).toBe(false);
    // Unlocking makes the binding and sends the state at once.
    const unlocked = await adam.service.unlockSetup({ setupId: setup.setupId, auth: RIGHT });
    expect(unlocked.setup.relay).toMatchObject({ status: 'final', unsent: [] });

    // Dana's BINDING-free path: her device was offline; a later worker start picks the state up.
    dana.restart();
    await dana.service.syncAll();
    expect((await dana.service.refreshInvites()).invites[0].join?.link).toBe('done');
  });

  it('a state that does not open is counted and never applied', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    const setup = await start(adam, 2);
    await joinByName(adam, dana, setup.setupId, 0);
    await adam.service.refreshSetup({ setupId: setup.setupId });
    const state = [...sync.setups.get(setup.setupId)!.states.values()][0];
    state.delivery = { ...state.delivery, ciphertext: (state.delivery.ciphertext[0] === 'A' ? 'B' : 'A') + state.delivery.ciphertext.slice(1) };
    const read = await dana.service.refreshInvites();
    expect(read.refused).toBe(1);
    expect(read.invites[0].join).toMatchObject({ link: 'waiting' });
    expect(await vaultStore.list(DANA)).toEqual([]);
  });
});

describe('one device holds one owner of a vault', () => {
  const posts = () => sync.calls.filter(c => c.method === 'POST' && /\/responses$/.test(c.path)).length;

  it('a second wallet of the same device is refused here, before anything is sent', async () => {
    const adam = device(ADAM);
    // Dana's profile also holds Yuval's wallet: both are invited by name.
    const shared = device(DANA, [YUVAL]);
    const setup = await start(adam, 3);
    await shared.service.status();
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    await adam.service.invite({ setupId: setup.setupId, n: 1, stakeCredential: credentialOf('Yuval') });
    const { invites } = await shared.service.refreshInvites();
    const forDana = invites.find(i => i.wallets.some(w => w.walletId === DANA))!;
    const forYuval = invites.find(i => i.wallets.some(w => w.walletId === YUVAL))!;
    // Before anyone joined, nothing stands in either wallet's way.
    expect(forYuval.wallets.find(w => w.walletId === YUVAL)?.joined).toBeUndefined();
    await shared.service.accept({ ref: forDana.ref, walletId: DANA, auth: RIGHT });
    // The review sheet is told up front, so it never asks the second wallet for a backup or a password.
    expect((await shared.service.getReceived({ ref: forYuval.ref })).wallets.find(w => w.walletId === YUVAL)?.joined).toBe('device');

    const sent = posts();
    await expect(shared.service.accept({ ref: forYuval.ref, walletId: YUVAL, auth: RIGHT })).rejects.toMatchObject({ code: 'DEVICE_ALREADY_JOINED' });
    expect(posts()).toBe(sent);
    // The invitation stays open (another device of Yuval's may answer it), and no index was taken for it.
    expect((await shared.service.getReceived({ ref: forYuval.ref })).state).toBe('open');
    expect((await shared.service.holds({ walletId: YUVAL })).held).toEqual([]);
  });

  it('another wallet of the device that started the setup cannot join it', async () => {
    const adam = device(ADAM, [DANA]);
    const setup = await start(adam, 2);
    const made = await adam.service.link({ setupId: setup.setupId, kind: 'link' });
    const opened = await adam.service.openLink({ text: made.payload });
    await expect(adam.service.accept({ ref: opened.ref, walletId: DANA, auth: RIGHT })).rejects.toMatchObject({ code: 'DEVICE_ALREADY_JOINED' });
    expect(posts()).toBe(0);
  });

  it('gero-sync\u2019s 409 already_joined reads as the same refusal and leaves the invitation open', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    const setup = await start(adam, 2);
    await dana.service.status();
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    const [invite] = (await dana.service.refreshInvites()).invites;
    sync.failNext = { path: /\/responses$/, error: new FakeSyncError(409, 'already_joined') };
    await expect(dana.service.accept({ ref: invite.ref, walletId: DANA, auth: RIGHT })).rejects.toMatchObject({ code: 'DEVICE_ALREADY_JOINED' });
    expect((await dana.service.getReceived({ ref: invite.ref })).state).toBe('open');
  });
});

describe('a vault saved with the key closed: the way back from the vault\u2019s own screen', () => {
  it('says this device still has to be linked, and one approval finishes it', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    const setup = await start(adam, 2);
    await joinByName(adam, dana, setup.setupId, 0);
    // The worker restarts before it read the ACCEPT: the cosigner's keys fill in, but the vault key is closed.
    adam.restart();
    const locked = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(locked.relay?.status).toBe('locked');
    // The user saves the vault from the Create page anyway and leaves it.
    const accept = locked.slots[0].accept!;
    const bare = await setupManifest({ network: 'preprod', threshold: 2, owners: [{ payment: locked.ownPayment, stake: locked.ownStake }, { payment: accept.payment, stake: accept.stake }], revisedAt: 1 });
    await vaultStore.addCandidate(ADAM, {
      vaultId: bare.vaultId, network: 'preprod', origin: 'created', name: 'Ops petty cash', paymentScriptCbor: bare.manifest.paymentScript, stakeScriptCbor: bare.manifest.stakeScript,
      participants: bare.manifest.roles.owners.map(e => ({ role: 'owner' as const, vaultKeys: e.vaultKeys, ...(e.vaultKeys.payment === locked.ownPayment ? { self: true } : {}) })),
      ownIndex: locked.ownIndex, manifest: bare.cbor,
    });
    await vaultStore.accept(ADAM, bare.vaultId, {});
    await adam.service.completeSetup({ setupId: setup.setupId, vaultId: bare.vaultId });
    await verifyEveryone(ADAM, bare.vaultId);

    expect(await adam.service.vaultLinking({ walletId: ADAM, vaultId: bare.vaultId })).toBe('locked');
    expect(await adam.service.fundingVerifiedFor({ walletId: ADAM, vaultId: bare.vaultId })).toBe(false);
    await expect(adam.service.unlockVaultLink({ walletId: ADAM, vaultId: bare.vaultId, auth: { password: 'wrong' } })).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    expect(await adam.service.vaultLinking({ walletId: ADAM, vaultId: bare.vaultId })).toBe('locked');

    expect(await adam.service.unlockVaultLink({ walletId: ADAM, vaultId: bare.vaultId, auth: RIGHT })).toBe('done');
    expect(bound((await vaultStore.get(ADAM, bare.vaultId))!.manifest!.cbor)).toEqual([1, 1]);
    expect(await adam.service.fundingVerifiedFor({ walletId: ADAM, vaultId: bare.vaultId })).toBe(true);
    // The cosigner gets the final state as usual.
    expect((await dana.service.refreshInvites()).invites[0].join?.link).toBe('done');
    // Nothing is left to unlock: asking again finds no such vault.
    await expect(adam.service.unlockVaultLink({ walletId: ADAM, vaultId: bare.vaultId, auth: RIGHT })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('a cancelled setup tells the cosigners who already joined', () => {
  const statePuts = () => sync.calls.filter(c => c.method === 'PUT' && /\/state\//.test(c.path)).length;
  const order = () => sync.calls.filter(c => (c.method === 'PUT' && /\/state\//.test(c.path)) || (c.method === 'DELETE' && /\/vault-setups\/[0-9a-f]{32}$/.test(c.path))).map(c => c.method);

  /** Adam's 3-owner setup with Dana joined by name and one slot still open. */
  async function oneJoined() {
    const adam = device(ADAM);
    const dana = device(DANA);
    const setup = await start(adam, 3);
    await joinByName(adam, dana, setup.setupId, 0);
    await adam.service.refreshSetup({ setupId: setup.setupId });
    const [invite] = (await dana.service.refreshInvites()).invites;
    expect(invite).toMatchObject({ state: 'accepted', join: { link: 'waiting' } });
    expect((await dana.service.holds({ walletId: DANA })).held).toHaveLength(1);
    return { adam, dana, setup, ref: invite.ref };
  }

  it('cancel after one accept: the joined cosigner ends cancelled and its index is released', async () => {
    const { adam, dana, setup, ref } = await oneJoined();
    await adam.service.cancelSetup({ setupId: setup.setupId });
    // The proof goes out before gero-sync closes the setup.
    expect(order()).toEqual(['PUT', 'DELETE']);
    const read = await dana.service.refreshInvites();
    expect(read.refused).toBe(0);
    const view = await dana.service.getReceived({ ref });
    expect(view).toMatchObject({ state: 'cancelled', revokedByInviter: true });
    expect(view.join?.link).toBe('waiting');
    const holds = await dana.service.holds({ walletId: DANA });
    expect(holds.held).toEqual([]);
    expect(holds.released).toHaveLength(1);
    // Nothing more is asked of gero-sync for this join, and nothing is sent twice.
    const puts = statePuts();
    await adam.service.syncAll();
    await dana.service.refreshInvites();
    expect(statePuts()).toBe(puts);
    expect(await vaultStore.list(DANA)).toEqual([]);
  });

  it('a cancel that does not open the invitation\u2019s revoke hash is refused and counted', async () => {
    const { adam, dana, setup, ref } = await oneJoined();
    // As if someone without the secret (gero-sync, another device) filed the cancel.
    const records = createInviteRecords(adam.kv);
    const stored = await records.setup(setup.setupId) as StoredSetup;
    const wrong = bytesToHex(fixed('not the revoke secret'));
    await records.putSetup({ ...stored, slots: stored.slots.map(x => (x.accept ? { ...x, accept: { ...x.accept, revokeSecret: wrong }, invite: x.invite ? { ...x.invite, revokeSecret: wrong } : x.invite } : x)) });
    await adam.service.cancelSetup({ setupId: setup.setupId });
    const read = await dana.service.refreshInvites();
    expect(read.refused).toBe(1);
    expect(await dana.service.getReceived({ ref })).toMatchObject({ state: 'accepted', revokedByInviter: false });
    expect((await dana.service.holds({ walletId: DANA })).held).toHaveLength(1);
  });

  it('a setup cancelled before this was sent is told on the next run of the inviter\u2019s worker', async () => {
    const { adam, dana, setup, ref } = await oneJoined();
    // The older build: the setup closed on gero-sync and on the device, nobody told.
    const records = createInviteRecords(adam.kv);
    const stored = await records.setup(setup.setupId) as StoredSetup;
    // An ACCEPT stored by that build kept no secret of its own: the slot's invitation still has it.
    await records.putSetup({ ...stored, state: 'closed', slots: stored.slots.map(x => (x.accept ? { ...x, accept: { ...x.accept, revokeSecret: undefined } } : x)) as StoredSetup['slots'] });
    sync.setups.get(setup.setupId)!.state = 'closed';
    await dana.service.refreshInvites();
    expect((await dana.service.getReceived({ ref })).state).toBe('accepted');

    adam.restart();
    await adam.service.syncAll();
    await dana.service.refreshInvites();
    expect(await dana.service.getReceived({ ref })).toMatchObject({ state: 'cancelled', revokedByInviter: true });
  });

  it('a cosigner who joined through a link or a QR is told too', async () => {
    for (const kind of ['link', 'qr'] as const) {
      const adam = device(ADAM);
      const dana = device(DANA);
      const setup = await start(adam, 3);
      const made = await adam.service.link({ setupId: setup.setupId, kind });
      await dana.service.status();
      const opened = await dana.service.openLink({ text: made.payload });
      await dana.service.accept({ ref: opened.ref, walletId: DANA, auth: RIGHT });
      await adam.service.refreshSetup({ setupId: setup.setupId });
      await adam.service.cancelSetup({ setupId: setup.setupId });
      await dana.service.refreshInvites();
      expect(await dana.service.getReceived({ ref: opened.ref })).toMatchObject({ state: 'cancelled', revokedByInviter: true });
      // The link's revoke secret stays in the private store, in no view.
      const kept = (await createInviteRecords(adam.kv).setup(setup.setupId))!.links[0].revokeSecret!;
      expect(kept).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(await adam.service.getSetup({ setupId: setup.setupId }))).not.toContain(kept);
      await Dexie.delete(`wallet-${DANA}`);
      clearDbCache(DANA);
    }
  });

  it('a cancel gero-sync did not take is sent again after a worker restart, while the setup has not expired', async () => {
    const { adam, dana, setup, ref } = await oneJoined();
    sync.failNext = { path: /\/state\//, error: new FakeSyncError(503, 'unavailable') };
    const view = await adam.service.cancelSetup({ setupId: setup.setupId });
    // The setup is cancelled all the same; the news is still owed.
    expect(view.state).toBe('closed');
    expect(sync.setups.get(setup.setupId)!.state).toBe('closed');
    await dana.service.refreshInvites();
    expect((await dana.service.getReceived({ ref })).state).toBe('accepted');

    adam.restart();
    await adam.service.syncAll();
    await dana.service.refreshInvites();
    expect((await dana.service.getReceived({ ref })).state).toBe('cancelled');

    // Past the setup's expiry nothing is sent: gero-sync refuses it, and the join ends by expiry as before.
    const late = await oneJoined();
    sync.failNext = { path: /\/state\//, error: new FakeSyncError(503, 'unavailable') };
    await late.adam.service.cancelSetup({ setupId: late.setup.setupId });
    const before = statePuts();
    clock += 8 * 86_400_000;
    late.adam.restart();
    await late.adam.service.syncAll();
    expect(statePuts()).toBe(before);
  });

  it('a cancel after the vault was stored from a final state changes nothing on the cosigner', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    const setup = await start(adam, 2);
    await joinByName(adam, dana, setup.setupId, 0);
    const after = await adam.service.refreshSetup({ setupId: setup.setupId });
    const [stored] = (await dana.service.refreshInvites()).invites;
    expect(stored.join).toMatchObject({ link: 'done', vaultId: after.relay!.vaultId });
    await adam.service.cancelSetup({ setupId: setup.setupId });
    // Make the cosigner look again, as a push would.
    const records = createInviteRecords(dana.kv);
    const row = (await records.receivedAll())[0];
    await records.putReceived({ ...row, join: { ...row.join!, vaultId: undefined } } as never);
    await dana.service.refreshInvites();
    const view = await dana.service.getReceived({ ref: stored.ref });
    expect(view.state).toBe('accepted');
    expect(view.revokedByInviter).toBe(false);
    expect((await vaultStore.get(DANA, after.relay!.vaultId!))?.status).toBe('accepted');
  });

  it('a setup whose vault was saved never sends a cancel', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    const setup = await start(adam, 2);
    await joinByName(adam, dana, setup.setupId, 0);
    await adam.service.refreshSetup({ setupId: setup.setupId });
    await saveInitiatorVault(adam, setup);
    const puts = statePuts();
    await adam.service.cancelSetup({ setupId: setup.setupId });
    await adam.service.syncAll();
    expect(statePuts()).toBe(puts);
  });
});

describe('blocked addresses: an address this device refuses invitations from', () => {
  const responses = () => sync.calls.filter(c => c.method === 'POST' && /\/responses$/.test(c.path)).length;
  const deletes = () => sync.calls.filter(c => c.method === 'DELETE' && /\/vault-blocks\//.test(c.path)).length;
  const ADAM_ADDRESS = () => stakeAddressOf('preprod', credentialOf('Adam'))!;

  /** Adam invites Dana by name into a new setup; Dana reads her mailbox. */
  async function invited(adam: Device, dana: Device) {
    const setup = await start(adam, 3);
    await dana.service.status();
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    const read = await dana.service.refreshInvites();
    return { setup, invite: read.invites.find(i => i.setupId === setup.setupId)! };
  }

  it('W1: Block on an invitation blocks the sender device on gero-sync and the inviter\u2019s address here', async () => {
    sync.blockRoutes = true;
    const adam = device(ADAM);
    const dana = device(DANA);
    const { invite } = await invited(adam, dana);
    const view = await dana.service.block({ ref: invite.ref });
    expect(view).toMatchObject({ state: 'blocked', inviterBlocked: true });
    const [entry] = await dana.service.listBlocked();
    expect(entry).toMatchObject({ network: 'preprod', stakeCredential: credentialOf('Adam'), label: 'Adam' });
    expect(entry.blockIds).toHaveLength(1);
    // Private store only, under its own key.
    expect([...dana.kv.map.keys()]).toContain('vaultInviteBlocked');
    // Nothing was answered: the inviter learns nothing.
    expect(responses()).toBe(0);
  });

  it('W7: against today\u2019s gero-sync (204, no id, no list or delete routes) everything still works locally', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    const { invite } = await invited(adam, dana);
    await dana.service.block({ ref: invite.ref });
    expect(await dana.service.listBlocked()).toMatchObject([{ stakeCredential: credentialOf('Adam'), blockIds: [] }]);
    expect(await dana.service.unblock({ network: 'preprod', stakeCredential: credentialOf('Adam') })).toEqual({ blocked: [], pending: 0 });
    expect(deletes()).toBe(0);
    // An id kept from a newer server, then an older one answering 404 for the route: gone, not an error.
    const records = createInviteRecords(dana.kv);
    await records.putBlocked([{ network: 'preprod', stakeCredential: credentialOf('Adam'), blockedAt: 1, blockIds: ['00000000-0000-4000-8000-00000000abcd'] }]);
    expect(await dana.service.unblock({ network: 'preprod', stakeCredential: credentialOf('Adam') })).toEqual({ blocked: [], pending: 0 });
    expect(deletes()).toBe(1);
  });

  it('W2 + W3: an address blocked by hand ends its open invitations and hides the next ones, with nothing sent', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    const { invite } = await invited(adam, dana);
    expect(invite.state).toBe('open');
    // The wallet's own address is refused, as is anything that is not an address.
    expect(await dana.service.blockAddress({ walletId: DANA, entry: stakeAddressOf('preprod', credentialOf('Dana'))! })).toMatchObject({ ok: false });
    expect(await dana.service.blockAddress({ walletId: DANA, entry: 'not an address' })).toMatchObject({ ok: false });
    expect(await dana.service.listBlocked()).toEqual([]);

    const blocked = await dana.service.blockAddress({ walletId: DANA, entry: ADAM_ADDRESS() });
    expect(blocked).toMatchObject({ ok: true, blocked: [{ stakeCredential: credentialOf('Adam'), blockIds: [] }] });
    // The invitation that was already open is over.
    expect((await dana.service.getReceived({ ref: invite.ref })).state).toBe('blocked');
    // A new one from the same address: stored as blocked, in no list, and the push about it says nothing.
    const second = await start(adam, 2);
    await adam.service.invite({ setupId: second.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    expect(await dana.service.forPush('vault_invite', second.setupId)).toEqual({ kind: 'blocked' });
    const read = await dana.service.refreshInvites();
    expect(read.refused).toBe(0);
    expect(read.invites.filter(i => i.state === 'open')).toEqual([]);
    expect(read.invites.find(i => i.setupId === second.setupId)?.state).toBe('blocked');
    await expect(dana.service.accept({ ref: read.invites.find(i => i.setupId === second.setupId)!.ref, walletId: DANA, auth: RIGHT })).rejects.toMatchObject({ code: 'ALREADY_ANSWERED' });
    expect(responses()).toBe(0);
    // Adam sees a cosigner who has not answered: nothing tells him he is blocked.
    expect((await adam.service.refreshSetup({ setupId: second.setupId })).slots[0].status).toBe('waiting');
    // Someone else still gets through.
    const yuval = device(YUVAL);
    const other = (await yuval.service.startSetup({ walletId: YUVAL, auth: RIGHT, name: 'Trip fund', owners: 2, threshold: 2 })).setup;
    await yuval.service.invite({ setupId: other.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    expect((await dana.service.refreshInvites()).invites.find(i => i.setupId === other.setupId)?.state).toBe('open');
  });

  it('W3: a link or QR from a blocked address opens as blocked, with no way to join, and opens again after Unblock', async () => {
    const adam = device(ADAM);
    const dana = device(DANA);
    await dana.service.blockAddress({ walletId: DANA, entry: ADAM_ADDRESS() });
    const setup = await start(adam, 2);
    const made = await adam.service.link({ setupId: setup.setupId, kind: 'qr' });
    await dana.service.status();
    const opened = await dana.service.openLink({ text: made.payload, scanned: true });
    expect(opened).toMatchObject({ state: 'blocked', inviterBlocked: true, wallets: [] });
    await expect(dana.service.accept({ ref: opened.ref, walletId: DANA, auth: RIGHT })).rejects.toMatchObject({ code: 'ALREADY_ANSWERED' });
    expect(responses()).toBe(0);
    // Opening it again changes nothing while the address is blocked.
    expect((await dana.service.openLink({ text: made.payload })).state).toBe('blocked');

    await dana.service.unblock({ network: 'preprod', stakeCredential: credentialOf('Adam') });
    expect(await dana.service.getReceived({ ref: opened.ref })).toMatchObject({ state: 'blocked' });
    expect((await dana.service.getReceived({ ref: opened.ref })).inviterBlocked).toBeUndefined();
    // The link was never answered, so presenting it again opens it.
    const again = await dana.service.openLink({ text: made.payload });
    expect(again.state).toBe('open');
    expect((await dana.service.accept({ ref: again.ref, walletId: DANA, auth: RIGHT })).state).toBe('accepted');
  });

  it('W4: Unblock lifts gero-sync\u2019s blocks and removes the entry; a block that cannot be lifted now keeps it', async () => {
    sync.blockRoutes = true;
    const adam = device(ADAM);
    const dana = device(DANA);
    const { invite } = await invited(adam, dana);
    await dana.service.block({ ref: invite.ref });
    const [{ blockIds }] = await dana.service.listBlocked();

    sync.failNext = { path: /\/vault-blocks\//, error: new FakeSyncError(503, 'unavailable') };
    const failed = await dana.service.unblock({ network: 'preprod', stakeCredential: credentialOf('Adam') });
    expect(failed.pending).toBe(1);
    expect(failed.blocked).toMatchObject([{ stakeCredential: credentialOf('Adam'), blockIds }]);
    expect(sync.blocks.size).toBe(1);

    const lifted = await dana.service.unblock({ network: 'preprod', stakeCredential: credentialOf('Adam') });
    expect(lifted).toEqual({ blocked: [], pending: 0 });
    expect(sync.blocks.size).toBe(0);
    // The invitation blocked before stays ended; a new one arrives as usual.
    expect((await dana.service.getReceived({ ref: invite.ref })).state).toBe('blocked');
    const next = await start(adam, 2);
    await adam.service.invite({ setupId: next.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    expect((await dana.service.refreshInvites()).invites.find(i => i.setupId === next.setupId)?.state).toBe('open');
    // Unblocking an address that is not listed is a no-op.
    expect(await dana.service.unblock({ network: 'preprod', stakeCredential: credentialOf('Yuval') })).toEqual({ blocked: [], pending: 0 });
  });

  it('a second block of the same address (another sender device) adds its id to the one entry', async () => {
    sync.blockRoutes = true;
    const adam = device(ADAM);
    const dana = device(DANA);
    const first = await invited(adam, dana);
    await dana.service.block({ ref: first.invite.ref });
    await dana.service.unblock({ network: 'preprod', stakeCredential: credentialOf('Adam') });
    const second = await invited(adam, dana);
    await dana.service.block({ ref: second.invite.ref });
    const third = await createInviteRecords(dana.kv).blocked();
    expect(third).toHaveLength(1);
    expect(third[0].blockIds).toHaveLength(1);
  });
});
