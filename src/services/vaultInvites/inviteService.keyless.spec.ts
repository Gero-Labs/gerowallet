// GV-153: viewers and proposers join a vault at setup, both sides, through a fake gero-sync and the
// real vault stores. A keyless device joins by link with no vault key, signs its binding in the
// bindings round, owners admit proposers when they approve the round, and the final manifest holds
// those who are ready; the rest are left out and told. Test keys only.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Bip32PrivateKey, ready } from '@cardano-sdk/crypto';
import { blake2b } from '@noble/hashes/blake2.js';
import { bytesToHex } from '@/shared/gerovault/cbor';
import { decodeManifest, deriveRoleKeys, deriveVaultPublicKeys, multisigAccountPublicKey, vaultKeyHashes, verificationNumber } from '@/shared/gerovault';
import { testAccounts } from '@/shared/gerovault/__fixtures__/manifest';
import { clearDbCache } from '@/db/wallet-db';
import { vaultStore } from '@/db/vaultStore';
import { keylessVaultStore } from '@/db/keylessVaultStore';
import { Blockchain, Network, WalletType, type Wallet } from '@/models/types';
import { OwnAccountKeyError } from '@/modules/gerovault/create/ownAccountKeyFlow';
import { FakeSync } from './__fixtures__/fakeSync';
import { createInviteApi } from './inviteApi';
import { cip8AttestationOf, type VaultIndexChooser, type VaultKeyMaterial } from './inviteKeys';
import { createInviteRecords, memoryInviteKv, type StoredSetup } from './inviteRecords';
import { KEYLESS_SIGN_WAIT_MS, createInviteService, type InviteService, type SetupViewModel } from './inviteService';

const NETWORK = 'cardano-preprod';
const fixed = (label: string, n = 32) => blake2b(new TextEncoder().encode(`keyless spec|${label}`), { dkLen: n });
const credentialOf = (label: string) => bytesToHex(fixed(`stake ${label}`, 28));

let accounts: Bip32PrivateKey[];
beforeAll(async () => {
  await ready();
  accounts = await testAccounts();
});

const ADAM = 643201;
const DANA = 643202;
const YUVAL = 643203;
const VIEWER = 643204;
const PROPOSER = 643205;
const ACCOUNT_OF: Record<number, number> = { [ADAM]: 0, [DANA]: 1, [YUVAL]: 2 };
const NAMES: Record<number, string> = { [ADAM]: 'Adam', [DANA]: 'Dana', [YUVAL]: 'Yuval', [VIEWER]: 'Accountant', [PROPOSER]: 'Bookkeeper' };
const RIGHT = { password: 'right' };

async function material(walletId: number, chooseOrIndex: number | VaultIndexChooser): Promise<VaultKeyMaterial> {
  const account = accounts[ACCOUNT_OF[walletId]];
  const accountKey = multisigAccountPublicKey(account.toPublic().hex());
  // The service hands over a chooser for a new index (#1893), as the worker's `openVaultKey` takes it.
  const index = typeof chooseOrIndex === 'function' ? await chooseOrIndex(accountKey) : chooseOrIndex;
  const keys = await deriveVaultPublicKeys(await deriveRoleKeys(accountKey), index);
  const credential = (await vaultKeyHashes(keys)).payment;
  const signer = account.derive([0, index]).toRawKey();
  return {
    index, accountKey: account.toPublic().hex(), payment: keys.payment, stake: keys.stake, credential,
    attest: async subject => cip8AttestationOf(signer, credential, subject),
    drepKey: '00'.repeat(32), proveDRepKey: async () => ({ v: 1, possession: '00'.repeat(64) }), wipe: () => undefined,
  };
}

interface Device {
  name: string;
  walletId: number;
  service: InviteService;
  kv: ReturnType<typeof memoryInviteKv>;
  opened: number;
  /** A new service over the same private store: a worker restart (keys closed). */
  restart(): void;
}

let clock = 1_791_000_000_000;
let sync: FakeSync;
let seed = 0;

function device(walletId: number): Device {
  const name = NAMES[walletId].toLowerCase();
  const kv = memoryInviteKv();
  const records = createInviteRecords(kv);
  const wallets: Record<number, Wallet> = { [walletId]: { id: walletId, name: NAMES[walletId], chain: Blockchain.CARDANO, network: Network.PREPROD, type: WalletType.Normal, encryptionMethod: 'password' } as Wallet };
  sync.device(name, { links: [`${NETWORK}|${credentialOf(NAMES[walletId])}`] });
  const d: Device = { name, walletId, kv, opened: 0, service: undefined as unknown as InviteService, restart: () => { d.service = build(); } };
  const build = (): InviteService => createInviteService({
    api: createInviteApi(sync.transport(name, async () => (await records.deviceKey())?.publicKey ?? null)),
    records,
    keys: {
      open: async (id, auth, index) => {
        d.opened++;
        if (auth.password !== 'right') throw new OwnAccountKeyError('wrong-password');
        return material(id, index);
      },
    },
    wallets: { all: async () => wallets, stakeCredential: w => credentialOf(w.name), backedUp: async () => true, contactCredentials: async () => new Set<string>() },
    vaultIndexes: id => vaultStore.indexes(id),
    keyGroup: async () => [],
    // No vault keys of these wallets are registered on chain (#1893's index scan).
    registeredKeyHashes: async () => new Set<string>(),
    vaults: vaultStore,
    keylessVaults: keylessVaultStore,
    resolveHandle: async () => null,
    random: n => fixed(`${name} random ${++seed}`, n),
    now: () => clock,
    onDeviceKeyCreated: () => { void records.deviceKey().then(k => sync.device(name, { inviteKey: k?.publicKey })); },
  });
  d.service = build();
  return d;
}

beforeEach(() => {
  clock += 60_000;
  sync = new FakeSync(() => clock);
});

afterEach(async () => {
  for (const id of [ADAM, DANA, YUVAL, VIEWER, PROPOSER]) {
    clearDbCache(id);
    await Dexie.delete(`wallet-${id}`);
  }
});

async function start(adam: Device, owners: number): Promise<SetupViewModel> {
  return (await adam.service.startSetup({ walletId: ADAM, auth: RIGHT, name: 'Ops treasury', owners, threshold: 2 })).setup;
}

async function joinByName(adam: Device, who: Device, setupId: string, n: number): Promise<void> {
  await who.service.status();
  await adam.service.invite({ setupId, n, stakeCredential: credentialOf(NAMES[who.walletId]) });
  const { invites } = await who.service.refreshInvites();
  await who.service.accept({ ref: invites.find(i => i.setupId === setupId && i.source === 'mailbox')!.ref, walletId: who.walletId, auth: RIGHT });
}

/** The initiator makes a role link; the keyless device opens it and joins with no key. */
async function joinKeyless(adam: Device, who: Device, setupId: string, role: 'viewer' | 'proposer', admit = true): Promise<string> {
  await who.service.status();
  const { url } = await adam.service.link({ setupId, kind: 'link', role });
  const opened = await who.service.openLink({ text: url });
  expect(opened.role).toBe(role);
  const joined = await who.service.joinKeyless({ ref: opened.ref, walletId: who.walletId, label: NAMES[who.walletId] });
  expect(joined.keylessJoin).toMatchObject({ role, status: 'waiting' });
  // The initiator sees the joiner and ticks it (fail closed: an unticked joiner is never admitted).
  const seen = await adam.service.refreshSetup({ setupId });
  const k = seen.keyless?.find(x => x.label === NAMES[who.walletId]);
  if (k && admit) await adam.service.admitKeyless({ setupId, deviceId: k.deviceId, admit: true });
  return opened.ref;
}

const keylessOf = (cbor: string) => {
  const decoded = decodeManifest(cbor);
  if (!decoded.ok) throw new Error('fixture: manifest');
  return { viewers: decoded.manifest.roles.viewers.flatMap(e => e.devices.map(d => d.label)), proposers: (decoded.manifest.roles.proposers ?? []).flatMap(e => e.devices.map(d => d.label)) };
};

describe('viewers and proposers at setup (GV-153)', () => {
  it('joins a viewer and a proposer with no key, has the cosigner admit the proposer, and keeps the vault on every device', async () => {
    const [adam, dana, viewer, proposer] = [device(ADAM), device(DANA), device(VIEWER), device(PROPOSER)];
    const setup = await start(adam, 2);
    await joinKeyless(adam, viewer, setup.setupId, 'viewer');
    await joinKeyless(adam, proposer, setup.setupId, 'proposer');
    await joinByName(adam, dana, setup.setupId, 0);

    // Every owner joined: a bindings round runs, two owners notwithstanding, and nobody's key opened but the owners'.
    const round = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(round.relay?.status).toBe('bindings');
    expect(round.keyless?.map(k => [k.role, k.label, k.status])).toEqual([['viewer', 'Accountant', 'joined'], ['proposer', 'Bookkeeper', 'joined']]);
    expect(viewer.opened + proposer.opened).toBe(0);

    // Dana is asked to admit the proposer, and nothing goes before she approves.
    const asked = (await dana.service.refreshInvites()).invites.find(i => i.join)!;
    expect(asked.join).toMatchObject({ link: 'needsApproval', proposersToAdmit: [{ label: 'Bookkeeper' }] });
    const danaBindings = () => sync.calls.filter(c => c.device === 'dana' && c.method === 'POST' && /\/responses$/.test(c.path) && (c.body as { kind?: string } | undefined)?.kind === 'binding');
    await dana.service.syncStates();
    expect(danaBindings()).toHaveLength(0);
    // Approving the round without naming anyone admits nobody (fail closed): she names the proposer.
    await dana.service.linkDevice({ ref: asked.ref, auth: RIGHT, admit: asked.join!.proposersToAdmit!.map(p => p.deviceId) });
    expect(danaBindings()).toHaveLength(1);

    // The keyless devices sign their bindings.
    await viewer.service.syncStates();
    await proposer.service.syncStates();
    const [viewerJoin] = (await viewer.service.refreshInvites()).invites;
    expect(viewerJoin.keylessJoin?.status).toBe('signed');

    // Adam takes them: both are ready, so the final manifest holds both.
    const final = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(final.relay?.status).toBe('final');
    expect(final.keyless?.map(k => k.status)).toEqual(['included', 'included']);
    expect(keylessOf(final.relay!.manifest!)).toEqual({ viewers: ['Accountant'], proposers: ['Bookkeeper'] });

    // Dana keeps the vault with them; each keyless device keeps a keyless record, not yet verified.
    await dana.service.syncStates();
    expect(keylessOf((await vaultStore.get(DANA, final.relay!.vaultId!))!.manifest!.cbor)).toEqual({ viewers: ['Accountant'], proposers: ['Bookkeeper'] });
    await viewer.service.syncStates();
    await proposer.service.syncStates();
    const kept = (await keylessVaultStore.get(VIEWER, final.relay!.vaultId!))!;
    expect(kept).toMatchObject({ role: 'viewer', name: 'Ops treasury' });
    expect(kept.verified).toBeUndefined();
    expect((await keylessVaultStore.get(PROPOSER, final.relay!.vaultId!))?.role).toBe('proposer');
    expect((await viewer.service.refreshInvites()).invites[0].keylessJoin?.status).toBe('done');

    // The number read with the inviter verifies it, for this manifest.
    const number = await viewer.service.keylessNumber({ walletId: VIEWER, vaultId: kept.vaultId });
    const decoded = decodeManifest(final.relay!.manifest!);
    expect(decoded.ok && number.groups).toEqual(decoded.ok ? verificationNumber(decoded.manifest) : []);
    expect(number.verified).toBe(false);
    await viewer.service.confirmKeylessNumber({ walletId: VIEWER, vaultId: kept.vaultId });
    expect((await viewer.service.keylessNumber({ walletId: VIEWER, vaultId: kept.vaultId })).verified).toBe(true);
    expect(viewer.opened + proposer.opened).toBe(0);
  });

  it('waits for keyless joiners, then finishes without the one that never signed', async () => {
    const [adam, dana, viewer, proposer] = [device(ADAM), device(DANA), device(VIEWER), device(PROPOSER)];
    const setup = await start(adam, 2);
    await joinKeyless(adam, viewer, setup.setupId, 'viewer');
    await joinKeyless(adam, proposer, setup.setupId, 'proposer');
    await joinByName(adam, dana, setup.setupId, 0);
    await adam.service.refreshSetup({ setupId: setup.setupId });
    const asked = (await dana.service.refreshInvites()).invites.find(i => i.join)!;
    await dana.service.linkDevice({ ref: asked.ref, auth: RIGHT, admit: asked.join!.proposersToAdmit!.map(p => p.deviceId) });
    await viewer.service.syncStates();
    // The proposer's device never answers. The round waits for it.
    const waiting = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(waiting.relay).toMatchObject({ status: 'bindings', keylessWaiting: 1 });
    expect(waiting.keyless?.map(k => k.status)).toEqual(['ready', 'joined']);

    // After the wait the final manifest is built with whoever is ready, and the proposer is told.
    clock += KEYLESS_SIGN_WAIT_MS + 1;
    const final = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(final.relay?.status).toBe('final');
    expect(final.keyless?.map(k => k.status)).toEqual(['included', 'leftOut']);
    expect(keylessOf(final.relay!.manifest!)).toEqual({ viewers: ['Accountant'], proposers: [] });
    await proposer.service.syncStates();
    await proposer.service.syncStates();
    expect((await proposer.service.refreshInvites()).invites[0].keylessJoin?.status).toBe('leftOut');
    expect(await keylessVaultStore.get(PROPOSER, final.relay!.vaultId!)).toBeUndefined();
  });

  it('lets an owner decline to admit a proposer, and the initiator finish now', async () => {
    const [adam, dana, proposer] = [device(ADAM), device(DANA), device(PROPOSER)];
    const setup = await start(adam, 2);
    await joinKeyless(adam, proposer, setup.setupId, 'proposer');
    await joinByName(adam, dana, setup.setupId, 0);
    await adam.service.refreshSetup({ setupId: setup.setupId });
    const asked = (await dana.service.refreshInvites()).invites.find(i => i.join)!;
    // Dana approves the round without naming the proposer: only Adam admitted it, below the threshold of 2.
    await dana.service.linkDevice({ ref: asked.ref, auth: RIGHT });
    await proposer.service.syncStates();
    const signed = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(signed.keyless?.[0]).toMatchObject({ status: 'signed', admittedBy: 1 });
    expect(signed.relay?.status).toBe('bindings');
    const finished = await adam.service.finishSetupNow({ setupId: setup.setupId });
    expect(finished.relay?.status).toBe('final');
    expect(finished.keyless?.[0].status).toBe('leftOut');
    // An admit list naming someone the state did not name is refused.
    expect(await dana.service.linkDevice({ ref: asked.ref, auth: RIGHT, admit: ['ab'.repeat(16)] }).then(() => 'ok', (e: { code?: string }) => e.code)).toBe('INVALID_INPUT');
  });

  it('keeps a role link and an owner invitation apart, one device in one role, and closes to keyless joiners once the round starts', async () => {
    const [adam, dana, viewer] = [device(ADAM), device(DANA), device(VIEWER)];
    const setup = await start(adam, 2);
    await dana.service.status();
    // A viewer's link is not answered as an owner's.
    const { url } = await adam.service.link({ setupId: setup.setupId, kind: 'link', role: 'viewer' });
    const asViewer = await dana.service.openLink({ text: url });
    const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code);
    expect(await code(dana.service.accept({ ref: asViewer.ref, walletId: DANA, auth: RIGHT }))).toBe('WRONG_ROLE');
    expect(dana.opened).toBe(0);
    // Joined as an owner by name, the same device cannot also join as the viewer.
    await joinByName(adam, dana, setup.setupId, 0);
    expect(await code(dana.service.joinKeyless({ ref: asViewer.ref, walletId: DANA }))).toBe('DEVICE_ALREADY_JOINED');
    // The round started: no more keyless invitations.
    await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(await code(adam.service.link({ setupId: setup.setupId, kind: 'link', role: 'proposer' }))).toBe('KEYLESS_CLOSED');
    // The round started: the viewer link was withdrawn, so a late viewer cannot even open it.
    await viewer.service.status();
    expect(await code(viewer.service.openLink({ text: url }))).not.toBe('ok');
    const stored = await createInviteRecords(adam.kv).setup(setup.setupId) as StoredSetup;
    expect(stored.relay?.status).toBe('final');
    expect(stored.links.find(l => l.role === 'viewer')?.state).toBe('withdrawn');
  });

  it('answers an owner’s invitation only with a key, and tells keyless joiners of a cancel', async () => {
    const [adam, yuval, viewer] = [device(ADAM), device(YUVAL), device(VIEWER)];
    const setup = await start(adam, 3);
    const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code);
    await yuval.service.status();
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Yuval') });
    const [invitation] = (await yuval.service.refreshInvites()).invites;
    expect(invitation.role).toBeUndefined();
    expect(await code(yuval.service.joinKeyless({ ref: invitation.ref, walletId: YUVAL }))).toBe('WRONG_ROLE');

    const ref = await joinKeyless(adam, viewer, setup.setupId, 'viewer');
    await adam.service.refreshSetup({ setupId: setup.setupId });
    await adam.service.cancelSetup({ setupId: setup.setupId });
    await viewer.service.syncStates();
    const told = await viewer.service.getReceived({ ref });
    // As for an owner who joined: the join ends as cancelled, proven by the link's revoke secret.
    expect(told).toMatchObject({ state: 'cancelled', revokedByInviter: true });
  });

  it('takes no second device with the same keys, tells it, and lets the initiator remove a joiner before the round', async () => {
    const [adam, viewer, proposer] = [device(ADAM), device(VIEWER), device(PROPOSER)];
    const setup = await start(adam, 3);
    const viewerRef = await joinKeyless(adam, viewer, setup.setupId, 'viewer');
    // A second extension with the viewer's very device keys (a copied profile) answers a proposer link.
    for (const [key, value] of viewer.kv.map) if (/device|Device/.test(key)) proposer.kv.map.set(key, value);
    sync.device('bookkeeper', { inviteKey: (await createInviteRecords(viewer.kv).deviceKey())!.publicKey });
    const { url } = await adam.service.link({ setupId: setup.setupId, kind: 'link', role: 'proposer' });
    const twin = await proposer.service.openLink({ text: url });
    await proposer.service.joinKeyless({ ref: twin.ref, walletId: PROPOSER });
    const seen = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(seen.keyless?.map(k => k.role)).toEqual(['viewer']);
    // The twin is told it was not taken (a cancel proven by its link's revoke secret).
    await proposer.service.syncStates();
    expect(await proposer.service.getReceived({ ref: twin.ref })).toMatchObject({ state: 'cancelled', revokedByInviter: true });

    // The initiator removes the viewer before the round: it is told too.
    const removed = await adam.service.removeKeyless({ setupId: setup.setupId, deviceId: seen.keyless![0].deviceId });
    expect(removed.keyless ?? []).toEqual([]);
    await viewer.service.syncStates();
    expect(await viewer.service.getReceived({ ref: viewerRef })).toMatchObject({ state: 'cancelled', revokedByInviter: true });
  });

  it('runs a three-owner round with a proposer, the admission riding on a real BINDING, across a worker restart', async () => {
    const [adam, dana, yuval, proposer] = [device(ADAM), device(DANA), device(YUVAL), device(PROPOSER)];
    const setup = await start(adam, 3);
    await joinKeyless(adam, proposer, setup.setupId, 'proposer');
    await joinByName(adam, dana, setup.setupId, 0);
    await joinByName(adam, yuval, setup.setupId, 1);
    expect((await adam.service.refreshSetup({ setupId: setup.setupId })).relay?.status).toBe('bindings');
    // Dana approves with her key (her binding is made now) and admits the proposer; Yuval approves without admitting.
    const danaAsk = (await dana.service.refreshInvites()).invites.find(i => i.join)!;
    expect(danaAsk.join?.link).toBe('needsApproval');
    // A wrong password stores nothing: the proposer is still shown to admit.
    await dana.service.linkDevice({ ref: danaAsk.ref, auth: { password: 'wrong' }, admit: danaAsk.join!.proposersToAdmit!.map(p => p.deviceId) }).catch(() => undefined);
    expect((await dana.service.getReceived({ ref: danaAsk.ref })).join?.proposersToAdmit).toHaveLength(1);
    await dana.service.linkDevice({ ref: danaAsk.ref, auth: RIGHT, admit: danaAsk.join!.proposersToAdmit!.map(p => p.deviceId) });
    const yuvalAsk = (await yuval.service.refreshInvites()).invites.find(i => i.join)!;
    await yuval.service.linkDevice({ ref: yuvalAsk.ref, auth: RIGHT });
    await proposer.service.syncStates();
    // The initiator's worker restarts between the round and the final manifest.
    adam.restart();
    const final = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(final.relay?.status).toBe('final');
    expect(final.keyless?.[0]).toMatchObject({ status: 'included', admittedBy: 2 });
    expect(keylessOf(final.relay!.manifest!).proposers).toEqual(['Bookkeeper']);
    await proposer.service.syncStates();
    expect((await keylessVaultStore.get(PROPOSER, final.relay!.vaultId!))?.role).toBe('proposer');
  });

  it('finishes a two-owner vault with a viewer only: the cosigner gets the final state, never a bindings one', async () => {
    const [adam, dana, viewer] = [device(ADAM), device(DANA), device(VIEWER)];
    const setup = await start(adam, 2);
    await joinKeyless(adam, viewer, setup.setupId, 'viewer');
    await joinByName(adam, dana, setup.setupId, 0);
    const round = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(round.relay).toMatchObject({ status: 'bindings', unsent: [] });
    await viewer.service.syncStates();
    const final = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(final.relay?.status).toBe('final');
    await dana.service.syncStates();
    const danaJoin = (await dana.service.refreshInvites()).invites.find(i => i.join)!;
    expect(danaJoin.join?.link).toBe('done');
    expect(keylessOf((await vaultStore.get(DANA, final.relay!.vaultId!))!.manifest!.cbor).viewers).toEqual(['Accountant']);
  });

  it('admits no joiner the initiator did not tick, even when it signed', async () => {
    const [adam, dana, viewer] = [device(ADAM), device(DANA), device(VIEWER)];
    const setup = await start(adam, 2);
    await joinKeyless(adam, viewer, setup.setupId, 'viewer', false);
    await joinByName(adam, dana, setup.setupId, 0);
    await adam.service.refreshSetup({ setupId: setup.setupId });
    await viewer.service.syncStates();
    const waiting = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(waiting.keyless?.[0]).toMatchObject({ status: 'signed', initiatorAdmits: false });
    expect((await adam.service.finishSetupNow({ setupId: setup.setupId })).keyless?.[0].status).toBe('leftOut');
    // Once the round started the tick cannot change.
    const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code);
    expect(await code(adam.service.admitKeyless({ setupId: setup.setupId, deviceId: waiting.keyless![0].deviceId, admit: true }))).toBe('KEYLESS_CLOSED');
  });
});
