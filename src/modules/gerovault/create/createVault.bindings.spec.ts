// GV-22 on the Create page: the final manifest the background built (every owner's device binding
// in it) takes the place of the page's own first manifest, the number stays the same, and a
// cosigner who joined through the in-person invite QR is recorded as a QR check. Test keys only.
import { beforeAll, describe, expect, it } from 'vitest';
import { encodeManifest, multisigAccountPublicKey, newManifest, vaultKeyHashes, verificationNumber } from '@/shared/gerovault';
import { signedBinding, testAccounts, testParticipants, type TestParticipant } from '@/shared/gerovault/__fixtures__/manifest';
import { buildCreatedVault, finalManifestState, firstManifest, ownVaultKeys, recordInviteQr, recordNumberMatch, verificationState, type CreatedVault } from './createVault';
import { encodeVaultPublicKeys } from '@/shared/gerovault';

let people: TestParticipant[];
let vault: CreatedVault;

beforeAll(async () => {
  const accounts = await testAccounts();
  people = await testParticipants();
  const own = await ownVaultKeys(multisigAccountPublicKey(accounts[0].toPublic().hex()), { index: 1, reused: false });
  const cosigner = { source: 'gero' as const, label: 'Dana', vaultKeys: people[1].vaultKeys, encoded: encodeVaultPublicKeys(people[1].vaultKeys), hashes: await vaultKeyHashes(people[1].vaultKeys) };
  vault = await buildCreatedVault({ network: 'preprod', template: { owners: 2, threshold: 2, acknowledged: true }, own, cosigners: [cosigner] });
});

async function finalCbor(bound: readonly number[]): Promise<string> {
  const devices = await Promise.all([0, 1].map(i => (bound.includes(i) ? signedBinding({ vaultId: vault.vaultId, role: 'owner', participant: people[i], device: i + 1 }) : undefined)));
  return encodeManifest(newManifest({
    vault: vault.scripts,
    network: 'preprod',
    owners: [0, 1].map(i => ({ vaultKeys: people[i].vaultKeys, devices: devices[i] ? [devices[i]!] : [] })),
    revisedAt: 1_800_000_000,
  }));
}

describe('the final manifest on the Create page', () => {
  it('opens funding once every owner has a binding and the cosigner is verified; the first manifest never does', async () => {
    const first = await firstManifest(vault, 1_800_000_000);
    if (!first.ok) throw new Error('fixture');
    const cosigner = vault.cosigners[0].hashes.payment;
    const records = recordNumberMatch(vault, first.manifest, [], cosigner, 1_800_000_100);
    expect((await verificationState(first.manifest, first.ack, records)).fundingOpen).toBe(false);

    const final = await finalManifestState(vault, await finalCbor([0, 1]));
    expect(final?.ok).toBe(true);
    if (!final) return;
    // The same number, so the record made before the bindings arrived still counts.
    expect(verificationNumber(final.manifest)).toEqual(verificationNumber(first.manifest));
    expect((await verificationState(final.manifest, final.ack, records)).fundingOpen).toBe(true);
    expect((await verificationState(final.manifest, final.ack, [])).fundingOpen).toBe(false);
  });

  it('a manifest with an owner unbound keeps funding closed, and another vault’s manifest is not taken', async () => {
    const half = await finalManifestState(vault, await finalCbor([0]));
    if (!half) throw new Error('fixture');
    const records = recordNumberMatch(vault, half.manifest, [], vault.cosigners[0].hashes.payment, 1_800_000_100);
    expect((await verificationState(half.manifest, half.ack, records)).fundingOpen).toBe(false);

    const other = await buildCreatedVault({ network: 'preprod', template: { owners: 2, threshold: 2, acknowledged: true }, own: vault.own, cosigners: [{ ...vault.cosigners[0], vaultKeys: people[2].vaultKeys, hashes: await vaultKeyHashes(people[2].vaultKeys) }] });
    const foreign = encodeManifest(newManifest({ vault: other.scripts, network: 'preprod', owners: [{ vaultKeys: people[0].vaultKeys }, { vaultKeys: people[2].vaultKeys }], revisedAt: 1 }));
    expect(await finalManifestState(vault, foreign)).toBeUndefined();
    expect(await finalManifestState(vault, 'zz')).toBeUndefined();
  });

  it('the in-person invite QR is recorded as a QR check, for a Gero cosigner of this vault only', async () => {
    const final = await finalManifestState(vault, await finalCbor([0, 1]));
    if (!final) throw new Error('fixture');
    const records = recordInviteQr(vault, final.manifest, [], vault.cosigners[0].hashes.payment, 1_800_000_100);
    expect(records).toMatchObject([{ method: 'qr', credential: vault.cosigners[0].hashes.payment }]);
    expect((await verificationState(final.manifest, final.ack, records)).fundingOpen).toBe(true);
    expect(() => recordInviteQr(vault, final.manifest, [], people[3].credential, 1_800_000_100)).toThrow();
  });
});
