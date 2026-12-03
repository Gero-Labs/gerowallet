/**
 * GeroVault keyless participations (GV-153 #1928): the vaults this wallet's device follows as a
 * viewer or prepares requests for as a proposer, holding no vault key. One row per vault in the
 * wallet's `keyless_vaults` table (`schema.ts`, version 13); the record and the API are in
 * `src/modules/gerovault/contracts.ts`.
 *
 * Kept apart from the `vaults` table (`vaultStore.ts`) on purpose: every reader of a `VaultRecord`
 * (spending, signing, index allocation, the recovery package) assumes this wallet's own keyed
 * entry and index, and a keyless row has neither. The signing guard reads both tables
 * (`knownVaults.ts`), so a transaction touching a vault followed here is still refused by the
 * generic signers.
 *
 * A keyless device knows the vault only through its manifest, so everything but the name and the
 * verification mark is taken from the manifest, and checked on every write:
 * - the manifest decodes and describes this vault on this network, and its scripts give the id;
 * - the manifest binds `deviceId` in `role` (a viewer among the viewers, a proposer among the
 *   proposers), and on `add` that binding stands (not lapsed);
 * - a later manifest never goes back to an older revision, or to another of the same version, and
 *   still names this device in its role;
 * - a verification mark names the verification digest of the manifest stored with it.
 *
 * A wallet holds a vault keyed or keyless, never both: `add` refuses a vault the `vaults` table
 * holds (a removed vault's tombstone aside). Every failure is a `VaultStoreError`, and a database
 * that cannot be read throws, never answers "no vaults".
 */
import type Dexie from 'dexie';
import type { Table } from 'dexie';
import { getDb } from '@/db/wallet-db';
import {
  decodeManifest,
  deviceStanding,
  manifestScripts,
  readLabel,
  verificationDigest,
  vaultId as vaultIdOf,
  type OwnerDeviceBinding,
  type VaultManifest,
  type VaultNetwork,
} from '@/shared/gerovault';
import type {
  KeylessRole,
  KeylessVaultInput,
  KeylessVaultPatch,
  KeylessVaultRecord,
  KeylessVaultStore,
  KeylessVerification,
  StoredManifest,
} from '@/modules/gerovault/contracts';
import { VaultStoreError } from './vaultStore';

const TABLE = 'keyless_vaults';
const KEYED_TABLE = 'vaults';
const HEX16 = /^[0-9a-f]{32}$/;
const HEX32 = /^[0-9a-f]{64}$/;
const NETWORKS: readonly VaultNetwork[] = ['mainnet', 'preprod', 'preview'];
const ROLES: readonly KeylessRole[] = ['viewer', 'proposer'];
const INPUT_KEYS: readonly string[] = ['vaultId', 'network', 'role', 'deviceId', 'manifest', 'name', 'verified'];
const PATCH_KEYS: readonly string[] = ['name', 'manifest', 'verified'];

function invalid(message: string): never {
  throw new VaultStoreError('INVALID_INPUT', message);
}

function assertVaultId(vaultId: unknown): asserts vaultId is string {
  if (typeof vaultId !== 'string' || !HEX32.test(vaultId)) invalid('A vault id is 32 bytes of lowercase hex');
}

async function database(walletId: number): Promise<Dexie> {
  if (!Number.isSafeInteger(walletId) || walletId < 0) invalid('A wallet id is a non-negative integer');
  let db: Dexie | null;
  try {
    db = await getDb(walletId);
  } catch (error) {
    throw new VaultStoreError('STORE_UNAVAILABLE', 'The wallet database could not be opened', { cause: error });
  }
  if (!db) throw new VaultStoreError('STORE_UNAVAILABLE', 'The wallet database could not be opened');
  return db;
}

/**
 * Runs `work` in one transaction over the keyless table and the keyed one (which `add` reads).
 * Only Dexie calls and synchronous checks may run inside it.
 */
async function withTables<T>(
  walletId: number,
  mode: 'r' | 'rw',
  work: (keyless: Table<KeylessVaultRecord, string>, keyed: Table<{ status?: unknown }, string>) => Promise<T>,
): Promise<T> {
  const db = await database(walletId);
  try {
    return await db.transaction(mode, [TABLE, KEYED_TABLE], () => work(db.table<KeylessVaultRecord, string>(TABLE), db.table<{ status?: unknown }, string>(KEYED_TABLE)));
  } catch (error) {
    if (error instanceof VaultStoreError) throw error;
    throw new VaultStoreError('STORE_UNAVAILABLE', 'The keyless vaults of this wallet could not be read or written', { cause: error });
  }
}

function optionalName(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const label = readLabel(value);
  if (label === undefined) invalid('The vault name is not a valid label');
  return label;
}

/** The binding of `deviceId` in the manifest's slot for `role`, if any. */
export function keylessBinding(manifest: VaultManifest, role: KeylessRole, deviceId: string): OwnerDeviceBinding | undefined {
  const entries = role === 'viewer' ? manifest.roles.viewers : manifest.roles.proposers ?? [];
  return entries.flatMap(e => e.devices).find(b => b.deviceId === deviceId && b.role === role);
}

interface ReadManifest {
  readonly stored: StoredManifest;
  readonly manifest: VaultManifest;
}

/** The manifest as stored, after the checks every write makes. */
function readManifest(hex: unknown, vault: { vaultId: string; network: VaultNetwork; role: KeylessRole; deviceId: string }, mustStand: boolean): ReadManifest {
  if (typeof hex !== 'string') throw new VaultStoreError('MANIFEST_INVALID', 'A manifest is canonical CBOR, lowercase hex');
  const decoded = decodeManifest(hex);
  if (decoded.ok === false) throw new VaultStoreError('MANIFEST_INVALID', `The manifest does not decode (${decoded.code})`);
  const { manifest } = decoded;
  if (manifest.vaultId !== vault.vaultId || manifest.network !== vault.network) throw new VaultStoreError('MANIFEST_INVALID', 'The manifest describes another vault');
  if (vaultIdOf(manifestScripts(manifest), vault.network) !== vault.vaultId) throw new VaultStoreError('VAULT_ID_MISMATCH', 'The vault id is not the one the manifest\'s scripts give');
  const binding = keylessBinding(manifest, vault.role, vault.deviceId);
  if (!binding) throw new VaultStoreError('MANIFEST_INVALID', `The manifest does not bind this device as a ${vault.role}`);
  if (mustStand && deviceStanding(manifest, binding.ed25519Pub).status !== 'bound') {
    throw new VaultStoreError('MANIFEST_INVALID', `This device's ${vault.role} admission has lapsed in the manifest`);
  }
  return { stored: { cbor: decoded.cbor, hash: decoded.hash, version: manifest.version }, manifest };
}

function readVerified(value: unknown, manifest: VaultManifest): KeylessVerification {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Object.keys(v).some(k => k !== 'at' && k !== 'digest')) invalid('A verification is a time and a digest');
  const { at, digest } = v;
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0) invalid('A verification time is a positive integer');
  if (typeof digest !== 'string' || !HEX32.test(digest)) invalid('A verification digest is 32 bytes of lowercase hex');
  if (digest !== verificationDigest(manifest)) throw new VaultStoreError('MANIFEST_INVALID', 'The verification names another manifest\'s number');
  return { at, digest };
}

function assertNoRollback(current: StoredManifest, next: StoredManifest): void {
  if (next.version < current.version || (next.version === current.version && next.hash !== current.hash)) {
    throw new VaultStoreError('MANIFEST_ROLLBACK', 'The manifest is older than the stored one, or another revision of its version');
  }
}

async function list(walletId: number): Promise<readonly KeylessVaultRecord[]> {
  return withTables(walletId, 'r', async table => {
    const rows = await table.toArray();
    return rows.sort((a, b) => a.createdAt - b.createdAt || (a.vaultId < b.vaultId ? -1 : 1));
  });
}

async function get(walletId: number, vaultId: string): Promise<KeylessVaultRecord | undefined> {
  assertVaultId(vaultId);
  return withTables(walletId, 'r', table => table.get(vaultId));
}

async function add(walletId: number, input: KeylessVaultInput): Promise<KeylessVaultRecord> {
  if (!input || typeof input !== 'object' || Object.keys(input).some(k => !INPUT_KEYS.includes(k))) invalid('A keyless vault is its vault id, network, role, device id, manifest, name and verification');
  assertVaultId(input.vaultId);
  if (!NETWORKS.includes(input.network)) invalid('Unknown network');
  if (!ROLES.includes(input.role)) invalid('A keyless role is viewer or proposer');
  if (typeof input.deviceId !== 'string' || !HEX16.test(input.deviceId)) invalid('A device id is 16 bytes of lowercase hex');
  const { stored, manifest } = readManifest(input.manifest, input, true);
  const name = optionalName(input.name);
  const verified = input.verified === undefined ? undefined : readVerified(input.verified, manifest);
  const scripts = manifestScripts(manifest);
  const now = Date.now();
  const record: KeylessVaultRecord = {
    recordVersion: 1,
    kind: 'keyless',
    vaultId: input.vaultId,
    network: input.network,
    role: input.role,
    deviceId: input.deviceId,
    ...(name !== undefined ? { name } : {}),
    paymentScriptCbor: scripts.payment.cbor,
    stakeScriptCbor: scripts.stake.cbor,
    paymentScriptHash: scripts.payment.hash,
    stakeScriptHash: scripts.stake.hash,
    manifest: stored,
    ...(verified ? { verified } : {}),
    createdAt: now,
    updatedAt: now,
  };
  return withTables(walletId, 'rw', async (table, keyed) => {
    const keyedRow = await keyed.get(record.vaultId);
    if (keyedRow && keyedRow.status !== 'removed') throw new VaultStoreError('VAULT_EXISTS', 'This wallet holds this vault with its own keys');
    if (await table.get(record.vaultId)) throw new VaultStoreError('VAULT_EXISTS', 'This wallet already follows this vault');
    await table.put(record);
    return record;
  });
}

async function update(walletId: number, vaultId: string, patch: KeylessVaultPatch): Promise<KeylessVaultRecord> {
  assertVaultId(vaultId);
  if (!patch || typeof patch !== 'object' || Object.keys(patch).some(k => !PATCH_KEYS.includes(k))) invalid('Only the name, the manifest and the verification change');
  // Read and checked outside the transaction (decoding is synchronous, but kept out of Dexie's scope),
  // then written only if the row is still the one it was checked against.
  const current = await get(walletId, vaultId);
  if (!current) throw new VaultStoreError('NOT_FOUND', 'This wallet does not follow this vault');
  let manifest = current.manifest;
  let decoded: VaultManifest | undefined;
  if (patch.manifest !== undefined) {
    const read = readManifest(patch.manifest, current, false);
    assertNoRollback(current.manifest, read.stored);
    manifest = read.stored;
    decoded = read.manifest;
  }
  const next: { -readonly [K in keyof KeylessVaultRecord]: KeylessVaultRecord[K] } = { ...current, manifest };
  if (patch.name === null) delete next.name;
  else if (patch.name !== undefined) next.name = optionalName(patch.name);
  if (patch.verified !== undefined) {
    next.verified = readVerified(patch.verified, decoded ?? readManifest(manifest.cbor, current, false).manifest);
  }
  // A kept verification is not checked against a new revision here: the number covers the scripts
  // and the keys, fixed for a vault id, and the room compares the digest again on every use.
  next.updatedAt = Math.max(Date.now(), current.updatedAt);
  return withTables(walletId, 'rw', async table => {
    const again = await table.get(vaultId);
    if (!again || again.updatedAt !== current.updatedAt || again.manifest.hash !== current.manifest.hash) {
      throw new VaultStoreError('STORE_UNAVAILABLE', 'The keyless vault changed while it was being updated');
    }
    await table.put(next);
    return next;
  });
}

async function remove(walletId: number, vaultId: string): Promise<boolean> {
  assertVaultId(vaultId);
  return withTables(walletId, 'rw', async table => {
    if (!(await table.get(vaultId))) return false;
    await table.delete(vaultId);
    return true;
  });
}

export const keylessVaultStore: KeylessVaultStore = Object.freeze({ list, get, add, update, remove });
