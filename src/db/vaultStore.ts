/**
 * GeroVault store: the vaults one wallet holds, in that wallet's `vaults` table (`schema.ts`,
 * version 12). The API and the record are in `src/modules/gerovault/contracts.ts`.
 *
 * Everything that can be checked here is checked on write, so a screen never has to trust a row:
 * - both scripts are canonical native scripts of a vault template, and of the same one;
 * - the vault id is the one the scripts and the network give;
 * - the participants are exactly the scripts' keys, each in the branch of their role, and one of
 *   them is this wallet;
 * - a manifest decodes, describes this vault and never goes back to an older revision;
 * - every verification record names a participant.
 *
 * This wallet's own index cannot be checked here (it needs the account key). Every failure is a
 * `VaultStoreError`, and a database that cannot be read throws, never answers "no vaults". The dApp
 * signing guard reads these rows (knownVaults.ts), so a stored vault, at any index, is refused there.
 *
 * A removed vault (GV-90) stays as a tombstone row (`RemovedVaultRecord`): its script hashes and
 * this wallet's index, so the guard keeps refusing it and allocation keeps the index. `list` and
 * `get` skip tombstones; `addCandidate` replaces one.
 */
import { verifyDRepKeyAnnouncement } from '@/shared/gerovault/drepKeys';
import { Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import type Dexie from 'dexie';
import type { Table } from 'dexie';
import { getDb } from '@/db/wallet-db';
import {
  MAX_BACKUP_KEYS,
  MAX_OWNERS,
  ROLE,
  decodeManifest,
  encodeVaultPublicKeys,
  isVaultIndex,
  parseVaultScript,
  readLabel,
  vaultId as vaultIdOf,
  vaultKeyHashes,
  vaultScript,
  type CosignerVerification,
  type ParsedVaultScript,
  type Role,
  type VaultNetwork,
  type VaultScript,
} from '@/shared/gerovault';
import type {
  RemovedVaultRecord,
  StoredManifest,
  StoredVaultParticipant,
  VaultAcceptInput,
  VaultCandidateInput,
  VaultCloseOut,
  VaultIndexRow,
  VaultOwnerChange,
  VaultListFilter,
  VaultParticipantInput,
  VaultRecord,
  VaultRecordPatch,
  VaultStore,
  VaultStoreErrorCode,
} from '@/modules/gerovault/contracts';
import { OWNER_CHANGE_TEXT, VAULT_NOTIFY_GROUPS } from '@/modules/gerovault/contracts';
import { VaultLookError, readVaultLook, type VaultLook } from '@/modules/gerovault/look/lookRules';

export class VaultStoreError extends Error {
  readonly code: VaultStoreErrorCode;

  constructor(code: VaultStoreErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'VaultStoreError';
    this.code = code;
  }
}

const TABLE = 'vaults';
const KEYLESS_TABLE = 'keyless_vaults';
const HEX32 = /^[0-9a-f]{64}$/;
const HEX_CBOR = /^(?:[0-9a-f]{2})+$/;
const NETWORKS: readonly VaultNetwork[] = ['mainnet', 'preprod', 'preview'];
const ORIGINS: readonly string[] = ['created', 'imported', 'restored'];
const ROLES: readonly string[] = ['owner', 'backupHolder'];
const VERIFICATION_METHODS: readonly string[] = ['number', 'qr', 'external', 'endorsed', 'provider'];
/** 8 KiB per script, the manifest's own bound. */
const MAX_SCRIPT_HEX = 16384;
const MAX_PARTICIPANTS = MAX_OWNERS + MAX_BACKUP_KEYS;
const MAX_VERIFICATIONS = 256;
const PATCH_KEYS: readonly string[] = ['name', 'labels', 'manifest', 'verifications', 'drepKey', 'notifications', 'closeOut', 'look', 'ownerChange'];
const HEX16 = /^[0-9a-f]{32}$/;

/** A change of owners (GV-110) as it is stored, or null to forget it. Its meaning is the model's to check. */
function readOwnerChange(value: unknown): VaultOwnerChange | null {
  if (value === null) return null;
  const c = value as Record<string, unknown> | undefined;
  if (!c || typeof c !== 'object' || Object.keys(c).some(k => !['startedAt', 'change', 'walletId', 'setupId', 'successorVaultId'].includes(k))) invalid('A change of owners is a change, a wallet and its times');
  const { startedAt, change, walletId, setupId, successorVaultId } = c;
  if (typeof startedAt !== 'number' || !Number.isSafeInteger(startedAt) || startedAt <= 0) invalid('A change of owners starts at a time');
  if (typeof change !== 'string' || !OWNER_CHANGE_TEXT.test(change)) invalid('A change of owners says what each owner does');
  if (typeof walletId !== 'number' || !Number.isSafeInteger(walletId) || walletId <= 0) invalid('A change of owners names the wallet that creates the new vault');
  if (setupId !== undefined && (typeof setupId !== 'string' || !HEX16.test(setupId))) invalid('A change of owners names its setup');
  if (successorVaultId !== undefined && (typeof successorVaultId !== 'string' || !HEX32.test(successorVaultId))) invalid('A change of owners names its new vault');
  return {
    startedAt,
    change,
    walletId,
    ...(typeof setupId === 'string' ? { setupId } : {}),
    ...(typeof successorVaultId === 'string' ? { successorVaultId } : {}),
  };
}
/** A close-out of the largest vault is a handful of proposals; a list longer than this is not one. */
const MAX_CLOSE_OUT_BATCHES = 64;
/** A Shelley address in bech32, as a close-out destination is kept (checked again where it is used). */
const BECH32_ADDRESS = /^addr(?:_test)?1[02-9ac-hj-np-z]{20,200}$/;

function readCloseOut(value: unknown): VaultCloseOut | null {
  if (value === null) return null;
  const c = value as Record<string, unknown> | undefined;
  if (!c || typeof c !== 'object' || Object.keys(c).some(k => !['destination', 'startedAt', 'closedAt', 'toVaultId', 'batchTxIds'].includes(k))) invalid('A close-out is a destination and its times');
  const { destination, startedAt, closedAt, toVaultId, batchTxIds } = c;
  if (toVaultId !== undefined && (typeof toVaultId !== 'string' || !HEX32.test(toVaultId))) invalid('A migration names the vault it moves to');
  if (batchTxIds !== undefined && (!Array.isArray(batchTxIds) || batchTxIds.length > MAX_CLOSE_OUT_BATCHES || batchTxIds.some(id => typeof id !== 'string' || !HEX32.test(id)))) {
    invalid('A close-out lists the transactions of its proposals');
  }
  if (typeof destination !== 'string' || !BECH32_ADDRESS.test(destination)) invalid('A close-out destination is a bech32 address');
  if (typeof startedAt !== 'number' || !Number.isSafeInteger(startedAt) || startedAt <= 0) invalid('A close-out start is a time');
  if (closedAt !== undefined && (typeof closedAt !== 'number' || !Number.isSafeInteger(closedAt) || closedAt < startedAt)) invalid('A vault is closed after its close-out starts');
  return {
    destination,
    startedAt,
    ...(typeof closedAt === 'number' ? { closedAt } : {}),
    ...(typeof toVaultId === 'string' ? { toVaultId } : {}),
    ...(Array.isArray(batchTxIds) ? { batchTxIds: [...(batchTxIds as string[])] } : {}),
  };
}

/**
 * A look (the vault's picture, banner and description on this device) as it is stored, or null for
 * the default look: a patch of null, or a look that says nothing. The images live in the vault's
 * own row of this IndexedDB table and nowhere else.
 */
function readLook(value: unknown): VaultLook | null {
  if (value === null) return null;
  try {
    return readVaultLook(value) ?? null;
  } catch (error) {
    if (error instanceof VaultLookError) invalid(error.message);
    throw error;
  }
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
/** A row of the table: a vault, or a removed vault's tombstone. */
type StoredRow = VaultRecord | RemovedVaultRecord;

function isRemoved(row: StoredRow | undefined): row is RemovedVaultRecord {
  return row?.status === 'removed';
}

/** The row as a vault, or undefined for none or a tombstone. */
function held(row: StoredRow | undefined): VaultRecord | undefined {
  return row && !isRemoved(row) ? row : undefined;
}
type VaultIdentity = Pick<VaultRecord, 'vaultId' | 'network' | 'paymentScriptCbor' | 'stakeScriptCbor'>;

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
 * Runs `work` in one transaction on the vaults table. Only Dexie calls and synchronous checks may
 * run inside it: awaiting anything else would end the transaction early.
 */
async function withVaults<T>(walletId: number, mode: 'r' | 'rw', work: (table: Table<StoredRow, string>, keyless: Table<{ vaultId: string }, string>) => Promise<T>): Promise<T> {
  const db = await database(walletId);
  try {
    // The keyless table (keylessVaultStore.ts) is in scope so that adding a vault can see it.
    return await db.transaction(mode, [TABLE, KEYLESS_TABLE], () => work(db.table<StoredRow, string>(TABLE), db.table<{ vaultId: string }, string>(KEYLESS_TABLE)));
  } catch (error) {
    if (error instanceof VaultStoreError) throw error;
    throw new VaultStoreError('STORE_UNAVAILABLE', 'The vaults of this wallet could not be read or written', { cause: error });
  }
}

function readScript(role: Role, cbor: unknown, what: string): { script: VaultScript; parsed: ParsedVaultScript } {
  if (typeof cbor !== 'string' || cbor.length > MAX_SCRIPT_HEX || !HEX_CBOR.test(cbor)) invalid(`The ${what} script is not lowercase hex CBOR`);
  let script: VaultScript;
  try {
    script = vaultScript(role, Serialization.NativeScript.fromCbor(HexBlob(cbor)).toCore());
  } catch {
    return invalid(`The ${what} script is not a native script`);
  }
  if (script.cbor !== cbor) invalid(`The ${what} script is not in canonical CBOR`);
  const parsed = parseVaultScript(script.script);
  if (!parsed) invalid(`The ${what} script is not a vault template`);
  return { script, parsed };
}

function backupKeys(script: ParsedVaultScript): readonly string[] {
  return script.kind === 'backup' ? script.backups : [];
}

function assertSameTemplate(payment: ParsedVaultScript, stake: ParsedVaultScript): void {
  const same = payment.kind === stake.kind
    && payment.threshold === stake.threshold
    && payment.owners.length === stake.owners.length
    && backupKeys(payment).length === backupKeys(stake).length
    && (payment.kind !== 'backup' || (stake.kind === 'backup'
      && payment.backupThreshold === stake.backupThreshold
      && payment.backupAfterSlot === stake.backupAfterSlot));
  if (!same) invalid('The payment and stake scripts are not the same template');
}

function optionalLabel(value: unknown, what: string): string | undefined {
  if (value === undefined) return undefined;
  const label = readLabel(value);
  if (label === undefined) invalid(`The ${what} is not a valid label`);
  return label;
}

function sameKeys(stored: readonly string[], script: readonly string[]): boolean {
  return stored.length === script.length && new Set(stored).size === stored.length && stored.every(hash => script.includes(hash));
}

/**
 * `sharedStake`: the stake script is the payment script itself (an imported CIP-1854 vault whose
 * stake credential is its payment script). Its keys are then the participants' payment keys, and
 * their stake vault keys sit in no script.
 */
async function readParticipants(
  inputs: unknown,
  payment: ParsedVaultScript,
  stake: ParsedVaultScript,
  sharedStake = false,
): Promise<StoredVaultParticipant[]> {
  if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > MAX_PARTICIPANTS) invalid('A vault has 2 to 40 participants');
  const participants: StoredVaultParticipant[] = [];
  for (const input of inputs as readonly VaultParticipantInput[]) {
    if (!input || typeof input !== 'object' || !ROLES.includes(input.role)) invalid('A participant is an owner or a backup holder');
    let hashes: Awaited<ReturnType<typeof vaultKeyHashes>>;
    let encoded: ReturnType<typeof encodeVaultPublicKeys>;
    try {
      hashes = await vaultKeyHashes(input.vaultKeys);
      encoded = encodeVaultPublicKeys(input.vaultKeys);
    } catch {
      return invalid('A participant\'s keys are not a vault\'s public keys');
    }
    const label = optionalLabel(input.label, 'participant label');
    participants.push({
      role: input.role,
      credential: hashes.payment,
      stakeKeyHash: hashes.stake,
      vaultKeys: { payment: encoded.payment, stake: encoded.stake },
      ...(label !== undefined ? { label } : {}),
      self: input.self === true,
    });
  }
  if (participants.filter(p => p.self).length !== 1) invalid('Exactly one participant is this wallet');
  const owners = participants.filter(p => p.role === 'owner');
  const backups = participants.filter(p => p.role === 'backupHolder');
  const stakeKeyOf = (p: StoredVaultParticipant) => (sharedStake ? p.credential : p.stakeKeyHash);
  if (!sameKeys(owners.map(p => p.credential), payment.owners)
    || !sameKeys(owners.map(stakeKeyOf), stake.owners)
    || !sameKeys(backups.map(p => p.credential), backupKeys(payment))
    || !sameKeys(backups.map(stakeKeyOf), backupKeys(stake))) {
    invalid('The participants are not exactly the keys of the scripts, each in the branch of their role');
  }
  return participants;
}

function readManifest(hex: unknown, vault: VaultIdentity): StoredManifest {
  if (typeof hex !== 'string') throw new VaultStoreError('MANIFEST_INVALID', 'A manifest is canonical CBOR, lowercase hex');
  const decoded = decodeManifest(hex);
  if (decoded.ok === false) throw new VaultStoreError('MANIFEST_INVALID', `The manifest does not decode (${decoded.code})`);
  const { manifest } = decoded;
  if (manifest.vaultId !== vault.vaultId || manifest.network !== vault.network
    || manifest.paymentScript !== vault.paymentScriptCbor || manifest.stakeScript !== vault.stakeScriptCbor) {
    throw new VaultStoreError('MANIFEST_INVALID', 'The manifest describes another vault');
  }
  return { cbor: decoded.cbor, hash: decoded.hash, version: manifest.version };
}

/**
 * Whether `next` is the stored first manifest with the owners' device bindings added (GV-22): the
 * same vault, roles, keys and everything else, where the stored one has no device binding at all.
 * A manifest without bindings never opens funding, so replacing it loses nothing; any other change
 * at the same version stays a rollback.
 */
function addsFirstBindings(current: StoredManifest, next: StoredManifest): boolean {
  const a = decodeManifest(current.cbor);
  const b = decodeManifest(next.cbor);
  if (a.ok !== true || b.ok !== true || a.manifest.version !== 1 || b.manifest.version !== 1) return false;
  const keyed = (m: typeof a.manifest) => [...m.roles.owners, ...m.roles.backupHolders, ...m.roles.guardians, ...m.roles.delegates];
  if (keyed(a.manifest).some(e => e.devices.length > 0 || e.removedDevices.length > 0) || a.manifest.roles.viewers.length > 0) return false;
  if (!keyed(b.manifest).some(e => e.devices.length > 0)) return false;
  // Everything but the devices and the time must be the same manifest.
  const bare = (m: typeof a.manifest) => JSON.stringify({
    ...m,
    revisedAt: 0,
    roles: {
      ...m.roles,
      owners: m.roles.owners.map(e => ({ ...e, devices: [] })),
      backupHolders: m.roles.backupHolders.map(e => ({ ...e, devices: [] })),
      guardians: m.roles.guardians.map(e => ({ ...e, devices: [] })),
      delegates: m.roles.delegates.map(e => ({ ...e, devices: [] })),
    },
  });
  return bare(a.manifest) === bare(b.manifest);
}

function assertNoRollback(current: StoredManifest | null, next: StoredManifest): void {
  if (!current) return;
  if (next.version === current.version && next.hash !== current.hash && addsFirstBindings(current, next)) return;
  if (next.version < current.version || (next.version === current.version && next.hash !== current.hash)) {
    throw new VaultStoreError('MANIFEST_ROLLBACK', `The stored manifest is version ${current.version}; this one is older or another revision of it`);
  }
}

function readVerifications(value: unknown, participants: readonly StoredVaultParticipant[]): CosignerVerification[] {
  if (!Array.isArray(value) || value.length > MAX_VERIFICATIONS) invalid('Verification records are a list of at most 256');
  const credentials = new Set(participants.map(p => p.credential));
  for (const record of value as readonly CosignerVerification[]) {
    if (!record || typeof record !== 'object' || !VERIFICATION_METHODS.includes(record.method)) invalid('A verification record has an unknown method');
    if (!credentials.has(record.credential)) invalid('A verification record names someone who is not a participant');
    if (!Number.isSafeInteger(record.at) || record.at < 0) invalid('A verification record\'s time is unix seconds');
  }
  return [...(value as readonly CosignerVerification[])];
}

async function addCandidate(walletId: number, input: VaultCandidateInput): Promise<VaultRecord> {
  if (!input || typeof input !== 'object') invalid('A candidate is an object');
  if (!NETWORKS.includes(input.network)) invalid('A vault network is mainnet, preprod or preview');
  if (!ORIGINS.includes(input.origin)) invalid('A vault was created, imported or restored');
  if (!isVaultIndex(input.ownIndex)) invalid('This wallet\'s index is a CIP-1854 soft index');
  assertVaultId(input.vaultId);
  const payment = readScript(ROLE.PAYMENT, input.paymentScriptCbor, 'payment');
  const stake = readScript(ROLE.STAKE, input.stakeScriptCbor, 'stake');
  assertSameTemplate(payment.parsed, stake.parsed);
  // One script as both credentials: only a vault another CIP-1854 wallet built and this one imported.
  const sharedStake = payment.script.hash === stake.script.hash;
  if (sharedStake && input.origin !== 'imported') invalid('Only an imported vault may use its payment script as its stake credential');
  if (vaultIdOf({ payment: payment.script, stake: stake.script }, input.network) !== input.vaultId) {
    throw new VaultStoreError('VAULT_ID_MISMATCH', 'The vault id is not the one these scripts give on this network');
  }
  const participants = await readParticipants(input.participants, payment.parsed, stake.parsed, sharedStake);
  const name = optionalLabel(input.name, 'vault name');
  const identity: VaultIdentity = {
    vaultId: input.vaultId,
    network: input.network,
    paymentScriptCbor: input.paymentScriptCbor,
    stakeScriptCbor: input.stakeScriptCbor,
  };
  const manifest = input.manifest === undefined ? null : readManifest(input.manifest, identity);
  const verifications = readVerifications(input.verifications ?? [], participants);
  const now = Date.now();
  const record: VaultRecord = {
    recordVersion: 1,
    kind: 'native',
    ...identity,
    status: 'candidate',
    origin: input.origin,
    ...(name !== undefined ? { name } : {}),
    paymentScriptHash: payment.script.hash,
    stakeScriptHash: stake.script.hash,
    participants,
    ownIndex: input.ownIndex,
    manifest,
    verifications,
    createdAt: now,
    updatedAt: now,
    acceptedAt: null,
  };
  return withVaults(walletId, 'rw', async (table, keyless) => {
    const existing = await table.get(record.vaultId);
    if (existing && !isRemoved(existing)) throw new VaultStoreError('VAULT_EXISTS', 'This wallet already holds this vault');
    // A wallet holds a vault keyed or keyless (GV-153), never both: the keyless row is removed first.
    if (await keyless.get(record.vaultId)) throw new VaultStoreError('VAULT_EXISTS', 'This wallet follows this vault without a key');
    // A removed vault comes back as a new one: the tombstone gives way to the full record.
    await table.put(record);
    return record;
  });
}

async function accept(walletId: number, vaultId: string, input: VaultAcceptInput = {}): Promise<VaultRecord> {
  assertVaultId(vaultId);
  if (!input || typeof input !== 'object') invalid('Acceptance input is an object');
  return withVaults(walletId, 'rw', async table => {
    const current = held(await table.get(vaultId));
    if (!current) throw new VaultStoreError('NOT_FOUND', 'This wallet does not hold this vault');
    if (current.status !== 'candidate') throw new VaultStoreError('NOT_A_CANDIDATE', 'This vault is already accepted');
    let manifest = current.manifest;
    if (input.manifest !== undefined) {
      manifest = readManifest(input.manifest, current);
      assertNoRollback(current.manifest, manifest);
    }
    const verifications = input.verifications === undefined ? current.verifications : readVerifications(input.verifications, current.participants);
    const now = Date.now();
    const next: VaultRecord = { ...current, status: 'accepted', manifest, verifications, updatedAt: now, acceptedAt: now };
    await table.put(next);
    return next;
  });
}

async function update(walletId: number, vaultId: string, patch: VaultRecordPatch): Promise<VaultRecord> {
  assertVaultId(vaultId);
  if (!patch || typeof patch !== 'object') invalid('A patch is an object');
  if (Object.keys(patch).some(key => !PATCH_KEYS.includes(key))) invalid('Only the name, labels, manifest, verification records, DRep keys, notifications, the close-out, the look and a change of owners change');
  const closeOut = patch.closeOut === undefined ? undefined : readCloseOut(patch.closeOut);
  const ownerChange = patch.ownerChange === undefined ? undefined : readOwnerChange(patch.ownerChange);
  const look = patch.look === undefined ? undefined : readLook(patch.look);
  if (patch.notifications !== undefined) {
    const prefs = patch.notifications as Record<string, unknown> | null;
    if (!prefs || typeof prefs !== 'object' || Object.entries(prefs).some(([k, v]) => !(VAULT_NOTIFY_GROUPS as readonly string[]).includes(k) || typeof v !== 'boolean')) {
      invalid('Notifications are vault events switched on or off');
    }
  }
  // A DRep key announcement is checked before the transaction: its signatures are verified with
  // await, which an IndexedDB transaction does not outlive. Its vault is then held to the stored one.
  let drep: { credential: string; drepKey: string; announcement: string } | undefined;
  if (patch.drepKey !== undefined) {
    const stored = held(await withVaults(walletId, 'r', table => table.get(vaultId)));
    if (!stored) throw new VaultStoreError('NOT_FOUND', 'This wallet does not hold this vault');
    const owners = stored.participants.filter(p => p.role === 'owner').map(p => p.credential);
    const check = await verifyDRepKeyAnnouncement(patch.drepKey, { vaultId: stored.vaultId, network: stored.network, owners });
    if (check.ok === false) throw new VaultStoreError('DREP_KEY_INVALID', `This DRep key announcement is not this vault's: ${check.code}`);
    drep = { credential: check.announcement.credential, drepKey: check.announcement.drepKey, announcement: patch.drepKey };
  }
  return withVaults(walletId, 'rw', async table => {
    const current = held(await table.get(vaultId));
    if (!current) throw new VaultStoreError('NOT_FOUND', 'This wallet does not hold this vault');
    const next: Mutable<VaultRecord> = { ...current };
    if (patch.name === null) delete next.name;
    else if (patch.name !== undefined) next.name = optionalLabel(patch.name, 'vault name');
    if (patch.labels !== undefined) {
      if (!patch.labels || typeof patch.labels !== 'object') invalid('Labels are a map from credential to label');
      const labels = patch.labels;
      for (const credential of Object.keys(labels)) {
        if (!current.participants.some(p => p.credential === credential)) invalid('A label names someone who is not a participant');
      }
      next.participants = current.participants.map(participant => {
        if (!Object.prototype.hasOwnProperty.call(labels, participant.credential)) return participant;
        const { label: _old, ...rest } = participant;
        const label = labels[participant.credential];
        return label === null ? rest : { ...rest, label: optionalLabel(label, 'participant label') };
      });
      // A name written here is this device's own; one removed here is no longer.
      const namedHere = new Set(current.labelsNamedHere ?? []);
      for (const [credential, label] of Object.entries(labels)) {
        if (label === null) namedHere.delete(credential);
        else namedHere.add(credential);
      }
      next.labelsNamedHere = [...namedHere].sort();
    }
    if (patch.manifest !== undefined) {
      const manifest = readManifest(patch.manifest, current);
      assertNoRollback(current.manifest, manifest);
      next.manifest = manifest;
    }
    if (patch.verifications !== undefined) next.verifications = readVerifications(patch.verifications, current.participants);
    if (patch.notifications !== undefined) next.notifications = { ...(current.notifications ?? {}), ...patch.notifications };
    if (closeOut === null) delete next.closeOut;
    else if (closeOut !== undefined) next.closeOut = closeOut;
    if (ownerChange === null) delete next.ownerChange;
    else if (ownerChange !== undefined) {
      if (current.status !== 'accepted') invalid('Only an accepted vault changes owners');
      next.ownerChange = ownerChange;
    }
    if (look === null) delete next.look;
    else if (look !== undefined) {
      // A candidate is not the user's yet: it keeps the plain row until it is accepted.
      if (current.status !== 'accepted') invalid('Only an accepted vault has a look');
      next.look = look;
    }
    if (drep) {
      const keys = current.drep?.keys ?? {};
      const held = keys[drep.credential];
      if (held !== undefined && held !== drep.drepKey) throw new VaultStoreError('DREP_KEY_CONFLICT', 'This owner already named another DRep key');
      if (held === undefined) {
        next.drep = {
          keys: { ...keys, [drep.credential]: drep.drepKey },
          announcements: { ...(current.drep?.announcements ?? {}), [drep.credential]: drep.announcement },
        };
      }
    }
    next.updatedAt = Date.now();
    await table.put(next);
    return next;
  });
}

function oldestFirst(a: StoredRow, b: StoredRow): number {
  return a.createdAt - b.createdAt || (a.vaultId < b.vaultId ? -1 : a.vaultId > b.vaultId ? 1 : 0);
}

async function list(walletId: number, filter: VaultListFilter = {}): Promise<readonly VaultRecord[]> {
  const rows = await withVaults(walletId, 'r', table => table.toArray());
  return rows
    .filter((row): row is VaultRecord => !isRemoved(row))
    .filter(row => (filter.status === undefined || row.status === filter.status) && (filter.network === undefined || row.network === filter.network))
    .sort(oldestFirst);
}

async function get(walletId: number, vaultId: string): Promise<VaultRecord | undefined> {
  assertVaultId(vaultId);
  return held(await withVaults(walletId, 'r', table => table.get(vaultId)));
}

async function indexes(walletId: number): Promise<readonly VaultIndexRow[]> {
  const rows = await withVaults(walletId, 'r', table => table.toArray());
  return rows.sort(oldestFirst).map(row => ({ vaultId: row.vaultId, ownIndex: row.ownIndex, status: row.status }));
}

async function removed(walletId: number): Promise<readonly RemovedVaultRecord[]> {
  const rows = await withVaults(walletId, 'r', table => table.toArray());
  return rows.filter(isRemoved).sort(oldestFirst);
}

async function remove(walletId: number, vaultId: string): Promise<RemovedVaultRecord> {
  assertVaultId(vaultId);
  return withVaults(walletId, 'rw', async table => {
    const current = await table.get(vaultId);
    if (!current) throw new VaultStoreError('NOT_FOUND', 'This wallet does not hold this vault');
    if (isRemoved(current)) return current;
    const self = current.participants.find(p => p.self);
    if (!self) throw new VaultStoreError('INVALID_INPUT', 'A stored vault names no participant for this wallet');
    // Only what the signing guard and index allocation read stays: manifest, participants, names,
    // verifications, DRep keys and settings go.
    const tombstone: RemovedVaultRecord = {
      recordVersion: 1,
      kind: 'native',
      vaultId: current.vaultId,
      network: current.network,
      status: 'removed',
      paymentScriptHash: current.paymentScriptHash,
      stakeScriptHash: current.stakeScriptHash,
      ownIndex: current.ownIndex,
      ownRole: self.role,
      removedFrom: current.status,
      createdAt: current.createdAt,
      removedAt: Date.now(),
    };
    await table.put(tombstone);
    return tombstone;
  });
}

export const vaultStore: VaultStore = Object.freeze({ list, get, indexes, removed, remove, addCandidate, accept, update });
