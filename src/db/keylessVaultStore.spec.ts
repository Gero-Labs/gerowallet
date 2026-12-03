// The keyless vault store (GV-153 #1928): a viewer's or a proposer's record of a vault it holds no
// key of, taken from the manifest and checked against it on every write. Test keys only.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  encodeManifest,
  manifestHash,
  nextManifestRevision,
  nextRevisionRemovingDevice,
  verificationDigest,
  type VaultManifest,
} from '@/shared/gerovault';
import { VECTOR_REVISED_AT, removalBy } from '@/shared/gerovault/__fixtures__/manifest';
import { testRoom, type TestRoom } from '@/shared/gerovault/proposals/__fixtures__/room';
import type { KeylessVaultInput } from '@/modules/gerovault/contracts';
import { clearDbCache } from './wallet-db';
import { keylessVaultStore } from './keylessVaultStore';
import { VaultStoreError, vaultStore } from './vaultStore';

let room: TestRoom;
let other: TestRoom;
beforeAll(async () => {
  // Three owners, 2 of 3; proposer device 9 admitted by owner devices 1 and 2; viewer device 8 admitted by device 1.
  room = await testRoom(3, 2, [], [{ n: 9, admitters: [1, 2] }], [{ n: 8, admitter: 1 }]);
  other = await testRoom(2, 2);
}, 60_000);

let nextWallet = 208100;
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

const viewerId = () => room.viewers[0].binding.deviceId;
const proposerId = () => room.proposers[0].binding.deviceId;

function input(overrides: Partial<KeylessVaultInput> = {}, manifest: VaultManifest = room.manifest): KeylessVaultInput {
  return { vaultId: room.id, network: 'preprod', role: 'viewer', deviceId: viewerId(), manifest: encodeManifest(manifest), ...overrides };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(VaultStoreError);
  return (error as VaultStoreError).code;
}

/** The revision with owner 1's device removed: viewer 8 (admitted by it) and proposer 9 (by it and device 2) lapse. */
function lapsedRevision(): VaultManifest {
  const device = room.devices[0].binding;
  return nextRevisionRemovingDevice(room.manifest, { deviceId: device.deviceId, removal: removalBy(room.people[0], room.id, device), revisedAt: VECTOR_REVISED_AT + 60 });
}

describe('keyless vault store', () => {
  it('keeps a viewer and a proposer with the scripts and the manifest the manifest gives', async () => {
    const wallet = walletId();
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const viewer = await keylessVaultStore.add(wallet, input({ name: 'Ops treasury' }));
    expect(viewer).toMatchObject({
      recordVersion: 1,
      kind: 'keyless',
      vaultId: room.id,
      network: 'preprod',
      role: 'viewer',
      deviceId: viewerId(),
      name: 'Ops treasury',
      paymentScriptCbor: room.vault.payment.cbor,
      stakeScriptCbor: room.vault.stake.cbor,
      paymentScriptHash: room.vault.payment.hash,
      stakeScriptHash: room.vault.stake.hash,
      manifest: { cbor: encodeManifest(room.manifest), hash: manifestHash(room.manifest), version: 1 },
      createdAt: 1_800_000_000_000,
      updatedAt: 1_800_000_000_000,
    });
    expect(viewer.verified).toBeUndefined();
    expect(await keylessVaultStore.get(wallet, room.id)).toEqual(viewer);

    const proposerWallet = walletId();
    const proposer = await keylessVaultStore.add(proposerWallet, input({ role: 'proposer', deviceId: proposerId() }));
    expect(proposer.role).toBe('proposer');
    expect(await keylessVaultStore.list(proposerWallet)).toEqual([proposer]);
  });

  it('refuses a device the manifest does not bind in that role, and a manifest of another vault', async () => {
    const wallet = walletId();
    // The viewer's device named as a proposer, and the proposer's as a viewer.
    expect(await refusal(keylessVaultStore.add(wallet, input({ role: 'proposer' })))).toBe('MANIFEST_INVALID');
    expect(await refusal(keylessVaultStore.add(wallet, input({ deviceId: proposerId() })))).toBe('MANIFEST_INVALID');
    // An owner's device is not keyless, and an unknown one is nobody.
    expect(await refusal(keylessVaultStore.add(wallet, input({ deviceId: room.devices[0].binding.deviceId })))).toBe('MANIFEST_INVALID');
    expect(await refusal(keylessVaultStore.add(wallet, input({ deviceId: 'ab'.repeat(16) })))).toBe('MANIFEST_INVALID');
    // Another vault's manifest, another network, and no manifest at all.
    expect(await refusal(keylessVaultStore.add(wallet, input({}, other.manifest)))).toBe('MANIFEST_INVALID');
    expect(await refusal(keylessVaultStore.add(wallet, input({ network: 'mainnet' })))).toBe('MANIFEST_INVALID');
    expect(await refusal(keylessVaultStore.add(wallet, input({ manifest: '00' })))).toBe('MANIFEST_INVALID');
    expect(await refusal(keylessVaultStore.add(wallet, { ...input(), extra: 1 } as KeylessVaultInput))).toBe('INVALID_INPUT');
    expect(await refusal(keylessVaultStore.add(wallet, input({ role: 'owner' as never })))).toBe('INVALID_INPUT');
    expect(await keylessVaultStore.list(wallet)).toEqual([]);
  });

  it('refuses a device whose admission has lapsed when it is first kept, and keeps it through a later revision', async () => {
    const lapsed = lapsedRevision();
    const wallet = walletId();
    expect(await refusal(keylessVaultStore.add(wallet, input({}, lapsed)))).toBe('MANIFEST_INVALID');
    expect(await refusal(keylessVaultStore.add(wallet, input({ role: 'proposer', deviceId: proposerId() }, lapsed)))).toBe('MANIFEST_INVALID');
    // Kept while it stood: the revision is accepted (the room then refuses it: `deviceStanding`).
    await keylessVaultStore.add(wallet, input());
    const updated = await keylessVaultStore.update(wallet, room.id, { manifest: encodeManifest(lapsed) });
    expect(updated.manifest).toMatchObject({ version: 2, hash: manifestHash(lapsed) });
  });

  it('never goes back to an older revision or to another of the same version', async () => {
    const wallet = walletId();
    await keylessVaultStore.add(wallet, input());
    const second = nextManifestRevision(room.manifest, { roles: {}, revisedAt: VECTOR_REVISED_AT + 30 });
    const fork = nextManifestRevision(room.manifest, { roles: {}, revisedAt: VECTOR_REVISED_AT + 31 });
    await keylessVaultStore.update(wallet, room.id, { manifest: encodeManifest(second) });
    expect(await refusal(keylessVaultStore.update(wallet, room.id, { manifest: encodeManifest(room.manifest) }))).toBe('MANIFEST_ROLLBACK');
    expect(await refusal(keylessVaultStore.update(wallet, room.id, { manifest: encodeManifest(fork) }))).toBe('MANIFEST_ROLLBACK');
    // A revision that no longer names this device in its role is not this device's.
    const without = nextManifestRevision(second, { roles: { viewers: [] }, revisedAt: VECTOR_REVISED_AT + 90 });
    expect(await refusal(keylessVaultStore.update(wallet, room.id, { manifest: encodeManifest(without) }))).toBe('MANIFEST_INVALID');
    expect((await keylessVaultStore.get(wallet, room.id))?.manifest.version).toBe(2);
  });

  it('keeps a verification only for the digest of the stored manifest', async () => {
    const wallet = walletId();
    const digest = verificationDigest(room.manifest);
    expect(await refusal(keylessVaultStore.add(wallet, input({ verified: { at: 1, digest: 'cd'.repeat(32) } })))).toBe('MANIFEST_INVALID');
    await keylessVaultStore.add(wallet, input());
    expect(await refusal(keylessVaultStore.update(wallet, room.id, { verified: { at: 1, digest: verificationDigest(other.manifest) } }))).toBe('MANIFEST_INVALID');
    expect(await refusal(keylessVaultStore.update(wallet, room.id, { verified: { at: 0, digest } }))).toBe('INVALID_INPUT');
    const verified = await keylessVaultStore.update(wallet, room.id, { verified: { at: 1_800_000_000_000, digest } });
    expect(verified.verified).toEqual({ at: 1_800_000_000_000, digest });
    // A revision with the same keyed roles keeps the number, so the verification stays.
    const second = nextManifestRevision(room.manifest, { roles: {}, revisedAt: VECTOR_REVISED_AT + 30 });
    expect(verificationDigest(second)).toBe(digest);
    expect((await keylessVaultStore.update(wallet, room.id, { manifest: encodeManifest(second) })).verified).toEqual(verified.verified);
  });

  it('holds a vault keyed or keyless, never both', async () => {
    const wallet = walletId();
    await keylessVaultStore.add(wallet, input());
    const candidate = {
      vaultId: room.id,
      network: 'preprod' as const,
      origin: 'created' as const,
      paymentScriptCbor: room.vault.payment.cbor,
      stakeScriptCbor: room.vault.stake.cbor,
      participants: room.people.map((p, i) => ({ role: 'owner' as const, vaultKeys: p.vaultKeys, self: i === 0 })),
      ownIndex: 1,
    };
    expect(await refusal(vaultStore.addCandidate(wallet, candidate))).toBe('VAULT_EXISTS');

    const keyed = walletId();
    await vaultStore.addCandidate(keyed, candidate);
    expect(await refusal(keylessVaultStore.add(keyed, input()))).toBe('VAULT_EXISTS');
    // A removed vault's tombstone is not a vault held.
    await vaultStore.remove(keyed, room.id);
    expect((await keylessVaultStore.add(keyed, input())).role).toBe('viewer');
    expect(await refusal(keylessVaultStore.add(keyed, input()))).toBe('VAULT_EXISTS');
  });

  it('renames, removes, and refuses what it does not hold', async () => {
    const wallet = walletId();
    await keylessVaultStore.add(wallet, input({ name: 'Old' }));
    expect((await keylessVaultStore.update(wallet, room.id, { name: 'New' })).name).toBe('New');
    expect((await keylessVaultStore.update(wallet, room.id, { name: null })).name).toBeUndefined();
    expect(await refusal(keylessVaultStore.update(wallet, room.id, { role: 'proposer' } as never))).toBe('INVALID_INPUT');
    expect(await refusal(keylessVaultStore.update(wallet, other.id, { name: 'x' }))).toBe('NOT_FOUND');
    expect(await keylessVaultStore.remove(wallet, room.id)).toBe(true);
    expect(await keylessVaultStore.remove(wallet, room.id)).toBe(false);
    expect(await keylessVaultStore.get(wallet, room.id)).toBeUndefined();
    expect(await refusal(keylessVaultStore.get(wallet, 'not hex'))).toBe('INVALID_INPUT');
  });
});
