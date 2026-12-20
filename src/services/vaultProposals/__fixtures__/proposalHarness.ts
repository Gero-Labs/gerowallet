/**
 * Devices for the proposal specs: each owner's extension with its own private store, its device
 * keys, its vault record and the proposal service, all against one fake gero-sync. Test keys only
 * (the manifest specs' participants).
 */
import type { Cardano } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import type { KeylessRole, KeylessVaultRecord, UnsignedTxBundle, VaultRecord, VaultWitnessFile } from '@/modules/gerovault/contracts';
import { buildVaultSpend } from '@/modules/gerovault/spend/buildSpend';
import { createUnsignedBundle, signingFileText } from '@/modules/gerovault/spend/bundle';
import { spendContextOf } from '@/modules/gerovault/spend/vaultSpendContext';
import { createWitnessFile } from '@/modules/gerovault/spend/witnesses';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, seededRandom, testReader, type FundingTx } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { backupPathOpensAtMs, encodeManifest, encodeVaultPublicKeys, manifestHash, vaultKeyHashes, verificationDigest, type VaultManifest } from '@/shared/gerovault';
import { verifyDRepKeyAnnouncement } from '@/shared/gerovault/drepKeys';
import { fixedRandom, type RoomDevice, type TestRoom } from '@/shared/gerovault/proposals/__fixtures__/room';
import { memoryInviteKv } from '@/services/vaultInvites/inviteRecords';
import { createProposalApi } from '../proposalApi';
import { createProposalService, type ProposalService, type ProposalServiceDeps } from '../proposalService';
import type { FakeRooms } from './fakeRooms';

/** The chain tip the specs build at, and its time on preprod's clock. */
export const TIP = 80_000_000;
export const TIP_MS = backupPathOpensAtMs('preprod', TIP) as number;
export const NAMES = ['Adam', 'Dana', 'Yuval', 'Noa'];
export const RIGHT = 'right';

/** The record owner `self`'s wallet holds for the room's vault, with `manifest` as its accepted manifest. */
export async function recordFor(room: TestRoom, self: number, manifest: VaultManifest | null = room.manifest): Promise<VaultRecord> {
  const participants = await Promise.all(room.people.map(async (p, i) => {
    const hashes = await vaultKeyHashes(p.vaultKeys);
    return { role: 'owner' as const, credential: hashes.payment, stakeKeyHash: hashes.stake, vaultKeys: encodeVaultPublicKeys(p.vaultKeys), label: NAMES[i], self: i === self };
  }));
  return {
    recordVersion: 1,
    kind: 'native',
    vaultId: room.id,
    network: 'preprod',
    status: 'accepted',
    origin: 'created',
    name: 'Ops petty cash',
    paymentScriptCbor: room.vault.payment.cbor,
    stakeScriptCbor: room.vault.stake.cbor,
    paymentScriptHash: room.vault.payment.hash,
    stakeScriptHash: room.vault.stake.hash,
    participants,
    ownIndex: room.people[self].index,
    manifest: manifest ? { cbor: encodeManifest(manifest), hash: manifestHash(manifest), version: manifest.version } : null,
    verifications: [],
    createdAt: 1,
    updatedAt: 1,
    acceptedAt: 1,
  };
}

/** Owner `owner`'s witness file over a bundle, signed with the vault payment key as the wallet would. */
export function witnessBy(room: TestRoom, owner: number, bundle: UnsignedTxBundle, now = TIP_MS): VaultWitnessFile {
  const p = room.people[owner];
  const signature = p.signer.sign(HexBlob(bundle.txId)).hex();
  return createWitnessFile(bundle, { credential: p.credential }, [{ vkey: p.vaultKeys.payment, signature }], now);
}

export interface HarnessDevice {
  readonly name: string;
  /** The owner this device is bound under, and its wallet id (owner index + 1). */
  readonly owner: number;
  readonly walletId: number;
  readonly device: RoomDevice;
  readonly kv: ReturnType<typeof memoryInviteKv>;
  readonly records: Map<string, VaultRecord>;
  readonly logs: string[];
  service: ProposalService;
  /** How many times the wallet's signing flow ran. */
  signs: number;
  /** A new service over the same private store: a worker restart. */
  restart(): void;
}

export interface DeviceOptions {
  readonly manifest?: VaultManifest | null;
  readonly verified?: boolean;
  readonly deps?: Partial<ProposalServiceDeps>;
}

/** One owner's extension: `device` is its bound test device, `owner` the owner it belongs to. */
export async function makeDevice(rooms: FakeRooms, now: () => number, room: TestRoom, owner: number, device: RoomDevice, options: DeviceOptions = {}): Promise<HarnessDevice> {
  const name = `${NAMES[owner].toLowerCase()}-${device.n}`;
  const kv = memoryInviteKv();
  const walletId = owner + 1;
  const records = new Map<string, VaultRecord>([[room.id, await recordFor(room, owner, options.manifest === undefined ? room.manifest : options.manifest)]]);
  const logs: string[] = [];
  const d: HarnessDevice = {
    name, owner, walletId, device, kv, records, logs,
    service: undefined as unknown as ProposalService,
    signs: 0,
    restart() {
      d.service = createProposalService({
        api: createProposalApi(rooms.transport(name), { now }),
        kv,
        device: {
          vaultKey: async () => ({ secret: new Uint8Array(32), publicKey: Uint8Array.from(Buffer.from(device.ed25519Pub, 'hex')) }),
          inviteKey: async () => ({ secret: device.x25519Secret, publicKey: device.x25519Pub }),
          sign: (_key, digest) => device.sign(digest),
        },
        vaults: {
          walletIds: async () => [walletId],
          list: async id => (id === walletId ? [...records.values()] : []),
          get: async (id, vaultId) => (id === walletId ? records.get(vaultId) : undefined),
          // As the vault store keeps them: verified against the vault, the first key per owner counts.
          update: async (id, vaultId, patch) => {
            const record = id === walletId ? records.get(vaultId) : undefined;
            if (!record) throw Object.assign(new Error('no vault'), { code: 'NOT_FOUND' });
            const owners = record.participants.filter(p => p.role === 'owner').map(p => p.credential);
            const check = await verifyDRepKeyAnnouncement(patch.drepKey, { vaultId, network: record.network, owners });
            if (check.ok === false) throw Object.assign(new Error('invalid'), { code: 'DREP_KEY_INVALID' });
            const { credential, drepKey } = check.announcement;
            const held = record.drep?.keys[credential];
            if (held !== undefined && held !== drepKey) throw Object.assign(new Error('conflict'), { code: 'DREP_KEY_CONFLICT' });
            records.set(vaultId, { ...record, drep: { keys: { ...record.drep?.keys, [credential]: drepKey }, announcements: { ...record.drep?.announcements, [credential]: patch.drepKey } } });
          },
          // A removed vault is no longer listed (its tombstone is the store's business).
          remove: async (id, vaultId) => {
            if (id !== walletId || !records.delete(vaultId)) throw Object.assign(new Error('no vault'), { code: 'NOT_FOUND' });
          },
        },
        manifestVerified: async () => options.verified !== false,
        signBundle: async input => {
          // The spending password, or a PassKey wallet's root key bytes (96 of them), as the real flow takes.
          const keyBytes = Array.isArray(input.privateKeyBytes) && input.privateKeyBytes.length === 96;
          if (input.password !== RIGHT && !keyBytes) throw Object.assign(new Error('wrong password'), { code: 'wrong-password' });
          d.signs++;
          return witnessBy(room, owner, input.bundle, now());
        },
        random: fixedRandom(`${name} random`),
        now,
        log: message => { logs.push(message); },
        ...options.deps,
      });
    },
  };
  d.restart();
  return d;
}

/**
 * The keyless record (GV-153) a viewer's or proposer's wallet holds for the room's vault, as
 * `keylessVaultStore` writes it; verified (the number compared) unless `verified` is false.
 */
export function keylessRecordFor(room: TestRoom, role: KeylessRole, device: RoomDevice, options: { verified?: boolean; manifest?: VaultManifest } = {}): KeylessVaultRecord {
  const manifest = options.manifest ?? room.manifest;
  return {
    recordVersion: 1,
    kind: 'keyless',
    vaultId: room.id,
    network: 'preprod',
    role,
    deviceId: device.binding.deviceId,
    name: 'Ops treasury',
    paymentScriptCbor: room.vault.payment.cbor,
    stakeScriptCbor: room.vault.stake.cbor,
    paymentScriptHash: room.vault.payment.hash,
    stakeScriptHash: room.vault.stake.hash,
    manifest: { cbor: encodeManifest(manifest), hash: manifestHash(manifest), version: manifest.version },
    ...(options.verified === false ? {} : { verified: { at: 1, digest: verificationDigest(manifest) } }),
    createdAt: 1,
    updatedAt: 1,
  };
}

export interface KeylessHarnessDevice extends HarnessDevice {
  /** The wallet's keyless records: what `keylessVaultStore` holds for it. */
  readonly keyless: Map<string, KeylessVaultRecord>;
}

/**
 * A device that holds no key of the vault (GV-153): its wallet holds the vault only as a keyless
 * record in `role`, and `device` is bound in the manifest in that role. Its wallet signs nothing.
 */
export async function makeKeylessDevice(rooms: FakeRooms, now: () => number, room: TestRoom, role: KeylessRole, device: RoomDevice, options: { verified?: boolean; record?: KeylessVaultRecord; deps?: Partial<ProposalServiceDeps> } = {}): Promise<KeylessHarnessDevice> {
  const name = `${role}-${device.n}`;
  const kv = memoryInviteKv();
  const walletId = 100 + device.n;
  const keyless = new Map<string, KeylessVaultRecord>([[room.id, options.record ?? keylessRecordFor(room, role, device, options)]]);
  const logs: string[] = [];
  const d: KeylessHarnessDevice = {
    name, owner: -1, walletId, device, kv, records: new Map(), keyless, logs,
    service: undefined as unknown as ProposalService,
    signs: 0,
    restart() {
      d.service = createProposalService({
        api: createProposalApi(rooms.transport(name), { now }),
        kv,
        device: {
          vaultKey: async () => ({ secret: new Uint8Array(32), publicKey: Uint8Array.from(Buffer.from(device.ed25519Pub, 'hex')) }),
          inviteKey: async () => ({ secret: device.x25519Secret, publicKey: device.x25519Pub }),
          sign: (_key, digest) => device.sign(digest),
        },
        vaults: {
          walletIds: async () => [walletId],
          list: async () => [],
          get: async () => undefined,
          update: async () => { throw Object.assign(new Error('no vault'), { code: 'NOT_FOUND' }); },
          remove: async () => { throw Object.assign(new Error('no vault'), { code: 'NOT_FOUND' }); },
          keyless: {
            list: async id => (id === walletId ? [...keyless.values()] : []),
            get: async (id, vaultId) => (id === walletId ? keyless.get(vaultId) : undefined),
            remove: async (id, vaultId) => id === walletId && keyless.delete(vaultId),
          },
        },
        // The owners' funding gate is never asked of a keyless device.
        manifestVerified: async () => { throw new Error('A keyless device never asks the funding gate'); },
        signBundle: async () => {
          d.signs++;
          throw new Error('a keyless device has no key to sign with');
        },
        random: fixedRandom(`${name} random`),
        now,
        log: message => { logs.push(message); },
        ...options.deps,
      });
    },
  };
  d.restart();
  return d;
}

export interface TestSpend {
  readonly bundle: UnsignedTxBundle;
  readonly text: string;
  readonly funding: FundingTx;
}

/**
 * An unsigned bundle that pays `lovelace` from the room's vault to a payee, built at `TIP`.
 * `padding` adds that many small outputs to the funding transaction, to make the bundle file large
 * enough for several chunks. `seed` gives another funding transaction, so another bundle.
 */
/** `held`: tokens the vault's funding output carries; `assets`: those the payment sends (GV-156). */
export async function testSpend(room: TestRoom, options: { lovelace?: bigint; padding?: number; seed?: number; held?: Map<Cardano.AssetId, bigint>; assets?: Map<Cardano.AssetId, bigint> } = {}): Promise<TestSpend> {
  const context = await spendContextOf(await recordFor(room, 0));
  const pad = Array.from({ length: options.padding ?? 0 }, () => lovelaceOutput(payeeAddress('b2'), 1_000_000n));
  const funding = fundingTransaction([lovelaceOutput(context.baseAddress, 60_000_000n, options.held), ...pad], options.seed ?? 0);
  const { reader } = testReader([funding]);
  const built = await buildVaultSpend({
    context,
    utxos: (await reader.utxos(context.baseAddress)).filter(([, out]) => String(out.address) === context.baseAddress),
    recipients: [{ address: payeeAddress(), lovelace: options.lovelace ?? 12_000_000n, ...(options.assets ? { assets: options.assets } : {}) }],
    protocolParameters: TEST_PARAMS,
    currentSlot: TIP,
    random: seededRandom(7),
  });
  const bundle = await createUnsignedBundle(context, built, reader.txCbor, TIP_MS);
  return { bundle, text: signingFileText(bundle), funding };
}
