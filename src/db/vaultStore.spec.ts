import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  buildVaultFromParticipants,
  encodeManifest,
  newManifest,
  numberVerification,
  parseVaultPublicKeys,
  ROLE,
  vaultId,
  vaultScript,
  type VaultManifest,
  type VaultScripts,
} from '@/shared/gerovault';
import { signedBinding, vectorFixture, type TestParticipant } from '@/shared/gerovault/__fixtures__/manifest';
import type { VaultCandidateInput } from '@/modules/gerovault/contracts';
import { clearDbCache } from './wallet-db';
import { VaultStoreError, vaultStore } from './vaultStore';
import { bannerImage, picture, pngBytes, webpBytes } from '@/modules/gerovault/look/__fixtures__/webp';

let people: TestParticipant[];
let vault: VaultScripts;
let id: string;
let manifest: VaultManifest;
let other: { vault: VaultScripts; id: string };

beforeAll(async () => {
  ({ people, vault, id, manifest } = await vectorFixture());
  const otherVault = await buildVaultFromParticipants({
    template: { kind: 'standard', threshold: 2 },
    owners: people.slice(1, 4).map(p => ({ vaultKeys: p.vaultKeys })),
  });
  other = { vault: otherVault, id: vaultId(otherVault, 'preprod') };
});

let nextWallet = 207100;
const wallets: number[] = [];
function walletId(): number {
  const wallet = nextWallet++;
  wallets.push(wallet);
  return wallet;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const wallet of wallets.splice(0)) {
    clearDbCache(wallet);
    await Dexie.delete(`wallet-${wallet}`);
  }
});

/** The vector vault (owners: people 0, 1 and 2, 2 of 3, preprod) as this wallet, person 0, adds it. */
function candidate(overrides: Partial<VaultCandidateInput> = {}): VaultCandidateInput {
  return {
    vaultId: id,
    network: 'preprod',
    origin: 'created',
    name: 'Treasury',
    paymentScriptCbor: vault.payment.cbor,
    stakeScriptCbor: vault.stake.cbor,
    participants: people.slice(0, 3).map((p, i) => ({ role: 'owner', vaultKeys: p.vaultKeys, label: `Owner ${i + 1}`, self: i === 0 })),
    ownIndex: 1,
    ...overrides,
  };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(VaultStoreError);
  return (error as VaultStoreError).code;
}

describe('vault store', () => {
  it('adds a candidate that reads back with its keys, scripts and times', async () => {
    const wallet = walletId();
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const added = await vaultStore.addCandidate(wallet, candidate());
    expect(added).toMatchObject({
      recordVersion: 1,
      kind: 'native',
      vaultId: id,
      network: 'preprod',
      status: 'candidate',
      origin: 'created',
      name: 'Treasury',
      paymentScriptHash: vault.payment.hash,
      stakeScriptHash: vault.stake.hash,
      ownIndex: 1,
      manifest: null,
      verifications: [],
      createdAt: 1_800_000_000_000,
      updatedAt: 1_800_000_000_000,
      acceptedAt: null,
    });
    clearDbCache(wallet);
    const read = await vaultStore.get(wallet, id);
    expect(read).toEqual(added);
    expect(read!.participants.map(p => [p.credential, p.self, p.label])).toEqual(
      people.slice(0, 3).map((p, i) => [p.credential, i === 0, `Owner ${i + 1}`]),
    );
    for (const [i, participant] of read!.participants.entries()) {
      expect(participant.vaultKeys.payment).toMatch(/^addr_shared_vk1/);
      expect(parseVaultPublicKeys(participant.vaultKeys)).toEqual(people[i].vaultKeys);
    }
    expect(await vaultStore.list(wallet)).toEqual([added]);
  });

  it('keeps each wallet\'s vaults apart', async () => {
    const [mine, theirs] = [walletId(), walletId()];
    await vaultStore.addCandidate(mine, candidate());
    expect(await vaultStore.list(theirs)).toEqual([]);
    expect(await vaultStore.get(theirs, id)).toBeUndefined();
  });

  it('refuses a vault id the scripts and network do not give', async () => {
    const wallet = walletId();
    expect(await refusal(vaultStore.addCandidate(wallet, candidate({ vaultId: vaultId(vault, 'preview') })))).toBe('VAULT_ID_MISMATCH');
    expect(await refusal(vaultStore.addCandidate(wallet, candidate({ network: 'preview' })))).toBe('VAULT_ID_MISMATCH');
    expect(await vaultStore.list(wallet)).toEqual([]);
  });

  it('refuses scripts that are not a vault template or not the same one', async () => {
    const wallet = walletId();
    expect(await refusal(vaultStore.addCandidate(wallet, candidate({ paymentScriptCbor: 'zz' })))).toBe('INVALID_INPUT');
    expect(await refusal(vaultStore.addCandidate(wallet, candidate({ paymentScriptCbor: '8200581c' + '00'.repeat(28) })))).toBe('INVALID_INPUT');
    // A 2 of 4 stake script beside the 2 of 3 payment script.
    const wide = await buildVaultFromParticipants({
      template: { kind: 'standard', threshold: 2 },
      owners: people.map(p => ({ vaultKeys: p.vaultKeys })),
    });
    expect(await refusal(vaultStore.addCandidate(wallet, candidate({ stakeScriptCbor: wide.stake.cbor })))).toBe('INVALID_INPUT');
    // Same shape, other keys: the scripts pass, the vault id does not.
    expect(await refusal(vaultStore.addCandidate(wallet, candidate({ stakeScriptCbor: other.vault.stake.cbor })))).toBe('VAULT_ID_MISMATCH');
  });

  it('refuses participants who are not exactly the scripts\' keys, or not one self', async () => {
    const wallet = walletId();
    const owners = people.slice(0, 3).map((p, i) => ({ role: 'owner' as const, vaultKeys: p.vaultKeys, self: i === 0 }));
    const cases: VaultCandidateInput['participants'][] = [
      owners.slice(0, 2),
      [...owners.slice(0, 2), { role: 'owner', vaultKeys: people[3].vaultKeys }],
      [...owners, { role: 'owner', vaultKeys: people[3].vaultKeys }],
      [owners[0], owners[1], { ...owners[2], role: 'backupHolder' }],
      owners.map(p => ({ ...p, self: false })),
      owners.map(p => ({ ...p, self: true })),
      [owners[0], owners[1], owners[1]],
    ];
    for (const participants of cases) {
      expect(await refusal(vaultStore.addCandidate(wallet, candidate({ participants })))).toBe('INVALID_INPUT');
    }
    expect(await vaultStore.list(wallet)).toEqual([]);
  });

  it('takes an imported vault whose stake credential is its payment script, and only an imported one', async () => {
    const wallet = walletId();
    const shared = { payment: vault.payment, stake: vaultScript(ROLE.STAKE, vault.payment.script) };
    const input = candidate({ origin: 'imported', stakeScriptCbor: shared.stake.cbor, vaultId: vaultId(shared, 'preprod') });
    expect(await refusal(vaultStore.addCandidate(wallet, { ...input, origin: 'created' }))).toBe('INVALID_INPUT');
    const record = await vaultStore.addCandidate(wallet, input);
    expect(record.stakeScriptHash).toBe(record.paymentScriptHash);
    // The participants still have to be exactly the script's keys.
    const outsider = candidate({
      origin: 'imported',
      stakeScriptCbor: shared.stake.cbor,
      vaultId: vaultId(shared, 'preprod'),
      participants: [...people.slice(0, 2), people[3]].map((p, i) => ({ role: 'owner' as const, vaultKeys: p.vaultKeys, self: i === 0 })),
    });
    expect(await refusal(vaultStore.addCandidate(walletId(), outsider))).toBe('INVALID_INPUT');
  });

  it('refuses a bad index, network, origin, label or wallet id', async () => {
    const wallet = walletId();
    for (const overrides of [
      { ownIndex: -1 }, { ownIndex: 2 ** 31 }, { ownIndex: 1.5 },
      { network: 'testnet' as never }, { origin: 'synced' as never }, { name: 'bad\u0000name' },
    ]) {
      expect(await refusal(vaultStore.addCandidate(wallet, candidate(overrides)))).toBe('INVALID_INPUT');
    }
    expect(await refusal(vaultStore.list(-1))).toBe('INVALID_INPUT');
    expect(await refusal(vaultStore.get(wallet, 'ABC'))).toBe('INVALID_INPUT');
  });

  it('takes this wallet at index 0, which the dApp signing guard then refuses as well', async () => {
    const wallet = walletId();
    expect((await vaultStore.addCandidate(wallet, candidate({ ownIndex: 0 }))).ownIndex).toBe(0);
  });

  it('refuses the same vault twice', async () => {
    const wallet = walletId();
    await vaultStore.addCandidate(wallet, candidate());
    expect(await refusal(vaultStore.addCandidate(wallet, candidate({ name: 'Again' })))).toBe('VAULT_EXISTS');
    expect((await vaultStore.get(wallet, id))!.name).toBe('Treasury');
  });

  it('accepts a candidate once, with the manifest of this vault only', async () => {
    const wallet = walletId();
    await vaultStore.addCandidate(wallet, candidate());
    await vaultStore.addCandidate(wallet, candidate({
      vaultId: other.id,
      paymentScriptCbor: other.vault.payment.cbor,
      stakeScriptCbor: other.vault.stake.cbor,
      participants: people.slice(1, 4).map((p, i) => ({ role: 'owner', vaultKeys: p.vaultKeys, self: i === 0 })),
    }));
    const bytes = encodeManifest(manifest);
    expect(await refusal(vaultStore.accept(wallet, other.id, { manifest: bytes }))).toBe('MANIFEST_INVALID');
    expect(await refusal(vaultStore.accept(wallet, id, { manifest: bytes.slice(0, -2) }))).toBe('MANIFEST_INVALID');

    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_500_000);
    const accepted = await vaultStore.accept(wallet, id, { manifest: bytes });
    expect(accepted).toMatchObject({ status: 'accepted', acceptedAt: 1_800_000_500_000, updatedAt: 1_800_000_500_000 });
    expect(accepted.manifest).toMatchObject({ cbor: bytes, version: 1 });
    expect(await refusal(vaultStore.accept(wallet, id))).toBe('NOT_A_CANDIDATE');
    expect(await refusal(vaultStore.accept(wallet, 'ab'.repeat(32)))).toBe('NOT_FOUND');
    expect((await vaultStore.list(wallet, { status: 'accepted' })).map(v => v.vaultId)).toEqual([id]);
    expect((await vaultStore.list(wallet, { status: 'candidate' })).map(v => v.vaultId)).toEqual([other.id]);
    expect(await vaultStore.list(wallet, { network: 'preview' })).toEqual([]);
  });

  it('updates the name, labels, manifest and verification records, and nothing else', async () => {
    const wallet = walletId();
    await vaultStore.addCandidate(wallet, candidate());
    const record = numberVerification(manifest, people[1].credential, 1_800_000_000);
    const updated = await vaultStore.update(wallet, id, {
      name: null,
      labels: { [people[1].credential]: 'Bob', [people[2].credential]: null },
      manifest: encodeManifest(manifest),
      verifications: [record],
    });
    expect(updated.name).toBeUndefined();
    expect(updated.participants.map(p => p.label)).toEqual(['Owner 1', 'Bob', undefined]);
    expect(updated.manifest?.version).toBe(1);
    expect(updated.verifications).toEqual([record]);
    expect(await vaultStore.get(wallet, id)).toEqual(updated);

    // The same revision again is fine; scripts, keys and status are never patched.
    await vaultStore.update(wallet, id, { manifest: encodeManifest(manifest) });
    for (const patch of [{ ownIndex: 2 }, { status: 'accepted' }, { paymentScriptCbor: other.vault.payment.cbor }]) {
      expect(await refusal(vaultStore.update(wallet, id, patch as never))).toBe('INVALID_INPUT');
    }
    expect(await refusal(vaultStore.update(wallet, id, { labels: { [people[3].credential]: 'Mallory' } }))).toBe('INVALID_INPUT');
    expect(await refusal(vaultStore.update(wallet, id, {
      verifications: [numberVerification(manifest, people[3].credential, 1_800_000_000)],
    }))).toBe('INVALID_INPUT');
    expect(await refusal(vaultStore.update(wallet, other.id, { name: 'Nope' }))).toBe('NOT_FOUND');
  });

  it('throws when the wallet database cannot be opened, never answering "no vaults"', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(Dexie.prototype, 'open').mockRejectedValueOnce(new Error('injected open failure'));
    expect(await refusal(vaultStore.list(walletId()))).toBe('STORE_UNAVAILABLE');
  });

  it('a first manifest without device bindings may take the bindings of its owners (GV-22); any other change at its version is a rollback', async () => {
    const wallet = walletId();
    const owners = people.slice(0, 3).map(p => ({ vaultKeys: p.vaultKeys }));
    const bare = newManifest({ vault, network: 'preprod', owners, revisedAt: 1_800_000_000 });
    const device = await signedBinding({ vaultId: id, role: 'owner', participant: people[0], device: 1 });
    const bound = newManifest({ vault, network: 'preprod', owners: [{ ...owners[0], devices: [device] }, owners[1], owners[2]], revisedAt: 1_800_000_500 });
    await vaultStore.addCandidate(wallet, candidate({ manifest: encodeManifest(bare) }));

    // The same vault a second later with nothing added: another revision of version 1.
    const retimed = newManifest({ vault, network: 'preprod', owners, revisedAt: 1_800_000_001 });
    expect(await refusal(vaultStore.update(wallet, id, { manifest: encodeManifest(retimed) }))).toBe('MANIFEST_ROLLBACK');

    const updated = await vaultStore.update(wallet, id, { manifest: encodeManifest(bound) });
    expect(updated.manifest?.cbor).toBe(encodeManifest(bound));
    // Once a binding is stored, nothing at that version replaces it: not the bare one, not other bindings.
    expect(await refusal(vaultStore.update(wallet, id, { manifest: encodeManifest(bare) }))).toBe('MANIFEST_ROLLBACK');
    const other = await signedBinding({ vaultId: id, role: 'owner', participant: people[0], device: 2 });
    const swapped = newManifest({ vault, network: 'preprod', owners: [{ ...owners[0], devices: [other] }, owners[1], owners[2]], revisedAt: 1_800_000_500 });
    expect(await refusal(vaultStore.update(wallet, id, { manifest: encodeManifest(swapped) }))).toBe('MANIFEST_ROLLBACK');
  });

  it('keeps which names this device gave, and this vault\u2019s notifications (GV-35)', async () => {
    const wallet = walletId();
    await vaultStore.addCandidate(wallet, candidate());
    let updated = await vaultStore.update(wallet, id, { labels: { [people[1].credential]: 'Bob', [people[2].credential]: 'Carol' } });
    expect(updated.labelsNamedHere).toEqual([people[1].credential, people[2].credential].sort());
    updated = await vaultStore.update(wallet, id, { labels: { [people[2].credential]: null } });
    expect(updated.labelsNamedHere).toEqual([people[1].credential]);

    updated = await vaultStore.update(wallet, id, { notifications: { signed: false } });
    updated = await vaultStore.update(wallet, id, { notifications: { governance: false, signed: true } });
    expect(updated.notifications).toEqual({ signed: true, governance: false });
    for (const notifications of [{ deposits: false }, { signed: 'no' }, null]) {
      expect(await refusal(vaultStore.update(wallet, id, { notifications } as never))).toBe('INVALID_INPUT');
    }
  });

  describe('removing a vault (GV-90)', () => {
    it('keeps only a tombstone: the scripts\u2019 hashes, the index and the role', async () => {
      const wallet = walletId();
      const added = await vaultStore.addCandidate(wallet, candidate({ manifest: encodeManifest(manifest) }));
      await vaultStore.accept(wallet, id);
      vi.spyOn(Date, 'now').mockReturnValue(1_800_000_500_000);
      const tombstone = await vaultStore.remove(wallet, id);
      expect(tombstone).toEqual({
        recordVersion: 1,
        kind: 'native',
        vaultId: id,
        network: 'preprod',
        status: 'removed',
        paymentScriptHash: vault.payment.hash,
        stakeScriptHash: vault.stake.hash,
        ownIndex: 1,
        ownRole: 'owner',
        removedFrom: 'accepted',
        createdAt: added.createdAt,
        removedAt: 1_800_000_500_000,
      });
      expect(await vaultStore.removed(wallet)).toEqual([tombstone]);
      // Removing it again answers the same tombstone.
      expect(await vaultStore.remove(wallet, id)).toEqual(tombstone);
    });

    it('never lists or gets a removed vault, and changes nothing of it', async () => {
      const wallet = walletId();
      await vaultStore.addCandidate(wallet, candidate());
      await vaultStore.remove(wallet, id);
      expect(await vaultStore.list(wallet)).toEqual([]);
      expect(await vaultStore.get(wallet, id)).toBeUndefined();
      expect(await refusal(vaultStore.update(wallet, id, { name: 'Back' }))).toBe('NOT_FOUND');
      expect(await refusal(vaultStore.accept(wallet, id))).toBe('NOT_FOUND');
      expect(await refusal(vaultStore.remove(wallet, other.id))).toBe('NOT_FOUND');
    });

    it('keeps a removed vault\u2019s index among the wallet\u2019s indexes', async () => {
      const wallet = walletId();
      await vaultStore.addCandidate(wallet, candidate());
      await vaultStore.addCandidate(wallet, candidate({
        vaultId: other.id,
        paymentScriptCbor: other.vault.payment.cbor,
        stakeScriptCbor: other.vault.stake.cbor,
        participants: people.slice(1, 4).map((p, i) => ({ role: 'owner', vaultKeys: p.vaultKeys, self: i === 0 })),
        ownIndex: 2,
      }));
      await vaultStore.remove(wallet, id);
      expect(await vaultStore.indexes(wallet)).toEqual([
        { vaultId: id, ownIndex: 1, status: 'removed' },
        { vaultId: other.id, ownIndex: 2, status: 'candidate' },
      ]);
    });

    it('takes the vault back as a new one: the full record replaces the tombstone', async () => {
      const wallet = walletId();
      await vaultStore.addCandidate(wallet, candidate());
      await vaultStore.remove(wallet, id);
      const back = await vaultStore.addCandidate(wallet, candidate({ origin: 'restored', name: 'Restored' }));
      expect(back).toMatchObject({ status: 'candidate', origin: 'restored', name: 'Restored' });
      expect(await vaultStore.get(wallet, id)).toEqual(back);
      expect(await vaultStore.removed(wallet)).toEqual([]);
    });
  });

  it('remembers a close-out on this device, and forgets it (GV-91)', async () => {
    const wallet = walletId();
    await vaultStore.addCandidate(wallet, candidate());
    const destination = 'addr_test1vzs0vqxnxn6w5tyezsrj0gs3lgl3l9z3v8g4fq9xr3q8t8c4hd5yq';
    let updated = await vaultStore.update(wallet, id, { closeOut: { destination, startedAt: 1_800_000_000_000 } });
    expect(updated.closeOut).toEqual({ destination, startedAt: 1_800_000_000_000 });
    updated = await vaultStore.update(wallet, id, { closeOut: { destination, startedAt: 1_800_000_000_000, closedAt: 1_800_100_000_000 } });
    expect(updated.closeOut?.closedAt).toBe(1_800_100_000_000);
    for (const closeOut of [
      { destination: 'not an address', startedAt: 1 },
      { destination, startedAt: 0 },
      { destination, startedAt: 5, closedAt: 4 },
      { destination, startedAt: 5, extra: 1 },
    ]) {
      expect(await refusal(vaultStore.update(wallet, id, { closeOut } as never))).toBe('INVALID_INPUT');
    }
    updated = await vaultStore.update(wallet, id, { closeOut: null });
    expect(updated.closeOut).toBeUndefined();
  });

  it('remembers a change of owners of an accepted vault on this device, and forgets it (GV-110)', async () => {
    const wallet = walletId();
    await vaultStore.addCandidate(wallet, candidate());
    const change = { startedAt: 1_800_000_000_000, change: 'krk.0.2', walletId: 4 };
    // A candidate is not the user's yet: nothing to change.
    expect(await refusal(vaultStore.update(wallet, id, { ownerChange: change }))).toBe('INVALID_INPUT');
    await vaultStore.accept(wallet, id);
    let updated = await vaultStore.update(wallet, id, { ownerChange: change });
    expect(updated.ownerChange).toEqual(change);
    updated = await vaultStore.update(wallet, id, { ownerChange: { ...change, setupId: 'a'.repeat(32), successorVaultId: 'b'.repeat(64) } });
    expect(updated.ownerChange).toEqual({ ...change, setupId: 'a'.repeat(32), successorVaultId: 'b'.repeat(64) });
    for (const ownerChange of [
      { ...change, change: 'not a change' },
      { ...change, startedAt: 0 },
      { ...change, walletId: 0 },
      { ...change, setupId: 'A'.repeat(32) },
      { ...change, successorVaultId: 'b'.repeat(63) },
      { ...change, extra: 1 },
    ]) {
      expect(await refusal(vaultStore.update(wallet, id, { ownerChange } as never))).toBe('INVALID_INPUT');
    }
    updated = await vaultStore.update(wallet, id, { ownerChange: null });
    expect(updated.ownerChange).toBeUndefined();
  });

  describe('a vault\u2019s look on this device', () => {
    async function acceptedVault(): Promise<number> {
      const wallet = walletId();
      await vaultStore.addCandidate(wallet, candidate());
      await vaultStore.accept(wallet, id);
      return wallet;
    }

    it('keeps a picture, a banner and a description in the vault\u2019s own row, and reads them back', async () => {
      const wallet = await acceptedVault();
      const look = { banner: { image: bannerImage(2048) }, picture: picture(1024), description: 'School fees and the house fund.' };
      const updated = await vaultStore.update(wallet, id, { look });
      expect(updated.look).toEqual(look);
      // Its own copy of the bytes: changing what was passed in changes nothing stored.
      look.picture.bytes.fill(0);
      clearDbCache(wallet);
      const read = await vaultStore.get(wallet, id);
      expect(read!.look!.picture!.bytes).toEqual(picture(1024).bytes);
      expect(read!.look!.picture!.bytes).toBeInstanceOf(Uint8Array);
      expect(read!.look!.banner).toEqual({ image: bannerImage(2048) });
      expect(read!.look!.description).toBe('School fees and the house fund.');
      // Nothing else of the vault moved.
      expect(read!.name).toBe('Treasury');
      expect(read!.status).toBe('accepted');
    });

    it('takes each preset, and replaces the whole look', async () => {
      const wallet = await acceptedVault();
      for (const preset of ['lagoon', 'deepsea', 'aurora', 'ember', 'slate', 'graphite'] as const) {
        expect((await vaultStore.update(wallet, id, { look: { banner: { preset }, description: 'Ops' } })).look).toEqual({ banner: { preset }, description: 'Ops' });
      }
      expect((await vaultStore.update(wallet, id, { look: { picture: picture() } })).look).toEqual({ picture: picture() });
    });

    it('goes back to the default look with null, or with a look that says nothing', async () => {
      const wallet = await acceptedVault();
      await vaultStore.update(wallet, id, { look: { banner: { preset: 'ember' } } });
      const cleared = await vaultStore.update(wallet, id, { look: null });
      expect(cleared.look).toBeUndefined();
      expect('look' in (await vaultStore.get(wallet, id))!).toBe(false);
      await vaultStore.update(wallet, id, { look: { banner: { preset: 'ember' } } });
      expect((await vaultStore.update(wallet, id, { look: {} })).look).toBeUndefined();
      // Another patch leaves the look alone.
      await vaultStore.update(wallet, id, { look: { description: 'Kept' } });
      expect((await vaultStore.update(wallet, id, { name: 'Renamed' })).look).toEqual({ description: 'Kept' });
    });

    it('refuses anything but a clean description, a known preset and WebP images of the exact size', async () => {
      const wallet = await acceptedVault();
      const refused: unknown[] = [
        { description: 'a'.repeat(161) },
        { description: 'two\nlines' },
        { description: 'over\u202Eride' },
        { description: ' padded ' },
        { description: '' },
        { description: 7 },
        { banner: { preset: 'sunset' } },
        { banner: { preset: 'ember', image: bannerImage() } },
        { banner: 'ember' },
        { banner: { image: picture() } },
        { banner: { image: { ...bannerImage(), bytes: webpBytes(1200, 400, 256 * 1024 + 2) } } },
        { picture: bannerImage() },
        { picture: { ...picture(), bytes: pngBytes(256, 256) } },
        { picture: { ...picture(), type: 'image/svg+xml', bytes: new TextEncoder().encode('<svg/>') } },
        { picture: { ...picture(), bytes: webpBytes(256, 256, 64 * 1024 + 2) } },
        { picture: { ...picture(), bytes: webpBytes(512, 512) } },
        { picture: { ...picture(), bytes: webpBytes(256, 256, 64, { animated: true }) } },
        { picture: { ...picture(), bytes: Array.from(picture().bytes) } },
        { picture: 'data:image/webp;base64,AAAA' },
        { url: 'https://example.com/a.webp' },
        'lagoon',
      ];
      for (const look of refused) {
        expect(await refusal(vaultStore.update(wallet, id, { look } as never)), JSON.stringify(look).slice(0, 80)).toBe('INVALID_INPUT');
      }
      expect((await vaultStore.get(wallet, id))!.look).toBeUndefined();
    });

    it('is for accepted vaults only, and goes when the vault is removed', async () => {
      const wallet = walletId();
      await vaultStore.addCandidate(wallet, candidate());
      expect(await refusal(vaultStore.update(wallet, id, { look: { banner: { preset: 'ember' } } }))).toBe('INVALID_INPUT');
      await vaultStore.accept(wallet, id);
      await vaultStore.update(wallet, id, { look: { banner: { preset: 'ember' }, picture: picture() } });
      const tombstone = await vaultStore.remove(wallet, id);
      expect('look' in tombstone).toBe(false);
    });
  });
});
