// The background side of GeroVault invitations against a fake gero-sync: two devices, an
// initiator and a cosigner, run the whole remote, QR and link flows, and every answer that does
// not open and check is refused. Test keys only (the manifest specs' participants).
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Bip32PrivateKey, ready } from '@cardano-sdk/crypto';
import { blake2b } from '@noble/hashes/blake2.js';
import {
  acceptSubject,
  decodeSignedAccept,
  encodeSignedAccept,
  openForRecipient,
  sealForRecipients,
} from '@/shared/gerovault/invite';
import { bytesToHex, hexToBytes } from '@/shared/gerovault/cbor';
import { deriveRoleKeys, deriveVaultPublicKeys, multisigAccountPublicKey, vaultKeyHashes } from '@/shared/gerovault';
import { testAccounts } from '@/shared/gerovault/__fixtures__/manifest';
import { Blockchain, Network, WalletType, type Wallet } from '@/models/types';
import { OwnAccountKeyError } from '@/modules/gerovault/create/ownAccountKeyFlow';
import { LedgerVaultError } from '@/modules/gerovault/ledger/ledgerVaultRules';
import { FakeSync } from './__fixtures__/fakeSync';
import { createInviteApi } from './inviteApi';
import { cip8AttestationOf, type VaultIndexChooser, type VaultKeyMaterial } from './inviteKeys';
import { createInviteRecords, memoryInviteKv, type StoredSetup } from './inviteRecords';
import { InviteServiceError, createInviteService, type InviteService, type InviteServiceDeps } from './inviteService';
import type { VaultIndexRow } from '@/modules/gerovault/contracts';

const NETWORK = 'cardano-preprod';
const fixed = (label: string, n = 32) => blake2b(new TextEncoder().encode(`invite spec|${label}`), { dkLen: n });
const credentialOf = (label: string) => bytesToHex(fixed(`stake ${label}`, 28));

let accounts: Bip32PrivateKey[];
beforeAll(async () => {
  await ready();
  accounts = await testAccounts();
});

/** Wallet id -> test account: 1 Adam (initiator), 2 Dana, 3 Yuval, 4 Dana's second wallet. */
const ACCOUNT_OF: Record<number, number> = { 1: 0, 2: 1, 3: 2, 4: 3 };
const NAMES: Record<number, string> = { 1: 'Adam', 2: 'Dana', 3: 'Yuval', 4: 'Dana spare' };

function wallet(id: number, overrides: Partial<Wallet> = {}): Wallet {
  return { id, name: NAMES[id], chain: Blockchain.CARDANO, network: Network.PREPROD, type: WalletType.Normal, encryptionMethod: 'password', ...overrides } as Wallet;
}

/** The vault payment key of a test account at `index`, as the background would open it. */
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
  service: InviteService;
  kv: ReturnType<typeof memoryInviteKv>;
  backedUp: Set<number>;
  wallets: Record<number, Wallet>;
  opened: number;
}

let clock = 1_790_000_000_000;
const now = () => clock;
let sync: FakeSync;
let seed = 0;

function device(
  name: string,
  walletIds: number[],
  vaultIndexes: readonly VaultIndexRow[] = [],
  /** The other records of a wallet's recovery phrase; none unless a test stores a phrase twice. */
  keyGroup: (walletId: number) => Promise<readonly number[]> = async () => [],
  /** The registration scan's key hashes (`walletRegisteredKeyHashes`); none registered by default. */
  registeredKeyHashes: () => Promise<ReadonlySet<string>> = async () => new Set<string>(),
  /** Wraps the opened key (a Ledger's, GV-105). */
  wrap: (key: VaultKeyMaterial) => VaultKeyMaterial = key => key,
  /** More service dependencies (the release stage's count, GV-37). */
  extra: Partial<InviteServiceDeps> = {},
): Device {
  const kv = memoryInviteKv();
  const records = createInviteRecords(kv);
  const wallets: Record<number, Wallet> = Object.fromEntries(walletIds.map(id => [id, wallet(id)]));
  const backedUp = new Set(walletIds);
  const d: Device = { service: undefined as unknown as InviteService, kv, backedUp, wallets, opened: 0 };
  const transport = sync.transport(name, async () => (await records.deviceKey())?.publicKey ?? null);
  for (const id of walletIds) sync.device(name, { links: [`${NETWORK}|${credentialOf(NAMES[id])}`] });
  d.service = createInviteService({
    api: createInviteApi(transport),
    records,
    keys: {
      open: async (walletId, auth, index) => {
        if (auth.password !== 'right') throw new OwnAccountKeyError('wrong-password');
        d.opened++;
        return wrap(await material(walletId, index));
      },
    },
    wallets: {
      all: async () => d.wallets,
      stakeCredential: w => credentialOf(w.name),
      backedUp: async id => d.backedUp.has(id),
      contactCredentials: async () => new Set([credentialOf('Adam')]),
    },
    vaultIndexes: async () => vaultIndexes,
    keyGroup,
    registeredKeyHashes,
    resolveHandle: async () => null,
    random: n => fixed(`${name} random ${++seed}`, n),
    now,
    // PUT /device publishes the new key at once.
    onDeviceKeyCreated: () => { void records.deviceKey().then(k => sync.device(name, { inviteKey: k?.publicKey })); },
    ...extra,
  });
  return d;
}

const RIGHT = { password: 'right' };

async function startSetup(d: Device, owners = 2, threshold = 2) {
  return d.service.startSetup({ walletId: 1, auth: RIGHT, name: 'Ops petty cash', owners, threshold });
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (error) {
    if (error instanceof InviteServiceError) return error.code;
    throw error;
  }
  return 'resolved';
}

beforeEach(() => {
  clock = 1_790_000_000_000;
  sync = new FakeSync(now);
});

describe('index allocation and removed vaults (GV-90)', () => {
  it('never joins an invitation at the index of a vault removed from the wallet', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2], [{ vaultId: 'ab'.repeat(32), ownIndex: 1, status: 'removed' }]);
    await dana.service.status();
    const { setup } = await startSetup(adam);
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana'), label: 'Dana' });
    const { invites } = await dana.service.refreshInvites();
    const joined = await dana.service.accept({ ref: invites[0].ref, walletId: 2, auth: RIGHT, label: 'Dana' });
    expect(joined.join?.ownIndex).toBe(2);
  });
});

// The release stage's vault count (GV-37), counted in the worker's queue: a test stage of ONE vault on
// preprod, so the last place is taken by whichever operation reaches the queue first.
describe('the release stage count', () => {
  const noVaults = { list: async () => [], get: async () => undefined, addCandidate: vi.fn(), accept: vi.fn(), update: vi.fn() };
  const oneVault = { stageLimit: (network: string) => (network === 'preprod' ? 1 : null), vaults: noVaults } as unknown as Partial<InviteServiceDeps>;
  const staged = (name: string, ids: number[]) => device(name, ids, [], undefined, undefined, undefined, oneVault);

  it('lets only one of two setups started at once take the last place (review 2, finding 1)', async () => {
    const adam = staged('adam', [1]);
    const codes = await Promise.all([code(startSetup(adam)), code(startSetup(adam))]);
    expect(codes.sort()).toEqual(['STAGE_FULL', 'resolved']);
  });

  it('lets only one of two invitations joined at once take the last place (review 2, finding 1)', async () => {
    const adam = device('adam', [1]);
    const dana = staged('dana', [2]);
    await dana.service.status();
    for (let i = 0; i < 2; i++) {
      const { setup } = await startSetup(adam);
      await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana'), label: 'Dana' });
    }
    const { invites } = await dana.service.refreshInvites();
    expect(invites).toHaveLength(2);
    const codes = await Promise.all(invites.map(i => code(dana.service.accept({ ref: i.ref, walletId: 2, auth: RIGHT, label: 'Dana' }))));
    expect(codes.sort()).toEqual(['STAGE_FULL', 'resolved']);
  });

  it('gives page reservations out one at a time, and takes one back when released', async () => {
    const adam = staged('adam', [1]);
    const [a, b] = await Promise.all([adam.service.stageReserve({ network: 'preprod' }), adam.service.stageReserve({ network: 'preprod' })]);
    expect([a.answer.ok, b.answer.ok].sort()).toEqual([false, true]);
    const held = a.token ?? b.token;
    await adam.service.stageRelease({ token: held });
    expect((await adam.service.stageCheck({ network: 'preprod' })).ok).toBe(true);
  });

  it('never gives the last place twice while a page writes its vault and releases (review 3, finding 1)', async () => {
    const stored: { vaultId: string; network: string; status: string }[] = [];
    let open = () => undefined as void;
    const gate = new Promise<void>(resolve => { open = resolve; });
    let read = () => undefined as void;
    const asked = new Promise<void>(resolve => { read = resolve; });
    let holdNext = false;
    const vaults = {
      ...noVaults,
      list: async () => {
        const rows = [...stored];
        if (holdNext) { holdNext = false; read(); await gate; }
        return rows;
      },
    };
    const adam = device('adam', [1], [], undefined, undefined, undefined, { ...oneVault, vaults } as unknown as Partial<InviteServiceDeps>);
    const first = await adam.service.stageReserve({ network: 'preprod', adding: ['07'.repeat(32)] });
    expect(first.token).not.toBeNull();
    holdNext = true;
    const second = adam.service.stageReserve({ network: 'preprod', adding: ['08'.repeat(32)] });
    await asked;
    // The first page writes its vault and gives its place back; it is not kept waiting.
    stored.push({ vaultId: '07'.repeat(32), network: 'preprod', status: 'accepted' });
    expect(await adam.service.stageRelease({ token: first.token })).toEqual({ released: true });
    open();
    expect(await second).toMatchObject({ answer: { ok: false, reason: 'STAGE_FULL' }, token: null });
  });

  it('stops counting a setup once it expired (review 2, finding 2)', async () => {
    const adam = staged('adam', [1]);
    await startSetup(adam);
    expect(await code(startSetup(adam))).toBe('STAGE_FULL');
    clock += 8 * 86_400_000;
    expect(await code(startSetup(adam))).toBe('resolved');
  });

  it('refuses a request it cannot read', async () => {
    const adam = staged('adam', [1]);
    expect(await code(adam.service.stageCheck({ network: 'nowhere' }))).toBe('INVALID_INPUT');
    expect(await code(adam.service.stageReserve({ network: 'preprod', replacing: { kind: 'renewal', walletId: 1, vaultId: 'x' } }))).toBe('INVALID_INPUT');
    // A claim says what it replaces by: a change of owners by its start time (review 3, finding 2).
    expect(await code(adam.service.stageCheck({ network: 'preprod', replacing: { walletId: 1, vaultId: 'ab'.repeat(32) } }))).toBe('INVALID_INPUT');
    expect(await code(adam.service.stageCheck({ network: 'preprod', replacing: { kind: 'ownerChange', walletId: 1, vaultId: 'ab'.repeat(32) } }))).toBe('INVALID_INPUT');
    expect(await code(adam.service.stageCheck({ network: 'preprod', replacing: { kind: 'ownerChange', walletId: 1, vaultId: 'ab'.repeat(32), startedAt: 5 } }))).toBe('resolved');
  });
});

// One recovery phrase stored as two wallet records derives the same CIP-1854 keys at every index
// (GV-15): what one record's invitation holds is taken for the other record too.
describe('index allocation across the records of one recovery phrase', () => {
  // Wallets 2 (Dana) and 4 (Dana spare) are the same phrase here.
  const samePhrase = async (id: number): Promise<readonly number[]> => (id === 2 ? [4] : id === 4 ? [2] : []);
  const setupBy = (d: Device, walletId: number) => d.service.startSetup({ walletId, auth: RIGHT, name: 'Ops petty cash', owners: 2, threshold: 2 });
  const indexes = (rows: readonly { index: number }[]) => rows.map(r => r.index).sort((a, b) => a - b);

  it('gives the second record another index than the first record\'s open setup holds', async () => {
    const dana = device('dana', [2, 4], [], samePhrase);
    const first = await setupBy(dana, 2);
    const second = await setupBy(dana, 4);
    expect(first.setup.ownIndex).toBe(1);
    expect(second.setup.ownIndex).toBe(2);
    // Each hold names its setup: the create flow that runs a setup tells its own hold from the other record's.
    expect((await dana.service.holds({ walletId: 2 })).held).toEqual([
      { index: 1, kind: 'setup', setupId: first.setup.setupId },
      { index: 2, kind: 'setup', setupId: second.setup.setupId },
    ]);
    // And back: a third vault of the first record skips what the second record holds.
    expect((await setupBy(dana, 2)).setup.ownIndex).toBe(3);
    // Either record is told every index the phrase's invitations hold (what the create screen reads).
    expect(indexes((await dana.service.holds({ walletId: 2 })).held)).toEqual([1, 2, 3]);
    expect(indexes((await dana.service.holds({ walletId: 4 })).held)).toEqual([1, 2, 3]);
  });

  it('counts an invitation the other record joined, and a setup when joining', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2, 4], [], samePhrase);
    await dana.service.status();
    // The spare record starts a vault of its own: index 1.
    expect((await setupBy(dana, 4)).setup.ownIndex).toBe(1);
    // The first record joins Adam's vault: not at index 1.
    const { setup } = await startSetup(adam);
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana'), label: 'Dana' });
    const { invites } = await dana.service.refreshInvites();
    const joined = await dana.service.accept({ ref: invites[0].ref, walletId: 2, auth: RIGHT, label: 'Dana' });
    expect(joined.join?.ownIndex).toBe(2);
    // The join holds its index for the spare record's next vault too.
    expect((await setupBy(dana, 4)).setup.ownIndex).toBe(3);
    expect(indexes((await dana.service.holds({ walletId: 4 })).held)).toEqual([1, 2, 3]);
  });

  it('keeps two different phrases apart: each record starts at index 1', async () => {
    const dana = device('dana', [2, 4]);
    expect((await setupBy(dana, 2)).setup.ownIndex).toBe(1);
    expect((await setupBy(dana, 4)).setup.ownIndex).toBe(1);
    expect(indexes((await dana.service.holds({ walletId: 2 })).held)).toEqual([1]);
  });

  it('refuses the allocation when the records of the phrase cannot be read', async () => {
    const unreadable = device('dana', [2, 4], [], async () => { throw new Error('wallet list closed'); });
    expect(await code(setupBy(unreadable, 2))).toBe('INVALID_HISTORY');
    expect(await code(unreadable.service.holds({ walletId: 2 }))).toBe('INVALID_HISTORY');
    const malformed = device('dana2', [2, 4], [], async () => [Number.NaN]);
    expect(await code(setupBy(malformed, 2))).toBe('INVALID_HISTORY');

    // Joining an invitation allocates too.
    const adam = device('adam', [1]);
    const joiner = device('dana3', [2], [], async () => { throw new Error('wallet list closed'); });
    await joiner.service.status();
    const { setup } = await startSetup(adam);
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana'), label: 'Dana' });
    const { invites } = await joiner.service.refreshInvites();
    expect(await code(joiner.service.accept({ ref: invites[0].ref, walletId: 2, auth: RIGHT, label: 'Dana' }))).toBe('INVALID_HISTORY');
  });
});

// Another wallet of the same recovery phrase (Eternl, another Gero install) may already have put
// this wallet's keys at some index into a registered vault: that index is taken (onChainIndexes.ts).
describe('index allocation against the chain\'s registrations', () => {
  /** The payment key hash of a test account at `index`: what a registration's script would name. */
  const keyHashAt = async (walletId: number, index: number) => (await material(walletId, index)).credential;

  it('skips every index whose keys a registered vault already uses, when starting a setup', async () => {
    const registered = new Set([await keyHashAt(1, 1), await keyHashAt(1, 2)]);
    const adam = device('adam', [1], [], async () => [], async () => registered);
    const { setup } = await startSetup(adam);
    expect(setup.ownIndex).toBe(3);
  });

  it('skips them when joining an invitation too', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2], [], async () => [], async () => new Set([await keyHashAt(2, 1)]));
    await dana.service.status();
    const { setup } = await startSetup(adam);
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana'), label: 'Dana' });
    const { invites } = await dana.service.refreshInvites();
    const joined = await dana.service.accept({ ref: invites[0].ref, walletId: 2, auth: RIGHT, label: 'Dana' });
    expect(joined.join?.ownIndex).toBe(2);
  });

  it('chooses no index, and opens no key, when the chain cannot be read', async () => {
    const adam = device('adam', [1], [], async () => [], async () => { throw new Error('Nexus unreachable'); });
    expect(await code(startSetup(adam))).toBe('CHAIN_UNREADABLE');
    expect(adam.opened).toBe(0);
    expect((await adam.service.holds({ walletId: 1 })).held).toEqual([]);
  });

  it('says when trying again cannot help', async () => {
    const tooMany = Object.assign(new Error('More registrations than Nexus pages through'), { name: 'RegistrationScanError', code: 'TOO_MANY' });
    const adam = device('adam', [1], [], async () => [], async () => { throw tooMany; });
    expect(await code(startSetup(adam))).toBe('CHAIN_UNSUPPORTED');
    expect(adam.opened).toBe(0);
  });

  it('reads the chain outside the queue, so a slow first scan holds up no other operation', async () => {
    let release!: (set: ReadonlySet<string>) => void;
    const slow = new Promise<ReadonlySet<string>>(resolve => { release = resolve; });
    let calls = 0;
    const adam = device('adam', [1], [], async () => [], () => (++calls === 1 ? slow : Promise.resolve(new Set<string>())));
    const first = startSetup(adam);
    const second = await startSetup(adam);
    expect(second.setup.ownIndex).toBe(1);
    release(new Set<string>());
    expect((await first).setup.ownIndex).toBe(2);
  });

  it('still refuses what the device alone refuses before reading the chain', async () => {
    const scan = async () => { throw new Error('must not be asked'); };
    const unreadable = device('dana', [2], [], async () => { throw new Error('wallet list closed'); }, scan);
    expect(await code(unreadable.service.startSetup({ walletId: 2, auth: RIGHT, name: 'Ops petty cash', owners: 2, threshold: 2 }))).toBe('INVALID_HISTORY');
  });
});

describe('remote invitation, end to end', () => {
  it('invites by stake credential, the cosigner accepts, the slot fills with their vault keys only', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2]);
    await dana.service.status(); // the cosigner's device publishes its invite key

    const { setup, accountKey } = await startSetup(adam);
    expect(setup.ownIndex).toBe(1);
    expect(setup.signerReady).toBe(true);
    expect(accountKey).toMatch(/^[0-9a-f]{128}$/);
    const invited = await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana'), label: 'Dana' });
    expect(invited.slots[0]).toMatchObject({ status: 'waiting', label: 'Dana', verified: false });

    const { invites } = await dana.service.refreshInvites();
    expect(invites).toHaveLength(1);
    const view = invites[0];
    expect(view).toMatchObject({ state: 'open', known: true, network: 'preprod', vault: { name: 'Ops petty cash', threshold: 2, owners: 2 }, inviter: { label: 'Adam', credential: credentialOf('Adam') } });
    expect(view.wallets).toEqual([{ walletId: 2, name: 'Dana', addressed: true, backedUp: true }]);

    const joined = await dana.service.accept({ ref: view.ref, walletId: 2, auth: RIGHT, label: 'Dana' });
    expect(joined.state).toBe('accepted');
    expect(joined.join).toMatchObject({ walletId: 2, ownIndex: 1, verified: false });

    const after = await adam.service.refreshSetup({ setupId: setup.setupId });
    const danaKeys = await material(2, 1);
    expect(after.slots[0]).toMatchObject({ status: 'accepted', verified: false, accept: { label: 'Dana', via: 'invite', payment: danaKeys.payment, stake: danaKeys.stake, stakeCredential: credentialOf('Dana') } });
    expect(after.refused).toBe(0);
  });

  it('sends only the two vault keys of this vault: no account or role key in the ACCEPT', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2]);
    await dana.service.status();
    const { setup } = await startSetup(adam);
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    const [invite] = (await dana.service.refreshInvites()).invites;
    await dana.service.accept({ ref: invite.ref, walletId: 2, auth: RIGHT });

    const response = sync.setups.get(setup.setupId)!.responses[0];
    const replySecret = hexToBytes((await createInviteRecords(adam.kv).deviceKey())!.secret)!;
    const plain = openForRecipient('ACCEPT', hexToBytes(setup.setupId)!, response.delivery, replySecret);
    expect(plain.ok).toBe(true);
    const decoded = decodeSignedAccept((plain as { value: Uint8Array }).value);
    expect(decoded.ok).toBe(true);
    const body = (decoded as unknown as { value: { body: Record<string, unknown> } }).value.body;
    expect(Object.keys(body).sort()).toEqual(['acceptedAt', 'device', 'invite', 'label', 'network', 'setupId', 'stakeCredential', 'vaultKeys']);
    const text = bytesToHex((plain as { value: Uint8Array }).value);
    expect(text).not.toContain(accounts[1].toPublic().hex().slice(0, 64));
  });

  it('takes the next free index for each accepted invitation, and releases it when the setup is cancelled', async () => {
    const adam = device('adam', [1]);
    const yuval = device('yuval', [3]);
    const dana = device('dana', [2]);
    await dana.service.status();
    const first = (await startSetup(adam)).setup;
    await adam.service.invite({ setupId: first.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    const second = (await yuval.service.startSetup({ walletId: 3, auth: RIGHT, name: 'Trip fund', owners: 2, threshold: 2 })).setup;
    await yuval.service.invite({ setupId: second.setupId, n: 0, stakeCredential: credentialOf('Dana') });

    const { invites } = await dana.service.refreshInvites();
    expect(invites).toHaveLength(2);
    const joins = [];
    for (const i of invites) joins.push((await dana.service.accept({ ref: i.ref, walletId: 2, auth: RIGHT })).join!.ownIndex);
    expect(joins.sort()).toEqual([1, 2]);

    expect((await dana.service.holds({ walletId: 2 })).held.map(h => h.index).sort()).toEqual([1, 2]);

    // gero-sync cannot tell a joined cosigner that the setup was cancelled: the join holds its
    // index until the invitation's expiry, then releases it (a released index stays taken until a scan).
    await yuval.service.cancelSetup({ setupId: second.setupId });
    expect((await dana.service.refreshInvites()).invites.find(i => i.setupId === second.setupId)?.state).toBe('accepted');
    clock += 8 * 86_400_000;
    const refreshed = (await dana.service.refreshInvites()).invites;
    expect(refreshed.filter(i => i.state === 'cancelled')).toHaveLength(2);
    const holds = await dana.service.holds({ walletId: 2 });
    expect(holds.held).toEqual([]);
    expect(holds.released.map(r => r.index).sort()).toEqual([1, 2]);
  });

  it('declines with nothing about the wallet and shows Declined', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2]);
    await dana.service.status();
    const { setup } = await startSetup(adam);
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    const [invite] = (await dana.service.refreshInvites()).invites;
    expect((await dana.service.decline({ ref: invite.ref })).state).toBe('declined');
    expect(dana.opened).toBe(0);
    const after = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(after.slots[0].status).toBe('declined');
  });

  it('revokes: the cosigner sees who revoked it and can no longer accept', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2]);
    await dana.service.status();
    const { setup } = await startSetup(adam);
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    const [invite] = (await dana.service.refreshInvites()).invites;
    expect((await adam.service.revoke({ setupId: setup.setupId, n: 0 })).slots[0].status).toBe('revoked');
    const [revoked] = (await dana.service.refreshInvites()).invites;
    expect(revoked).toMatchObject({ state: 'revoked', revokedByInviter: true });
    expect(await code(dana.service.accept({ ref: invite.ref, walletId: 2, auth: RIGHT }))).toBe('REVOKED');
  });
});

describe('in person (QR) and by link', () => {
  it('joins by QR with the MAC, rotates the QR after the scan, and fills one card per scan', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2]);
    const yuval = device('yuval', [3]);
    const { setup } = await startSetup(adam, 3, 2);
    const qr = await adam.service.link({ setupId: setup.setupId, kind: 'qr' });
    expect(qr.payload.startsWith('gvi1')).toBe(true);
    expect(qr.expiresAt - clock).toBeLessThanOrEqual(600_000);

    const opened = await dana.service.openLink({ text: qr.payload });
    expect(opened).toMatchObject({ source: 'link', state: 'open', known: true, vault: { owners: 3 } });
    expect(opened.wallets.map(w => w.walletId)).toEqual([2]);
    await dana.service.accept({ ref: opened.ref, walletId: 2, auth: RIGHT, label: 'Dana' });
    const after = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(after.slots[0]).toMatchObject({ status: 'accepted', accept: { via: 'qr', label: 'Dana' } });
    expect(after.links.find(l => l.joinTokenHash === qr.joinTokenHash)?.state).toBe('used');

    // A second scan of the same, used code is refused; a new code fills the next card.
    expect(await code(yuval.service.openLink({ text: qr.payload }))).toBe('ALREADY_ANSWERED');
    const next = await adam.service.link({ setupId: setup.setupId, kind: 'qr' });
    expect(next.joinTokenHash).not.toBe(qr.joinTokenHash);
    const byYuval = await yuval.service.openLink({ text: next.url });
    await yuval.service.accept({ ref: byYuval.ref, walletId: 3, auth: RIGHT });
    const full = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(full.slots.map(s => s.status)).toEqual(['accepted', 'accepted']);
  });

  it('refuses an expired QR', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2]);
    const { setup } = await startSetup(adam);
    const qr = await adam.service.link({ setupId: setup.setupId, kind: 'qr' });
    clock += 601_000;
    expect(await code(dana.service.openLink({ text: qr.payload }))).toBe('EXPIRED');
  });
});

describe('fails closed', () => {
  async function invited() {
    const adam = device('adam', [1]);
    const dana = device('dana', [2]);
    await dana.service.status();
    const { setup } = await startSetup(adam);
    const view = await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    return { adam, dana, setup: view };
  }

  async function adamSetup(adam: Device): Promise<StoredSetup> {
    return (await createInviteRecords(adam.kv).setup((await adam.service.listSetups())[0].setupId))!;
  }

  it('refuses an ACCEPT signed by a key other than the vault keys it carries', async () => {
    const { adam, setup } = await invited();
    const stored = await adamSetup(adam);
    const replyKey = hexToBytes((await createInviteRecords(adam.kv).deviceKey())!.publicKey)!;
    const dana = await material(2, 1);
    const body = {
      network: NETWORK as 'cardano-preprod',
      setupId: hexToBytes(setup.setupId)!,
      invite: hexToBytes(stored.slots[0].invite!.digest)!,
      label: 'Dana',
      stakeCredential: hexToBytes(credentialOf('Dana'))!,
      vaultKeys: { payment: hexToBytes(dana.payment)!, stake: hexToBytes(dana.stake)! },
      device: { ed25519Pub: hexToBytes(dana.stake)!, x25519Pub: replyKey },
      acceptedAt: Math.floor(clock / 1000),
    };
    // Signed by Yuval's key over Dana's keys: the attestation names the wrong credential.
    const yuval = await material(3, 1);
    const sig = await yuval.attest(acceptSubject(body));
    const sealed = sealForRecipients('ACCEPT', body.setupId, encodeSignedAccept(body, sig), [{ slot: 0, key: replyKey }], {
      contentKey: fixed('k'), nonce: fixed('n', 24), wraps: [{ ephemeralSecret: fixed('e'), nonce: fixed('w', 24) }],
    });
    sync.inject(setup.setupId, { kind: 'accept', inviteId: setup.slots[0].invite!.inviteId, delivery: { wrap: sealed.wraps[0], nonce: sealed.nonce, ciphertext: sealed.ciphertext } });
    const after = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(after.slots[0].status).toBe('waiting');
    expect(after.refused).toBe(1);
  });

  it('refuses a genuine ACCEPT replayed into another setup', async () => {
    const { adam, dana, setup } = await invited();
    const [invite] = (await dana.service.refreshInvites()).invites;
    await dana.service.accept({ ref: invite.ref, walletId: 2, auth: RIGHT });
    const genuine = sync.setups.get(setup.setupId)!.responses[0];
    const other = (await adam.service.startSetup({ walletId: 1, auth: RIGHT, name: 'Other', owners: 2, threshold: 2 })).setup;
    const otherView = await adam.service.invite({ setupId: other.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    sync.inject(other.setupId, { kind: 'accept', inviteId: otherView.slots[0].invite!.inviteId, delivery: genuine.delivery });
    const after = await adam.service.refreshSetup({ setupId: other.setupId });
    expect(after.slots[0].status).toBe('waiting');
    expect(after.refused).toBe(1);
  });

  it('refuses an invitation gero-sync files under another setup id', async () => {
    const { dana } = await invited();
    sync.listHook = (_d, rows) => rows.map(r => ({ ...r, setupId: 'ab'.repeat(16) }));
    const { invites, refused } = await dana.service.refreshInvites();
    expect(invites).toHaveLength(0);
    expect(refused).toBe(1);
  });

  it('refuses a decoy wrap handed to the wrong device', async () => {
    const { dana, setup } = await invited();
    const invite = sync.setups.get(setup.setupId)!.invites[0];
    // Slot 4 is a decoy: its wrap names a key that is not this device's.
    sync.listHook = (_d, rows) => rows.map(r => ({ ...r, delivery: { wrap: invite.wraps[4], nonce: invite.nonce, ciphertext: invite.ciphertext } }));
    const { invites, refused } = await dana.service.refreshInvites();
    expect(invites).toHaveLength(0);
    expect(refused).toBe(1);
  });

  it('stops on a directory with an unusable key', async () => {
    const adam = device('adam', [1]);
    const { setup } = await startSetup(adam);
    const api = (sync as unknown as { route: (...a: unknown[]) => unknown });
    const route = api.route.bind(sync);
    api.route = (device: unknown, method: unknown, path: unknown, body: unknown) => {
      const out = route(device, method, path, body) as Record<string, unknown>;
      if (path === '/vault-invites/recipients') return { ...out, entries: (out['entries'] as { slot: number }[]).map(e => (e.slot === 2 ? { slot: 2, inviteKey: '00'.repeat(32) } : e)) };
      return out;
    };
    expect(await code(adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') }))).toBe('BROKEN_SERVER');
  });

  it('refuses to accept an expired invitation, from the wrong wallet, without a backup, or with the wrong password', async () => {
    const { dana } = await invited();
    dana.wallets[4] = wallet(4);
    const [invite] = (await dana.service.refreshInvites()).invites;
    expect(await code(dana.service.accept({ ref: invite.ref, walletId: 4, auth: RIGHT }))).toBe('NOT_ADDRESSED');
    dana.backedUp.delete(2);
    expect(await code(dana.service.accept({ ref: invite.ref, walletId: 2, auth: RIGHT }))).toBe('NOT_BACKED_UP');
    dana.backedUp.add(2);
    expect(await code(dana.service.accept({ ref: invite.ref, walletId: 2, auth: { password: 'wrong' } }))).toBe('WRONG_PASSWORD');
    dana.wallets[2] = wallet(2, { network: Network.MAINNET });
    expect(await code(dana.service.accept({ ref: invite.ref, walletId: 2, auth: RIGHT }))).toBe('WRONG_NETWORK');
    dana.wallets[2] = wallet(2);
    clock += 8 * 86_400_000;
    expect(await code(dana.service.accept({ ref: invite.ref, walletId: 2, auth: RIGHT }))).toBe('EXPIRED');
    // Nothing was taken: no index is held by the failed attempts.
    expect((await dana.service.holds({ walletId: 2 })).held).toEqual([]);
  });

  it('refuses the same vault keys twice', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2]);
    const { setup } = await startSetup(adam, 3, 2);
    const qr = await adam.service.link({ setupId: setup.setupId, kind: 'link' });
    const opened = await dana.service.openLink({ text: qr.url });
    await dana.service.accept({ ref: opened.ref, walletId: 2, auth: RIGHT });
    const first = sync.setups.get(setup.setupId)!.responses[0];
    // The same answer filed again under a second link: a duplicate, never a second cosigner.
    sync.inject(setup.setupId, { kind: 'accept', joinTokenHash: first.joinTokenHash, delivery: first.delivery });
    const after = await adam.service.refreshSetup({ setupId: setup.setupId });
    expect(after.slots.filter(s => s.status === 'accepted')).toHaveLength(1);
  });

  it('needs the password again once the signer has timed out', async () => {
    const adam = device('adam', [1]);
    const { setup } = await startSetup(adam);
    clock += 31 * 60_000;
    expect(await code(adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') }))).toBe('LOCKED');
    expect(await code(adam.service.unlockSetup({ setupId: setup.setupId, auth: { password: 'wrong' } }))).toBe('WRONG_PASSWORD');
    expect((await adam.service.unlockSetup({ setupId: setup.setupId, auth: RIGHT })).setup.signerReady).toBe(true);
  });

  it('lists the pending setups when the device holds too many', async () => {
    const adam = device('adam', [1]);
    for (let i = 0; i < 10; i++) await adam.service.startSetup({ walletId: 1, auth: RIGHT, name: `Vault ${i}`, owners: 2, threshold: 2 });
    try {
      await startSetup(adam);
      expect.unreachable();
    } catch (error) {
      expect((error as InviteServiceError).code).toBe('TOO_MANY_PENDING');
      expect(((error as InviteServiceError).details?.['open'] as unknown[]).length).toBe(10);
    }
  });
});

describe('push text', () => {
  it('names who invited and to which vault, and who joined', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2]);
    await dana.service.status();
    const { setup } = await startSetup(adam);
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    const pushed = await dana.service.forPush('vault_invite', setup.setupId);
    expect(pushed).toMatchObject({ kind: 'invite', inviter: 'Adam', vault: 'Ops petty cash', known: true });
    await dana.service.accept({ ref: (pushed as { ref: string }).ref, walletId: 2, auth: RIGHT, label: 'Dana' });
    expect(await adam.service.forPush('vault_response', setup.setupId)).toMatchObject({ kind: 'joined', cosigner: 'Dana', vault: 'Ops petty cash' });
    expect(await dana.service.forPush('vault_invite', 'cd'.repeat(16))).toBeNull();
  });
});

describe('a bell row of an invitation', () => {
  it('waits while the invitation is open, and no longer once it is answered or expired', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2]);
    await dana.service.status();
    const { setup } = await startSetup(adam);
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    const [invite] = (await dana.service.refreshInvites()).invites;
    expect(await dana.service.inboxNeedsYou(invite.ref)).toBe(true);
    expect(await dana.service.inboxNeedsYou('unknown-ref')).toBe(false);
    expect(await dana.service.inboxNeedsYou(7)).toBe(false);

    clock += 8 * 86_400_000;
    expect(await dana.service.inboxNeedsYou(invite.ref)).toBe(false);
  });

  it('no longer waits once this device accepted', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2]);
    await dana.service.status();
    const { setup } = await startSetup(adam);
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    const [invite] = (await dana.service.refreshInvites()).invites;
    await dana.service.accept({ ref: invite.ref, walletId: 2, auth: RIGHT });
    expect(await dana.service.inboxNeedsYou(invite.ref)).toBe(false);
  });
});

describe('a vault key held on a Ledger (GV-105)', () => {
  const refusing = (key: VaultKeyMaterial): VaultKeyMaterial => ({
    ...key,
    attest: async () => { throw new LedgerVaultError('LEDGER_WRONG_DEVICE'); },
  });

  it('sends no ACCEPT when the device attestation is not by this participant', async () => {
    const adam = device('adam', [1]);
    const dana = device('dana', [2], [], async () => [], undefined, refusing);
    await dana.service.status();
    const { setup } = await startSetup(adam);
    await adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') });
    const [invite] = (await dana.service.refreshInvites()).invites;
    const thrown = await dana.service.accept({ ref: invite.ref, walletId: 2, auth: RIGHT }).catch((e: unknown) => e);
    expect((thrown as LedgerVaultError).code).toBe('LEDGER_WRONG_DEVICE');
    expect(sync.setups.get(setup.setupId)!.responses).toHaveLength(0);
    expect((await dana.service.getReceived({ ref: invite.ref })).state).toBe('open');
  });

  it('asks for the Ledger again once the page that reached it is gone', async () => {
    let connected = true;
    const adam = device('adam', [1], [], async () => [], undefined, key => ({ ...key, live: () => connected }));
    const { setup } = await startSetup(adam);
    expect(setup.signerReady).toBe(true);
    connected = false;
    expect(await code(adam.service.invite({ setupId: setup.setupId, n: 0, stakeCredential: credentialOf('Dana') }))).toBe('LOCKED');
    expect((await adam.service.getSetup({ setupId: setup.setupId })).signerReady).toBe(false);
  });
});
