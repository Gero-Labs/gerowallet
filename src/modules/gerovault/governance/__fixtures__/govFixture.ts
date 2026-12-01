/**
 * Governance specs: a vault whose owners all shared their DRep keys, and an owner's witness file as
 * the worker makes it (payment key, plus the stake and DRep keys when the body needs them). Test keys
 * only (`testOwner`).
 */
import { Bip32PrivateKey } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import type { UnsignedTxBundle, VaultRecord, VaultWitnessFile } from '@/modules/gerovault/contracts';
import { drepWitnessNeeded, stakeWitnessNeeded } from '@/modules/gerovault/spend/stakeWitness';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { createWitnessFile } from '@/modules/gerovault/spend/witnesses';
import { testOwner, testVaultRecord, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';

const HARDENED = 0x80000000;

const keyOf = (owner: TestOwner, role: number) =>
  Bip32PrivateKey.fromBytes(owner.rootKey).derive([HARDENED + 1854, HARDENED + 1815, HARDENED + 0, role, owner.index]).toRawKey();

/** Three owners, 2 of 3, every owner's DRep key in: the vault has its DRep script. */
export async function drepVault(): Promise<{ owners: TestOwner[]; record: VaultRecord }> {
  const owners = [await testOwner(1), await testOwner(2), await testOwner(3)];
  const plain = await testVaultRecord(owners, 2, 0);
  return { owners, record: { ...plain, drep: { keys: Object.fromEntries(owners.map(o => [o.credential, keyOf(o, 3).toPublic().hex()])) } } };
}

/** `owner`'s witness file over `bundle`, as `signVaultBundleFlow` makes it. */
export function ownerWitnessFile(owner: TestOwner, context: VaultSpendContext, bundle: UnsignedTxBundle): VaultWitnessFile {
  const roles = [0, ...(stakeWitnessNeeded(bundle.bodyCbor, context) ? [2] : []), ...(drepWitnessNeeded(bundle.bodyCbor, context) ? [3] : [])];
  const witnesses = roles.map(role => {
    const key = keyOf(owner, role);
    return { vkey: key.toPublic().hex(), signature: key.sign(HexBlob(bundle.txId)).hex() };
  });
  return createWitnessFile(bundle, { credential: owner.credential }, witnesses);
}
