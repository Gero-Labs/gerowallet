// The dated backup path in the create flow (GV-69): the date rules (at least 180 days, two years by
// default, a real minute, the slot rounded up), backup keys refused when they are an owner's, the
// backup template in the scripts, the manifest and the stored record. Test keys only (`__fixtures__`).
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  BACKUP_MIN_DELAY_MS,
  backupPathOpensAtMs,
  backupPathSlotAt,
  decodeManifest,
  multisigAccountPublicKey,
  parseVaultScript,
  type MultisigAccountPublicKey,
} from '@/shared/gerovault';
import { testAccounts } from '@/shared/gerovault/__fixtures__/manifest';
import { clearDbCache } from '@/db/wallet-db';
import { vaultStore } from '@/db/vaultStore';
import {
  backupTerms,
  backupTimeOf,
  buildCreatedVault,
  candidateInput,
  defaultBackupChoice,
  firstManifest,
  holdersNamedLikeOwners,
  holdersWithoutDuplicates,
  localDateTime,
  ownVaultKeys,
  readCosigner,
  saveCreatedVault,
  scriptKeys,
  shareText,
  type BackupChoice,
  type CosignerDraft,
  type CreatedBackup,
  type OwnVaultKeys,
  type ReadyCosigner,
} from './createVault';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1, 10, 0);

let publicAccounts: MultisigAccountPublicKey[];
beforeAll(async () => {
  publicAccounts = (await testAccounts()).map(a => multisigAccountPublicKey(a.toPublic().hex()));
});

const gero = (label: string, keys: string): CosignerDraft => ({ source: 'gero', label, keys, index: '' });
async function ready(draft: CosignerDraft): Promise<ReadyCosigner> {
  const reading = await readCosigner(draft);
  if (reading.ok === false) throw new Error(`not ready: ${reading.problem}`);
  return reading.cosigner;
}
const choiceAt = (ms: number, threshold = 1): BackupChoice => ({ enabled: true, threshold, ...localDateTime(ms) });

describe('the date of a dated backup path', () => {
  it('is two years away by default, to the minute, and not chosen until the user picks it', () => {
    const choice = defaultBackupChoice(NOW);
    expect(choice.enabled).toBe(false);
    expect(backupTimeOf(choice)).toBe(Date.UTC(2028, 11, 1, 10, 0));
  });

  it('refuses a date less than 180 days away, and says the earliest', () => {
    const terms = backupTerms('preprod', NOW, choiceAt(NOW + 179 * DAY), 1);
    expect(terms).toEqual({ ok: false, problem: 'BACKUP_TOO_SOON', earliestMs: NOW + BACKUP_MIN_DELAY_MS });
    expect(backupTerms('preprod', NOW, choiceAt(NOW + 180 * DAY), 1).ok).toBe(true);
  });

  it('turns the time into the first slot at or after it, so the path never opens early', () => {
    const at = Date.UTC(2028, 11, 1, 10, 0);
    const terms = backupTerms('preprod', NOW, choiceAt(at), 2);
    expect(terms).toEqual({ ok: true, threshold: 1, afterSlot: backupPathSlotAt('preprod', at), opensAtMs: at });
    expect(backupPathOpensAtMs('preprod', (terms as { afterSlot: number }).afterSlot)).toBe(at);
  });

  it('names a day that does not exist, a missing time, and a threshold out of range', () => {
    expect(backupTerms('preprod', NOW, { enabled: true, threshold: 1, date: '2028-02-31', time: '10:00' }, 1)).toMatchObject({ problem: 'INVALID_TIME' });
    expect(backupTerms('preprod', NOW, { enabled: true, threshold: 1, date: '2028-12-01', time: '' }, 1)).toMatchObject({ problem: 'INVALID_TIME' });
    expect(backupTerms('preprod', NOW, choiceAt(NOW + 400 * DAY, 3), 2)).toMatchObject({ problem: 'BACKUP_THRESHOLD_OUT_OF_RANGE' });
    expect(backupTerms('preprod', NOW, choiceAt(NOW + 400 * DAY), 0)).toMatchObject({ problem: 'HOLDERS_REQUIRED' });
    expect(backupTerms('preprod', NOW, choiceAt(NOW + 400 * DAY), 21)).toMatchObject({ problem: 'TOO_MANY_HOLDERS' });
  });
});

/** Owners: test accounts 0 (this wallet, index 1), 1 and 2. Backup holder: account 3 at index 4. */
async function people(): Promise<{ own: OwnVaultKeys; cosigners: ReadyCosigner[]; holder: ReadyCosigner; texts: string[] }> {
  const owns = await Promise.all([1, 3, 2, 4].map((index, i) => ownVaultKeys(publicAccounts[i], { index, reused: false })));
  const texts = owns.map(o => shareText(o.encoded));
  return {
    own: owns[0],
    cosigners: await Promise.all([gero('Bob', texts[1]), gero('Dana', texts[2])].map(ready)),
    holder: await ready(gero('Erin', texts[3])),
    texts,
  };
}

describe('backup holders', () => {
  it('refuses a backup key that is an owner key (this wallet\'s or a cosigner\'s), and the same holder twice', async () => {
    const { own, texts } = await people();
    const owners = await Promise.all([gero('Bob', texts[1]), gero('Dana', texts[2])].map(readCosigner));
    const holders = await Promise.all([gero('Me', texts[0]), gero('Bob', texts[1]), gero('Erin', texts[3]), gero('Erin again', texts[3])].map(readCosigner));
    const checked = holdersWithoutDuplicates(own.hashes, owners, holders);
    expect(checked.map(r => (r.ok === false ? r.problem : 'ok'))).toEqual(['SAME_AS_OWNER', 'SAME_AS_OWNER', 'ok', 'SAME_AS_ANOTHER']);
  });

  it('names a backup holder who is also named as an owner', async () => {
    const { cosigners, holder } = await people();
    expect(holdersNamedLikeOwners(cosigners, [holder])).toEqual([]);
    expect(holdersNamedLikeOwners(cosigners, [{ ...holder, label: ' dana ' }])).toEqual([' dana ']);
  });
});

describe('a vault with a dated backup path', () => {
  const at = Date.UTC(2028, 11, 1, 10, 0);
  const backupOf = (holder: ReadyCosigner): CreatedBackup => ({ threshold: 1, afterSlot: backupPathSlotAt('preprod', at) as number, opensAtMs: at, holders: [holder] });

  it('puts the backup quorum and the date in both scripts, and is another vault than without it', async () => {
    const { own, cosigners, holder } = await people();
    const template = { owners: 3, threshold: 2, acknowledged: false };
    const plain = await buildCreatedVault({ network: 'preprod', template, own, cosigners });
    const vault = await buildCreatedVault({ network: 'preprod', template, own, cosigners, backup: backupOf(holder) });
    expect(vault.vaultId).not.toBe(plain.vaultId);
    for (const script of [vault.scripts.payment, vault.scripts.stake]) {
      const parsed = parseVaultScript(script.script);
      expect(parsed).toMatchObject({ kind: 'backup', threshold: 2, backupThreshold: 1, backupAfterSlot: backupPathSlotAt('preprod', at) });
    }
    expect(scriptKeys(vault.scripts.payment).backup).toMatchObject({ threshold: 1, afterSlot: backupPathSlotAt('preprod', at) });
    expect(scriptKeys(vault.scripts.stake).backup?.keys).toEqual([holder.hashes.stake]);
  });

  it('carries the backup holder in the manifest and the stored record, so every cosigner checks the same script', async () => {
    const { own, cosigners, holder } = await people();
    const vault = await buildCreatedVault({ network: 'preprod', template: { owners: 3, threshold: 2, acknowledged: false }, own, cosigners, backup: backupOf(holder) });
    const state = await firstManifest(vault, 1_796_100_000);
    if (state.ok === false) throw new Error(state.reason);
    expect(state.manifest.roles.backupHolders.map(e => e.credential)).toEqual([holder.hashes.payment]);

    const wallet = 318900;
    try {
      const saved = await saveCreatedVault(vaultStore, wallet, candidateInput(vault, 'Ops treasury', state.manifest), []);
      expect(saved.participants.filter(p => p.role === 'backupHolder')).toEqual([expect.objectContaining({ label: 'Erin', vaultKeys: holder.encoded })]);
      expect(decodeManifest(saved.manifest!.cbor).ok).toBe(true);
    } finally {
      clearDbCache(wallet);
      await Dexie.delete(`wallet-${wallet}`);
    }
  });
});
