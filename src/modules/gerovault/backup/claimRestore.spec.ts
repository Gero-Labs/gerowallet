// A backup holder with no package of its own (GV-71): it opens an owner's recovery package, the vault
// is stored on its wallet as a quarantined candidate with this wallet as the backup holder, and the
// claim's spend context opens on it. Test keys only.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterAll, describe, expect, it } from 'vitest';
import { exportRecoveryPackage, openRecoveryPackage, restoreVaultFromPackage, type RecoveryChainFacts } from '@/shared/gerovault';
import { backupContents, backupVault, vectorPeople } from '@/shared/gerovault/__fixtures__/recoveryPackageVectors';
import { clearDbCache } from '@/db/wallet-db';
import { vaultStore } from '@/db/vaultStore';
import { candidateInputFromRestore } from '@/modules/gerovault/recovery/packageContents';
import { backupSpendContextOf } from '@/modules/gerovault/spend/vaultSpendContext';

const WALLET = 641_200;
const PASS = 'a passphrase for the claim restore test';
afterAll(async () => {
  clearDbCache(WALLET);
  await Dexie.delete(`wallet-${WALLET}`);
});

describe('a backup holder restoring an owner\u2019s package', () => {
  it('stores a candidate with this wallet as the backup holder, which the claim can open', async () => {
    const people = await vectorPeople();
    const vault = await backupVault(people);
    const contents = { ...(await backupContents(people)), self: { position: 0, index: 1 } };
    const { file } = await exportRecoveryPackage(contents, PASS, people[0]);
    const opened = await openRecoveryPackage(file, PASS);
    if (opened.ok !== true) throw new Error(opened.code);
    const chain: RecoveryChainFacts = { network: 'preprod', revealedScripts: [vault.payment.cbor, vault.stake.cbor] };
    const restored = await restoreVaultFromPackage(opened.package, { roleKeys: people[2], chain });
    if (restored.ok !== true) throw new Error(restored.code);
    expect(restored.candidate.self.role).toBe('backup');

    const record = await vaultStore.addCandidate(WALLET, candidateInputFromRestore(restored.candidate, opened.package));
    expect(record.status).toBe('candidate');
    expect(record.participants.find(p => p.self)?.role).toBe('backupHolder');
    const context = await backupSpendContextOf(record);
    expect(context).toMatchObject({ signingPath: 'backup', threshold: 1, ownIndex: 1 });
  });
});
