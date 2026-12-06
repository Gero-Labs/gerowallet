// The create flow's state, driven end to end against the real vault store (fake IndexedDB) with
// test keys: template, unlock, cosigners, verify, save, and what each step refuses.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { effectScope, type EffectScope } from 'vue';
import { defaultBackupTime, deriveRoleKeys, deriveVaultKey, multisigAccountPublicKey, type MultisigAccountPublicKey } from '@/shared/gerovault';
import { testAccounts } from '@/shared/gerovault/__fixtures__/manifest';
import { clearDbCache } from '@/db/wallet-db';
import { vaultStore } from '@/db/vaultStore';
import { buildCreatedVault, firstManifest, ownVaultKeys, readCosigner, shareText, verificationView } from './createVault';
import { OwnAccountKeyError } from './ownAccountKeyFlow';
import { useCreateVault, type CreateVaultDeps } from './useCreateVault';
import { RESTART_SAVE_PROBLEMS, saveProblemKey } from './messages';

let accounts: MultisigAccountPublicKey[];
let texts: string[];

beforeAll(async () => {
  accounts = (await testAccounts()).map(a => multisigAccountPublicKey(a.toPublic().hex()));
  texts = await Promise.all(accounts.map(async (a, i) => shareText((await ownVaultKeys(a, { index: i + 1, reused: false })).encoded)));
});

let nextWallet = 429500;
const wallets: number[] = [];
const scopes: EffectScope[] = [];

afterEach(async () => {
  for (const scope of scopes.splice(0)) scope.stop();
  for (const id of wallets.splice(0)) {
    clearDbCache(id);
    await Dexie.delete(`wallet-${id}`);
  }
});

function start(overrides: Partial<CreateVaultDeps> = {}) {
  const walletId = nextWallet++;
  wallets.push(walletId);
  const unlockAccountKey = vi.fn(async (password: string) => {
    if (password !== 'right') throw new OwnAccountKeyError('wrong-password');
    return accounts[0];
  });
  const scope = effectScope();
  scopes.push(scope);
  const flow = scope.run(() => useCreateVault({
    store: vaultStore,
    walletId,
    network: 'preprod',
    unlockAccountKey,
    registeredKeyHashes: async () => new Set<string>(),
    now: () => 1_790_000_000_000,
    ...overrides,
  }))!;
  return { flow, walletId, unlockAccountKey };
}

/** Template 2 of 3, this wallet unlocked, and cosigners 1 and 2 entered as Gero wallets. */
async function readyToVerify(overrides: Partial<CreateVaultDeps> = {}) {
  const started = start(overrides);
  const { flow } = started;
  flow.template.name = 'Ops petty cash';
  flow.goToCosigners();
  await flow.unlock('right');
  const [first, second] = flow.drafts.value;
  flow.updateDraft(first.id, { label: 'Dana', keys: texts[1] });
  flow.updateDraft(second.id, { label: 'Yuval', keys: texts[2] });
  await vi.waitFor(() => expect(flow.cosignersReady.value).toBe(true));
  return started;
}

describe('template step', () => {
  it('keeps one cosigner row per owner other than this wallet', () => {
    const { flow } = start();
    expect(flow.step.value).toBe('template');
    expect(flow.drafts.value).toHaveLength(2);
    flow.setOwners(5);
    expect(flow.drafts.value).toHaveLength(4);
    flow.setThreshold(9);
    expect(flow.template.threshold).toBe(5);
    flow.setOwners(2);
    expect(flow.drafts.value).toHaveLength(1);
    expect(flow.template.threshold).toBe(2);
  });

  it('moves on only with the bounds kept and the all-owners warning acknowledged', () => {
    const { flow } = start();
    flow.setThreshold(3);
    expect(flow.templateIssue.value).toBe('NOT_ACKNOWLEDGED');
    flow.goToCosigners();
    expect(flow.step.value).toBe('template');
    flow.template.acknowledged = true;
    flow.goToCosigners();
    expect(flow.step.value).toBe('cosigners');
  });
});

describe('unlocking this wallet\'s keys', () => {
  it('derives the keys at the next free index and keeps nothing but public keys', async () => {
    const { flow } = start();
    await flow.unlock('right');
    expect(flow.own.value?.index).toBe(1);
    expect(flow.unlockProblem.value).toBeNull();
    expect(shareText(flow.own.value!.encoded)).toBe(texts[0]);
  });

  it('says why it could not, and can be tried again', async () => {
    const { flow, unlockAccountKey } = start();
    await flow.unlock('wrong');
    expect(flow.unlockProblem.value).toBe('wrong-password');
    expect(flow.own.value).toBeNull();
    await flow.unlock('right');
    expect(flow.own.value).not.toBeNull();
    expect(unlockAccountKey).toHaveBeenCalledTimes(2);
  });

  it('refuses before asking for the credential when the store cannot be read', async () => {
    const { flow, unlockAccountKey } = start({
      store: { ...vaultStore, indexes: async () => { throw new Error('broken'); } },
    });
    await flow.unlock('right');
    expect(flow.unlockProblem.value).toBe('STORE_UNAVAILABLE');
    expect(unlockAccountKey).not.toHaveBeenCalled();
  });

  // Another wallet of the same recovery phrase (Eternl, another Gero install) registered a vault
  // with this wallet's keys: those indexes are not given to a new vault.
  it('skips the indexes whose keys a registered vault already uses', async () => {
    const roles = await deriveRoleKeys(accounts[0]);
    const registered = new Set([(await deriveVaultKey(roles.payment, 1)).keyHash, (await deriveVaultKey(roles.stake, 2)).keyHash]);
    const { flow } = start({ registeredKeyHashes: async () => registered });
    await flow.unlock('right');
    expect(flow.unlockProblem.value).toBeNull();
    expect(flow.own.value?.index).toBe(3);
  });

  it('chooses no index while the chain cannot be checked, and asks again on the next try', async () => {
    const registeredKeyHashes = vi.fn()
      .mockRejectedValueOnce(new Error('Nexus unreachable'))
      .mockResolvedValue(new Set<string>());
    const { flow } = start({ registeredKeyHashes });
    await flow.unlock('right');
    expect(flow.unlockProblem.value).toBe('CHAIN_UNREADABLE');
    expect(flow.own.value).toBeNull();
    await flow.unlock('right');
    expect(flow.unlockProblem.value).toBeNull();
    expect(flow.own.value?.index).toBe(1);
    expect(registeredKeyHashes).toHaveBeenCalledWith('preprod');
  });

  it('says when trying again cannot help', async () => {
    const tooMany = Object.assign(new Error('More registrations than Nexus pages through'), { name: 'RegistrationScanError', code: 'TOO_MANY' });
    const { flow } = start({ registeredKeyHashes: async () => { throw tooMany; } });
    await flow.unlock('right');
    expect(flow.unlockProblem.value).toBe('CHAIN_UNSUPPORTED');
    expect(flow.own.value).toBeNull();
  });

  it('says a wrong password without waiting for the chain', async () => {
    const registeredKeyHashes = vi.fn(() => new Promise<ReadonlySet<string>>(() => undefined));
    const { flow } = start({ registeredKeyHashes });
    await flow.unlock('wrong');
    expect(flow.unlockProblem.value).toBe('wrong-password');
    expect(registeredKeyHashes).toHaveBeenCalledTimes(1);
  });
});

describe('cosigners step', () => {
  it('reads each row and refuses this wallet\'s own keys', async () => {
    const { flow } = start();
    flow.goToCosigners();
    await flow.unlock('right');
    const [first, second] = flow.drafts.value;
    flow.updateDraft(first.id, { label: 'Me again', keys: texts[0] });
    flow.updateDraft(second.id, { label: 'Yuval', keys: texts[2] });
    await vi.waitFor(() => expect(flow.readings.value.map(r => (r.ok === false ? r.problem : 'ok'))).toEqual(['SAME_AS_YOURS', 'ok']));
    expect(flow.cosignersReady.value).toBe(false);
    await flow.goToVerify();
    expect(flow.step.value).toBe('cosigners');
  });
});

describe('the vault address on chain', () => {
  async function verifyWith(reader: CreateVaultDeps['reader']) {
    const started = start({ reader });
    const { flow } = started;
    flow.goToCosigners();
    await flow.unlock('right');
    const [first, second] = flow.drafts.value;
    flow.updateDraft(first.id, { label: 'Dana', keys: texts[1] });
    flow.updateDraft(second.id, { label: 'Yuval', keys: texts[2] });
    await vi.waitFor(() => expect(flow.cosignersReady.value).toBe(true));
    await flow.goToVerify();
    return flow;
  }

  it('reads the built vault\'s base address once, as a display', async () => {
    const history = vi.fn(async () => []);
    const flow = await verifyWith({ history });
    await vi.waitFor(() => expect(flow.addressActivity.value).toBe('none'));
    expect(history).toHaveBeenCalledWith(String(flow.vault.value!.addresses.base), { pageSize: 1 });
  });

  it('says when the address was used before, or could not be read, and saves either way', async () => {
    const used = await verifyWith({ history: async () => [{ txHash: 'ab'.repeat(32), blockHeight: 1, blockTime: 1 }] });
    await vi.waitFor(() => expect(used.addressActivity.value).toBe('used'));
    expect(await used.save()).not.toBeNull();
    const broken = await verifyWith({ history: async () => { throw new Error('offline'); } });
    await vi.waitFor(() => expect(broken.addressActivity.value).toBe('unreadable'));
  });

  it('does not read without a reader, and forgets the answer when going back', async () => {
    const none = await verifyWith(undefined);
    expect(none.addressActivity.value).toBe('unknown');
    const flow = await verifyWith({ history: async () => [] });
    await vi.waitFor(() => expect(flow.addressActivity.value).toBe('none'));
    flow.back();
    expect(flow.addressActivity.value).toBe('unknown');
  });
});

describe('verify and save', () => {
  it('builds the vault every cosigner builds, verifies, saves, and keeps later records', async () => {
    const { flow, walletId } = await readyToVerify();
    await flow.goToVerify();
    expect(flow.step.value).toBe('verify');
    const vault = flow.vault.value!;
    expect(flow.view.value?.groups).toHaveLength(8);
    expect(flow.verification.value).toMatchObject({ verified: 0, fundingOpen: false });

    // Cosigner 2's own device, built from the same keys, shows the QR this device scans.
    const theirCosigners = await Promise.all([texts[1], texts[0]].map(async (keys, i) => {
      const reading = await readCosigner({ source: 'gero', label: `Owner ${i}`, keys, index: '' });
      if (reading.ok === false) throw new Error(reading.problem);
      return reading.cosigner;
    }));
    const theirVault = await buildCreatedVault({
      network: 'preprod',
      template: { owners: 3, threshold: 2, acknowledged: false },
      own: await ownVaultKeys(accounts[2], { index: 3, reused: false }),
      cosigners: theirCosigners,
    });
    expect(theirVault.vaultId).toBe(vault.vaultId);
    const theirState = await firstManifest(theirVault, 1_790_000_500);
    if (theirState.ok === false) throw new Error(theirState.reason);
    const yuval = vault.cosigners.find(c => c.label === 'Yuval')!.hashes.payment;
    const dana = vault.cosigners.find(c => c.label === 'Dana')!.hashes.payment;
    expect(await flow.applyQr(yuval, 'not a code')).toBe('MALFORMED_QR');
    expect(await flow.applyQr(yuval, verificationView(theirState.manifest).qrPayload)).toBeUndefined();
    expect(flow.verification.value?.verified).toBe(1);

    const saved = await flow.save();
    expect(saved).toMatchObject({ status: 'accepted', name: 'Ops petty cash', ownIndex: 1 });
    expect(saved?.verifications.map(r => r.method)).toEqual(['qr']);

    await flow.confirmNumber(dana);
    expect(flow.verification.value?.verified).toBe(2);
    expect((await vaultStore.get(walletId, vault.vaultId))?.verifications.map(r => r.method).sort()).toEqual(['number', 'qr']);

    // Saved: the flow does not go back or save again.
    flow.back();
    expect(flow.step.value).toBe('verify');
    expect(await flow.save()).toBe(flow.saved.value);
  });

  it('drops the built vault and its records when going back', async () => {
    const { flow } = await readyToVerify();
    await flow.goToVerify();
    await flow.confirmNumber(flow.vault.value!.cosigners[0].hashes.payment);
    flow.back();
    expect(flow.step.value).toBe('cosigners');
    expect(flow.vault.value).toBeNull();
    expect(flow.records.value).toEqual([]);
  });

  it('keeps a record made after the save on screen when the store cannot write it, and says so', async () => {
    const failing = { ...vaultStore, update: async () => { throw Object.assign(new Error('x'), { code: 'STORE_UNAVAILABLE' }); } };
    const { flow } = start({ store: failing });
    flow.goToCosigners();
    await flow.unlock('right');
    const [a, b] = flow.drafts.value;
    flow.updateDraft(a.id, { label: 'Dana', keys: texts[1] });
    flow.updateDraft(b.id, { label: 'Yuval', keys: texts[2] });
    await vi.waitFor(() => expect(flow.cosignersReady.value).toBe(true));
    await flow.goToVerify();
    expect(await flow.save()).not.toBeNull();
    await flow.confirmNumber(flow.vault.value!.cosigners[0].hashes.payment);
    expect(flow.verification.value?.verified).toBe(1);
    expect(flow.saveProblem.value).toBe('STORE_UNAVAILABLE');
  });

  it('says why a save failed', async () => {
    const { flow } = await readyToVerify();
    await flow.goToVerify();
    const failing = { ...vaultStore, addCandidate: async () => { throw Object.assign(new Error('x'), { code: 'STORE_UNAVAILABLE' }); } };
    const again = start({ store: failing });
    again.flow.template.name = flow.template.name;
    // Same flow, failing store: drive it to the verify step.
    again.flow.goToCosigners();
    await again.flow.unlock('right');
    const [a, b] = again.flow.drafts.value;
    again.flow.updateDraft(a.id, { label: 'Dana', keys: texts[1] });
    again.flow.updateDraft(b.id, { label: 'Yuval', keys: texts[2] });
    await vi.waitFor(() => expect(again.flow.cosignersReady.value).toBe(true));
    await again.flow.goToVerify();
    expect(await again.flow.save()).toBeNull();
    expect(again.flow.saveProblem.value).toBe('STORE_UNAVAILABLE');
  });
});

describe('a dated backup path (GV-69)', () => {
  /** Template 2 of 3 with a backup path, this wallet unlocked, cosigners entered, on the backup step. */
  async function onBackupStep(overrides: Partial<CreateVaultDeps> = {}) {
    const started = start(overrides);
    const { flow } = started;
    flow.template.name = 'Ops treasury';
    flow.setBackupEnabled(true);
    expect(flow.steps.value).toEqual(['template', 'cosigners', 'backup', 'verify']);
    flow.goToCosigners();
    await flow.unlock('right');
    const [first, second] = flow.drafts.value;
    flow.updateDraft(first.id, { label: 'Dana', keys: texts[1] });
    flow.updateDraft(second.id, { label: 'Yuval', keys: texts[2] });
    await vi.waitFor(() => expect(flow.cosignersReady.value).toBe(true));
    await flow.goToVerify();
    expect(flow.step.value).toBe('backup');
    return started;
  }

  it('goes through the backup step, builds the backup template, and saves the backup holder', async () => {
    const { flow, walletId } = await onBackupStep();
    expect(flow.backupReady.value).toBe(false);
    flow.updateDraft(flow.holderDrafts.value[0].id, { label: 'Erin', keys: texts[3] });
    await vi.waitFor(() => expect(flow.backupReady.value).toBe(true));
    // The default date: two years after now.
    expect(flow.backupCheck.value).toMatchObject({ ok: true, threshold: 1, opensAtMs: Math.ceil((defaultBackupTime(1_790_000_000_000) as number) / 60_000) * 60_000 });
    await flow.goToVerify();
    expect(flow.step.value).toBe('verify');
    expect(flow.vault.value?.backup?.holders.map(h => h.label)).toEqual(['Erin']);
    expect(flow.manifestState.value?.ok).toBe(true);
    const saved = await flow.save();
    expect(saved?.participants.filter(p => p.role === 'backupHolder').map(p => p.label)).toEqual(['Erin']);
    expect((await vaultStore.list(walletId))[0].vaultId).toBe(flow.vault.value?.vaultId);
  });

  it('refuses a backup holder with an owner\'s keys, and a date less than 180 days away', async () => {
    const { flow } = await onBackupStep();
    flow.updateDraft(flow.holderDrafts.value[0].id, { label: 'Dana', keys: texts[1] });
    await vi.waitFor(() => expect(flow.holderReadings.value[0]).toEqual({ ok: false, problem: 'SAME_AS_OWNER' }));
    flow.updateDraft(flow.holderDrafts.value[0].id, { label: 'Dana', keys: texts[3] });
    await vi.waitFor(() => expect(flow.holderReadings.value[0].ok).toBe(true));
    // Named like an owner, with other keys: allowed, and said.
    expect(flow.holderOwnerNames.value).toEqual(['Dana']);
    flow.setBackupTime({ date: '2026-09-01', time: '12:00' });
    expect(flow.backupCheck.value).toMatchObject({ ok: false, problem: 'BACKUP_TOO_SOON' });
    expect(flow.backupReady.value).toBe(false);
    await flow.goToVerify();
    expect(flow.step.value).toBe('backup');
  });

  it('adds and removes holders, keeps the threshold within them, and goes back to the backup step from verify', async () => {
    const { flow } = await onBackupStep();
    flow.addHolder();
    flow.setBackupThreshold(2);
    expect(flow.backup.threshold).toBe(2);
    flow.removeHolder(flow.holderDrafts.value[1].id);
    expect(flow.holderDrafts.value).toHaveLength(1);
    expect(flow.backup.threshold).toBe(1);
    flow.removeHolder(flow.holderDrafts.value[0].id);
    expect(flow.holderDrafts.value).toHaveLength(1);
    flow.updateDraft(flow.holderDrafts.value[0].id, { label: 'Erin', keys: texts[3] });
    await vi.waitFor(() => expect(flow.backupReady.value).toBe(true));
    await flow.goToVerify();
    flow.back();
    expect(flow.step.value).toBe('backup');
    flow.back();
    expect(flow.step.value).toBe('cosigners');
  });

  it('fixes the choice once this wallet\'s keys exist, and takes every key by paste even when invitations answer', async () => {
    const client = {
      status: vi.fn(async () => ({ inviteKey: 'ab'.repeat(32) })),
      holds: vi.fn(async () => ({ held: [], released: [] })),
      startSetup: vi.fn(),
    };
    const invites = { client, auth: vi.fn(async (password: string) => ({ password })), untitledName: 'Shared vault', pollMs: 3_600_000 } as unknown as CreateVaultDeps['invites'];
    const { flow } = start({ invites });
    await vi.waitFor(() => expect(flow.inviteMode.value).toBe('on'));
    flow.setBackupEnabled(true);
    expect(flow.invitesActive.value).toBe(false);
    flow.goToCosigners();
    await flow.unlock('right');
    expect(client.startSetup).not.toHaveBeenCalled();
    expect(flow.own.value?.index).toBe(1);
    flow.setBackupEnabled(false);
    expect(flow.backup.enabled).toBe(true);
    // A cosigner row reads its pasted keys, never an invitation slot.
    flow.updateDraft(flow.drafts.value[0].id, { label: 'Dana', keys: texts[1] });
    await vi.waitFor(() => expect(flow.readings.value[0].ok).toBe(true));
  });
});

// The indexes invitations hold, this record's and those of every other record of the same recovery
// phrase (the background answers for the group), are read on every unlock: also while invitations
// cannot be used (gero-sync does not answer), and a read that fails refuses the index.
describe('a pasted vault and the indexes invitations hold', () => {
  const invitesWith = (client: Record<string, unknown>) =>
    ({ client, auth: vi.fn(async (password: string) => ({ password })), untitledName: 'Shared vault', pollMs: 3_600_000 }) as unknown as CreateVaultDeps['invites'];
  const offline = async () => { throw new Error('gero-sync does not answer'); };

  it('skips what the phrase\'s invitations hold, with invitations unavailable too', async () => {
    const holds = vi.fn(async () => ({ held: [{ index: 1, kind: 'setup' }, { index: 2, kind: 'setup' }], released: [{ index: 3 }] }));
    const { flow } = start({ invites: invitesWith({ status: vi.fn(offline), holds, startSetup: vi.fn() }) });
    await vi.waitFor(() => expect(flow.inviteMode.value).toBe('off'));
    flow.goToCosigners();
    await flow.unlock('right');
    expect(holds).toHaveBeenCalledTimes(1);
    expect(flow.unlockProblem.value).toBeNull();
    // 1 and 2 are held by invitations (of this record or the other one); 3 was released and is never reused.
    expect(flow.own.value?.index).toBe(4);
  });

  it('refuses the index when the holds cannot be read, instead of counting none', async () => {
    const { flow } = start({ invites: invitesWith({ status: vi.fn(offline), holds: vi.fn(offline), startSetup: vi.fn() }) });
    await vi.waitFor(() => expect(flow.inviteMode.value).toBe('off'));
    flow.goToCosigners();
    await flow.unlock('right');
    expect(flow.unlockProblem.value).toBe('INVALID_HISTORY');
    expect(flow.own.value).toBeNull();
  });
});

// On the paste path the index chosen at unlock is held nowhere until the vault is saved. Save reads
// the invitations' holds again (the background answers for every record of the recovery phrase),
// and refuses when one took the index meanwhile. Nothing is stored for a refused save.
describe('an invitation answered between unlock and save', () => {
  type Holds = { held: { index: number; kind: 'setup'; setupId?: string }[]; released: { index: number }[] };
  const invitesWith = (holds: () => Promise<Holds>) => ({
    client: { status: vi.fn(async () => { throw new Error('gero-sync does not answer'); }), holds: vi.fn(holds), startSetup: vi.fn() },
    auth: vi.fn(async (password: string) => ({ password })),
    untitledName: 'Shared vault',
    pollMs: 3_600_000,
  }) as unknown as NonNullable<CreateVaultDeps['invites']>;

  /** A paste flow at the verify step, index 1, whose holds read `later` from the second read on. */
  async function atSave(later: () => Promise<Holds>) {
    let reads = 0;
    const invites = invitesWith(async () => (reads++ === 0 ? { held: [], released: [] } : later()));
    const started = await readyToVerify({ invites });
    expect(started.flow.own.value?.index).toBe(1);
    await started.flow.goToVerify();
    return { ...started, invites };
  }

  it.each([
    ['an open setup (this record, or another record of the same phrase)', { held: [{ index: 1, kind: 'setup' as const, setupId: 'cd'.repeat(16) }], released: [] }],
    ['a joined invitation (this record, or another record of the same phrase)', { held: [{ index: 1, kind: 'setup' as const }], released: [] }],
    ['an invitation that held the index and ended', { held: [], released: [{ index: 1 }] }],
  ])('refuses the save when %s took the index, and stores nothing', async (_name, holds) => {
    const { flow, walletId } = await atSave(async () => holds);
    expect(await flow.save()).toBeNull();
    expect(flow.saveProblem.value).toBe('INDEX_HELD');
    expect(saveProblemKey('INDEX_HELD')).toBe('gerovault.create.saveProblem.indexHeld');
    expect(RESTART_SAVE_PROBLEMS).toContain('INDEX_HELD');
    expect(flow.saved.value).toBeNull();
    expect(await vaultStore.indexes(walletId)).toEqual([]);

    // Starting again asks for a new index: the one the invitation holds is skipped.
    const again = start({ invites: invitesWith(async () => holds) });
    again.flow.goToCosigners();
    await again.flow.unlock('right');
    expect(again.flow.own.value?.index).toBe(2);
  });

  it('refuses the save when the holds cannot be read, and stores nothing', async () => {
    const { flow, walletId } = await atSave(async () => { throw new Error('worker gone'); });
    expect(await flow.save()).toBeNull();
    expect(flow.saveProblem.value).toBe('INVALID_HISTORY');
    expect(saveProblemKey('INVALID_HISTORY')).toBe('gerovault.create.own.problem.history');
    expect(await vaultStore.indexes(walletId)).toEqual([]);
  });

  it('refuses holds that do not read back', async () => {
    const { flow, walletId } = await atSave(async () => ({ held: 'none' }) as never);
    expect(await flow.save()).toBeNull();
    expect(flow.saveProblem.value).toBe('INDEX_HELD');
    expect(await vaultStore.indexes(walletId)).toEqual([]);
  });

  it('saves as before when invitations hold other indexes, or none', async () => {
    const elsewhere = await atSave(async () => ({ held: [{ index: 2, kind: 'setup', setupId: 'cd'.repeat(16) }], released: [{ index: 3 }] }));
    expect(await elsewhere.flow.save()).toMatchObject({ status: 'accepted', ownIndex: 1 });
    expect(elsewhere.invites.client.holds).toHaveBeenCalledTimes(2);
    const none = await atSave(async () => ({ held: [], released: [] }));
    expect(await none.flow.save()).toMatchObject({ status: 'accepted', ownIndex: 1 });
    // And with no invitations on the device at all, as every other test of this file saves.
    const plain = await readyToVerify();
    await plain.flow.goToVerify();
    expect(await plain.flow.save()).toMatchObject({ status: 'accepted', ownIndex: 1 });
  });
});

describe('renewing a vault with a dated backup path (GV-70)', () => {
  const terms = { vaultId: 'ab'.repeat(32), name: 'Ops treasury', owners: 3, threshold: 2, cosignerLabels: ['Dana', 'Yuval'], holderLabels: ['Erin', 'Femi'], backupThreshold: 2 };

  it('starts from the old vault\u2019s people and counts, a backup path and the default date, every key pasted again', () => {
    const { flow } = start();
    flow.prefillRenewal(terms, 'Ops treasury, renewed');
    expect(flow.renewalOf.value).toEqual({ vaultId: terms.vaultId, name: 'Ops treasury' });
    expect(flow.template).toMatchObject({ name: 'Ops treasury, renewed', owners: 3, threshold: 2 });
    expect(flow.backup.enabled).toBe(true);
    expect(flow.drafts.value.map(d => [d.label, d.keys, d.mode])).toEqual([['Dana', '', 'paste'], ['Yuval', '', 'paste']]);
    expect(flow.holderDrafts.value.map(d => d.label)).toEqual(['Erin', 'Femi']);
    expect(flow.backup.threshold).toBe(2);
    expect(flow.backupCheck.value.ok).toBe(true);
  });

  it('changes nothing once this wallet\u2019s keys exist', async () => {
    const { flow } = start();
    await flow.unlock('right');
    flow.prefillRenewal(terms, 'Ops treasury, renewed');
    expect(flow.renewalOf.value).toBeNull();
    expect(flow.backup.enabled).toBe(false);
  });
});

describe('the new vault of a change of owners (GV-110)', () => {
  const terms = {
    fromVaultId: 'cd'.repeat(32),
    fromName: 'Family',
    owners: 4,
    threshold: 3,
    cosigners: [{ label: 'Dana', from: 'kept' as const }, { label: 'Yuval', from: 'replaced' as const }, { label: '', from: 'added' as const }],
    replacesSelf: false,
  };

  it('starts from the changed people and threshold, each owner invited again, no backup path', () => {
    const { flow } = start();
    flow.prefillSuccessor(terms, 'Family, new owners');
    expect(flow.successorOf.value).toEqual({ vaultId: terms.fromVaultId, name: 'Family', cosigners: terms.cosigners, replacesSelf: false });
    expect(flow.template).toMatchObject({ name: 'Family, new owners', owners: 4, threshold: 3, acknowledged: false });
    expect(flow.backup.enabled).toBe(false);
    expect(flow.drafts.value.map(d => [d.label, d.keys, d.mode])).toEqual([['Dana', '', 'invite'], ['Yuval', '', 'invite'], ['', '', 'invite']]);
  });

  it('keeps a dated backup path’s holders and threshold, and its date while it still passes the rules', () => {
    const { flow } = start();
    // Two years after the flow's clock: far enough away.
    const opensAtMs = 1_790_000_000_000 + 2 * 365 * 86_400_000;
    flow.prefillSuccessor({ ...terms, backup: { holderLabels: ['Erin'], threshold: 1, opensAtMs } }, 'Family, new owners');
    expect(flow.backup.enabled).toBe(true);
    expect(flow.drafts.value.every(d => d.mode === 'paste')).toBe(true);
    expect(flow.holderDrafts.value.map(d => d.label)).toEqual(['Erin']);
    expect(flow.backupCheck.value.ok).toBe(true);
    const at = new Date(opensAtMs);
    expect(flow.backup.date).toBe(`${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`);
  });

  it('falls back to the default date when the old one is too close now', () => {
    const { flow } = start();
    const before = { ...flow.backup };
    flow.prefillSuccessor({ ...terms, backup: { holderLabels: ['Erin'], threshold: 1, opensAtMs: 1_790_000_000_000 + 86_400_000 } }, 'Family, new owners');
    expect([flow.backup.date, flow.backup.time]).toEqual([before.date, before.time]);
  });

  it('only names the old vault for a resumed setup, and changes nothing once this wallet’s keys exist', async () => {
    const resumed = start();
    resumed.flow.template.name = 'From the setup';
    resumed.flow.markSuccessor(terms);
    expect(resumed.flow.successorOf.value?.vaultId).toBe(terms.fromVaultId);
    expect(resumed.flow.template.name).toBe('From the setup');
    const { flow } = start();
    await flow.unlock('right');
    flow.prefillSuccessor(terms, 'Family, new owners');
    expect(flow.successorOf.value).toBeNull();
    expect(flow.template.owners).toBe(3);
  });
});
