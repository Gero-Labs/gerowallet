// "Successor of <vault>" (GV-110) is decided from what this device holds: an invitation's signed
// reply key matched against the owner device bindings of the accepted vaults that may answer it.
import { beforeAll, describe, expect, it } from 'vitest';
import { signedBinding, testDevice, testParticipants } from '@/shared/gerovault/__fixtures__/manifest';
import { buildVaultFromParticipants, encodeVaultPublicKeys, newManifest, vaultId, vaultKeyHashes } from '@/shared/gerovault';
import { vaultFixture, withManifest } from '@/modules/gerovault/detail/__fixtures__/vaultFixtures';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { successorOf } from './successorMatch';

/** Treasury, 2 of 3; owner 1 (Alice, this wallet) on test device 1, owner 2 (Bob) on test device 2, a viewer on device 9. */
let held: VaultRecord;
let bobDevice: string;
let ownDevice: string;
let viewerDevice: string;

beforeAll(async () => {
  const fixture = await vaultFixture();
  held = withManifest(fixture.record, fixture.manifest);
  [bobDevice, ownDevice, viewerDevice] = (await Promise.all([testDevice(2), testDevice(1), testDevice(9)])).map(d => d.x25519Pub);
});

describe('successorOf', () => {
  it('names the vault and the co-owner whose device sent the invitation', () => {
    expect(successorOf(bobDevice, 'preprod', [[held]])).toEqual([{ vaultId: held.vaultId, name: 'Treasury', ownerLabel: 'Bob' }]);
  });

  it('is an ordinary invitation for a key no held vault binds: a forged "successor of" for a vault this device does not hold', () => {
    expect(successorOf('ab'.repeat(32), 'preprod', [[held]])).toBeUndefined();
    expect(successorOf(bobDevice, 'preprod', [])).toBeUndefined();
    expect(successorOf(bobDevice, 'preprod', [[]])).toBeUndefined();
  });

  it('is nothing for this wallet\'s own device, a viewer\'s device, or a malformed key', () => {
    expect(successorOf(ownDevice, 'preprod', [[held]])).toBeUndefined();
    expect(successorOf(viewerDevice, 'preprod', [[held]])).toBeUndefined();
    expect(successorOf('not hex', 'preprod', [[held]])).toBeUndefined();
  });

  it('needs the vault accepted here, on the invitation\'s network, with its manifest, not closing out, and this wallet an owner of it', () => {
    expect(successorOf(bobDevice, 'mainnet', [[held]])).toBeUndefined();
    expect(successorOf(bobDevice, 'preprod', [[{ ...held, status: 'candidate' }]])).toBeUndefined();
    expect(successorOf(bobDevice, 'preprod', [[{ ...held, manifest: null }]])).toBeUndefined();
    expect(successorOf(bobDevice, 'preprod', [[{ ...held, closeOut: { destination: 'addr_test1x', startedAt: 1 } }]])).toBeUndefined();
    const holderOnly: VaultRecord = { ...held, participants: held.participants.map(p => (p.self ? { ...p, role: 'backupHolder' as const } : p)) };
    expect(successorOf(bobDevice, 'preprod', [[holderOnly]])).toBeUndefined();
  });

  it('does not trust a record whose manifest is another vault\'s', () => {
    expect(successorOf(bobDevice, 'preprod', [[{ ...held, vaultId: 'cd'.repeat(32) }]])).toBeUndefined();
  });

  it('counts one vault held by two wallets of this device once', () => {
    expect(successorOf(bobDevice, 'preprod', [[held], [held]])?.map(v => v.vaultId)).toEqual([held.vaultId]);
  });

  it('names every vault shared with that co-owner, rather than none', async () => {
    const business = await secondVault();
    expect(successorOf(bobDevice, 'preprod', [[held, business]])?.map(v => v.name)).toEqual(['Business', 'Treasury']);
  });
});

/** "Business": owners 0 (this wallet), 1 (Bob, on test device 2 again) and 3, 2 of 3. */
async function secondVault(): Promise<VaultRecord> {
  const people = await testParticipants();
  const owners = [people[0], people[1], people[3]];
  const vault = await buildVaultFromParticipants({ template: { kind: 'standard', threshold: 2 }, owners: owners.map(p => ({ vaultKeys: p.vaultKeys })) });
  const id = vaultId(vault, 'preprod');
  const manifest = newManifest({
    vault,
    network: 'preprod',
    owners: [
      { vaultKeys: people[0].vaultKeys },
      { vaultKeys: people[1].vaultKeys, devices: [await signedBinding({ vaultId: id, role: 'owner', participant: people[1], device: 2, label: 'Phone' })] },
      { vaultKeys: people[3].vaultKeys },
    ],
    revisedAt: 1_795_651_200,
  });
  const participants = await Promise.all(owners.map(async (p, i) => {
    const hashes = await vaultKeyHashes(p.vaultKeys);
    return { role: 'owner' as const, credential: hashes.payment, stakeKeyHash: hashes.stake, vaultKeys: encodeVaultPublicKeys(p.vaultKeys), ...(i === 1 ? { label: 'Bob' } : {}), self: i === 0 };
  }));
  const record: VaultRecord = {
    recordVersion: 1, kind: 'native', vaultId: id, network: 'preprod', status: 'accepted', origin: 'created', name: 'Business',
    paymentScriptCbor: vault.payment.cbor, stakeScriptCbor: vault.stake.cbor, paymentScriptHash: vault.payment.hash, stakeScriptHash: vault.stake.hash,
    participants, ownIndex: people[0].index, manifest: null, verifications: [], createdAt: 1, updatedAt: 1, acceptedAt: 1,
  };
  return withManifest(record, manifest);
}
