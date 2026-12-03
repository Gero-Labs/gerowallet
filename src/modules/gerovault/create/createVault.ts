/**
 * The GeroVault create flow without Vue: the template's bounds, this wallet's own vault index and
 * keys, each cosigner's keys, the scripts, address and vault id, the first manifest, the
 * verification ceremony and the record the store keeps.
 *
 * Every rule is the core library's (`src/shared/gerovault`). This file only puts its calls in the
 * order the screens take them, so a screen decides nothing on its own. Every cosigner who runs the
 * same flow with the same keys gets the same scripts, so the same address and vault id, whatever
 * order the keys were entered in and whatever index each participant uses.
 *
 * Phase 1 templates: `atLeast M` of N owners, optionally with a dated backup path (GV-69): from a
 * fixed date, `atLeast K` of the backup holders can spend alone. Backup holders give their keys by
 * paste or QR only: the invitation protocol carries the standard template alone.
 */
import type { Ed25519KeyHashHex } from '@cardano-sdk/crypto';
import {
  GeroVaultError,
  MAX_BACKUP_KEYS,
  MAX_OWNERS,
  MIN_OWNERS,
  MIN_THRESHOLD,
  ROLE,
  backupPathOpensAtMs,
  backupPathSlotAt,
  buildVaultFromParticipants,
  checkBackupTime,
  defaultBackupTime,
  checkManifestBeforeAck,
  compareVerificationQr,
  cosignerVerificationStatus,
  decodeManifest,
  deriveRoleKeys,
  deriveVaultPublicKeys,
  encodeManifest,
  encodeVaultPublicKeys,
  formatVaultKeyPath,
  fundingVerified,
  isVaultIndex,
  newManifest,
  isIndexTaken,
  nextVaultIndex,
  numberVerification,
  ownIndexesOnChain,
  parseExternalCosignerKeys,
  parseVaultScript,
  parseVaultPublicKeys,
  qrVerification,
  vaultAddresses,
  vaultId as vaultIdOf,
  vaultKeyHashes,
  verificationDigest,
  verificationNumber,
  verificationQrPayload,
  writeLabel,
  type CosignerStatus,
  type CosignerVerification,
  type EncodedVaultPublicKeys,
  type ManifestAck,
  type ManifestAckRefusalCode,
  type MultisigAccountPublicKey,
  type ParticipantIndexHistory,
  type ParticipantKeyHashes,
  type RoleKeys,
  type VaultAddresses,
  type VaultIndexAllocation,
  type VaultManifest,
  type VaultNetwork,
  type VaultPublicKeys,
  type VaultScript,
  type VaultScripts,
  type VaultWarning,
} from '@/shared/gerovault';
import type { VaultCandidateInput, VaultIndexRow, VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import { vaultsOfRecords } from './vaultKeyGroup';

// -------------------------------------------------------------------------------------------------
// 1. Name and threshold

export interface TemplateChoice {
  /** A local name for the vault; empty for none. */
  readonly name: string;
  /** N: every owner, this wallet included. */
  readonly owners: number;
  /** M: the signatures a spend needs. */
  readonly threshold: number;
  /** The user acknowledged the warnings of `templateWarnings`. */
  readonly acknowledged: boolean;
}

export type TemplateProblem =
  | 'TOO_FEW_OWNERS'
  | 'TOO_MANY_OWNERS'
  | 'THRESHOLD_TOO_LOW'
  | 'THRESHOLD_OUT_OF_RANGE'
  | 'NOT_ACKNOWLEDGED'
  | 'INVALID_NAME';

export const DEFAULT_TEMPLATE: TemplateChoice = Object.freeze({ name: '', owners: 3, threshold: 2, acknowledged: false });

/**
 * The warnings the builder will ask to be acknowledged: the library's `vaultSpecWarnings` for the
 * standard template, which reads only the threshold and the number of owners.
 */
export function templateWarnings(owners: number, threshold: number): readonly VaultWarning[] {
  return Number.isInteger(owners) && threshold === owners ? ['ALL_OWNERS_REQUIRED'] : [];
}

/** The owners count the minus and plus buttons may reach. */
export function clampOwners(owners: number): number {
  return Math.min(MAX_OWNERS, Math.max(MIN_OWNERS, Math.trunc(owners) || MIN_OWNERS));
}

/** The threshold the minus and plus buttons may reach for `owners`. */
export function clampThreshold(threshold: number, owners: number): number {
  return Math.min(clampOwners(owners), Math.max(MIN_THRESHOLD, Math.trunc(threshold) || MIN_THRESHOLD));
}

/** The stored form of the name, or undefined for none. Throws `GeroVaultError('INVALID_LABEL')`. */
export function vaultNameOf(name: string): string | undefined {
  return name.trim() === '' ? undefined : writeLabel(name);
}

/** The first rule the choice breaks, in the order the screen shows them; undefined when it is complete. */
export function templateProblem(choice: TemplateChoice): TemplateProblem | undefined {
  const { owners, threshold } = choice;
  if (!Number.isInteger(owners) || owners < MIN_OWNERS) return 'TOO_FEW_OWNERS';
  if (owners > MAX_OWNERS) return 'TOO_MANY_OWNERS';
  if (!Number.isInteger(threshold) || threshold < MIN_THRESHOLD) return 'THRESHOLD_TOO_LOW';
  if (threshold > owners) return 'THRESHOLD_OUT_OF_RANGE';
  try {
    vaultNameOf(choice.name);
  } catch {
    return 'INVALID_NAME';
  }
  if (templateWarnings(owners, threshold).length > 0 && !choice.acknowledged) return 'NOT_ACKNOWLEDGED';
  return undefined;
}

// -------------------------------------------------------------------------------------------------
// 2 and 3. This wallet's own keys

/**
 * This wallet's index history: its accepted vaults and its candidates on this device, and
 * `onChain`, the indexes whose keys a registered vault already uses (`ownIndexesOnChain` over the
 * registration scan). That scan is what keeps a vault from taking keys another wallet of the same
 * recovery phrase (Eternl, another Gero install) put into a vault; it does not see scripts that
 * were never registered.
 */
export function ownIndexHistory(
  records: readonly Pick<VaultIndexRow, 'ownIndex' | 'status'>[],
  invites: Pick<ParticipantIndexHistory, 'held' | 'released'> = { held: [], released: [] },
  onChain: readonly number[] = [],
): ParticipantIndexHistory {
  return {
    onChain: [...onChain],
    // A removed vault's index stays taken (GV-90): its keys are the removed vault's.
    held: [...records.map(r => ({ index: r.ownIndex, kind: r.status === 'candidate' ? 'candidate' as const : 'vault' as const })), ...invites.held],
    released: [...invites.released],
  };
}

/**
 * This wallet's index for the new vault (`indexAllocation.ts`): never 0, never one it holds. `invites`
 * are the indexes its invitation setups and joined invitations hold (`GEROVAULT_INVITE_HOLDS`).
 * `records` must hold the indexes of every record of the same CIP-1854 account key
 * (`vaultKeyGroup.ts`), not this record's alone: those records derive the same key at each index.
 */
export function allocateOwnIndex(
  records: readonly Pick<VaultIndexRow, 'ownIndex' | 'status'>[],
  invites?: Pick<ParticipantIndexHistory, 'held' | 'released'>,
  onChain?: readonly number[],
): VaultIndexAllocation {
  return nextVaultIndex(ownIndexHistory(records, invites, onChain));
}

/**
 * The index for a new vault with the chain taken into account: this wallet's own indexes found in
 * `registered` (the registration scan's key hashes) are taken, on top of what the device holds.
 */
export async function allocateOwnIndexOnChain(
  account: MultisigAccountPublicKey,
  registered: ReadonlySet<string>,
  records: readonly Pick<VaultIndexRow, 'ownIndex' | 'status'>[],
  invites?: Pick<ParticipantIndexHistory, 'held' | 'released'>,
): Promise<VaultIndexAllocation> {
  const local = ownIndexHistory(records, invites);
  const onChain = await ownIndexesOnChain(await deriveRoleKeys(account), registered, local);
  return allocateOwnIndex(records, invites, onChain);
}

/** This wallet's contribution to the vault. Lives in memory for the flow only; nothing here is secret. */
export interface OwnVaultKeys {
  readonly index: number;
  /** A released index a fresh scan cleared, used again. */
  readonly reused: boolean;
  /** Kept to check the manifest's own entry against keys derived again. Never shown or stored. */
  readonly roleKeys: RoleKeys;
  readonly vaultKeys: VaultPublicKeys;
  /** What the cosigners receive: `addr_shared_vk1...` and `stake_shared_vk1...`. */
  readonly encoded: EncodedVaultPublicKeys;
  readonly hashes: ParticipantKeyHashes;
  /** `m/1854'/1815'/0'/0/i` and `.../2/i`, for the Details layer. */
  readonly paths: { readonly payment: string; readonly stake: string };
}

/** This wallet's vault keys at `index`, from its CIP-1854 account key. */
export async function ownVaultKeys(account: MultisigAccountPublicKey, allocation: { readonly index: number; readonly reused: boolean }): Promise<OwnVaultKeys> {
  const roleKeys = await deriveRoleKeys(account);
  const vaultKeys = await deriveVaultPublicKeys(roleKeys, allocation.index);
  return Object.freeze({
    index: allocation.index,
    reused: allocation.reused,
    roleKeys,
    vaultKeys,
    encoded: encodeVaultPublicKeys(vaultKeys),
    hashes: await vaultKeyHashes(vaultKeys),
    paths: Object.freeze({
      payment: formatVaultKeyPath(ROLE.PAYMENT, allocation.index),
      stake: formatVaultKeyPath(ROLE.STAKE, allocation.index),
    }),
  });
}

/** The text to hand to cosigners: both keys, one per line. A cosigner pastes it whole. */
export function shareText(encoded: EncodedVaultPublicKeys): string {
  return `${encoded.payment}\n${encoded.stake}`;
}

/** Short form of a credential for lists: the first and last four hex digits. */
export function fingerprint(hex: string): string {
  return hex.length > 12 ? `${hex.slice(0, 4)}...${hex.slice(-4)}` : hex;
}

// -------------------------------------------------------------------------------------------------
// 4. Cosigners

/** `gero`: a Gero wallet sent its vault keys. `external`: another wallet gave a role or account key. */
export type CosignerSource = 'gero' | 'external';

export interface CosignerDraft {
  readonly source: CosignerSource;
  readonly label: string;
  /** As pasted. Gero: the two vault keys. External: `acct_shared_xvk1...`, or the two role keys. */
  readonly keys: string;
  /** External only: the index that wallet reports for this vault, as typed. */
  readonly index: string;
}

export type CosignerProblem =
  | 'LABEL_REQUIRED'
  | 'INVALID_LABEL'
  | 'KEYS_REQUIRED'
  | 'TWO_KEYS_EXPECTED'
  | 'INVALID_VAULT_KEYS'
  | 'EXTENDED_KEY_NOT_ACCEPTED'
  | 'VAULT_KEYS_NOT_EXTERNAL'
  | 'INVALID_EXTERNAL_KEYS'
  | 'CIP1852_KEY'
  | 'INDEX_REQUIRED'
  | 'INVALID_INDEX'
  | 'SAME_AS_YOURS'
  | 'SAME_AS_ANOTHER'
  /** A backup holder's keys are an owner's: the same key can't be both. */
  | 'SAME_AS_OWNER'
  /** Invited by name, QR or link, and not joined yet: their keys fill in when they accept. */
  | 'INVITE_PENDING';

export interface ReadyCosigner {
  readonly source: CosignerSource;
  /** Passed through `writeLabel`. */
  readonly label: string;
  readonly vaultKeys: VaultPublicKeys;
  readonly encoded: EncodedVaultPublicKeys;
  readonly hashes: ParticipantKeyHashes;
  /** External only: the index the keys were derived at. */
  readonly index?: number;
}

export type CosignerReading =
  | { readonly ok: true; readonly cosigner: ReadyCosigner }
  | { readonly ok: false; readonly problem: CosignerProblem };

export const EMPTY_COSIGNER: CosignerDraft = Object.freeze({ source: 'gero', label: '', keys: '', index: '' });

const tokensOf = (text: string): string[] => text.split(/[\s,;]+/).filter(token => token.length > 0);
const INDEX_TEXT = /^(0|[1-9][0-9]{0,9})$/;

/** The two keys of a pair, by prefix when they carry one, else in the order given. */
function pairOf(tokens: readonly string[], paymentPrefix: string, stakePrefix: string): { payment: string; stake: string } {
  const payment = tokens.find(t => t.toLowerCase().startsWith(paymentPrefix)) ?? tokens[0];
  const stake = tokens.find(t => t !== payment && t.toLowerCase().startsWith(stakePrefix)) ?? tokens.find(t => t !== payment) ?? '';
  return { payment, stake };
}

function libraryCode(error: unknown): string | undefined {
  return error instanceof GeroVaultError ? error.code : undefined;
}

async function readGeroKeys(tokens: readonly string[]): Promise<VaultPublicKeys | CosignerProblem> {
  if (tokens.length !== 2) return 'TWO_KEYS_EXPECTED';
  try {
    return parseVaultPublicKeys(pairOf(tokens, 'addr_shared_vk', 'stake_shared_vk'));
  } catch (error) {
    if (libraryCode(error) === 'EXTENDED_KEY_NOT_ACCEPTED') return 'EXTENDED_KEY_NOT_ACCEPTED';
    if (libraryCode(error) !== undefined) return 'INVALID_VAULT_KEYS';
    throw error;
  }
}

async function readExternalKeys(tokens: readonly string[], indexText: string): Promise<{ keys: VaultPublicKeys; index: number } | CosignerProblem> {
  if (tokens.some(t => /^(addr|stake)_shared_vk1/i.test(t))) return 'VAULT_KEYS_NOT_EXTERNAL';
  if (tokens.some(t => /^(acct_xvk|xpub)1/i.test(t))) return 'CIP1852_KEY';
  if (tokens.length === 1 && !/^acct_shared_xvk1/i.test(tokens[0])) return 'INVALID_EXTERNAL_KEYS';
  if (tokens.length !== 1 && tokens.length !== 2) return 'INVALID_EXTERNAL_KEYS';
  const trimmed = indexText.trim();
  if (trimmed === '') return 'INDEX_REQUIRED';
  const index = INDEX_TEXT.test(trimmed) ? Number(trimmed) : NaN;
  if (!isVaultIndex(index)) return 'INVALID_INDEX';
  try {
    const roleKeys = await parseExternalCosignerKeys(tokens.length === 1
      ? { account: tokens[0] }
      : pairOf(tokens, 'addr_shared_xvk', 'stake_shared_xvk'));
    return { keys: await deriveVaultPublicKeys(roleKeys, index), index };
  } catch (error) {
    if (libraryCode(error) === 'INVALID_ACCOUNT_KEY' && tokens.some(t => /^acct_xvk/i.test(t))) return 'CIP1852_KEY';
    if (libraryCode(error) !== undefined) return 'INVALID_EXTERNAL_KEYS';
    throw error;
  }
}

/**
 * One cosigner's keys and label, as the library reads them. Gero cosigners send vault keys and
 * nothing that derives more; an external wallet's role or account key is used here, at the index
 * it reports, and only the two vault keys it gives are kept.
 */
export async function readCosigner(draft: CosignerDraft): Promise<CosignerReading> {
  const fail = (problem: CosignerProblem): CosignerReading => ({ ok: false, problem });
  if (draft.label.trim() === '') return fail('LABEL_REQUIRED');
  let label: string;
  try {
    label = writeLabel(draft.label);
  } catch {
    return fail('INVALID_LABEL');
  }
  const tokens = tokensOf(draft.keys);
  if (tokens.length === 0) return fail('KEYS_REQUIRED');
  let vaultKeys: VaultPublicKeys;
  let index: number | undefined;
  if (draft.source === 'external') {
    const read = await readExternalKeys(tokens, draft.index);
    if (typeof read === 'string') return fail(read);
    vaultKeys = read.keys;
    index = read.index;
  } else {
    const read = await readGeroKeys(tokens);
    if (typeof read === 'string') return fail(read);
    vaultKeys = read;
  }
  const cosigner: ReadyCosigner = Object.freeze({
    source: draft.source,
    label,
    vaultKeys,
    encoded: encodeVaultPublicKeys(vaultKeys),
    hashes: await vaultKeyHashes(vaultKeys),
    ...(index !== undefined ? { index } : {}),
  });
  return { ok: true, cosigner };
}

/**
 * The readings with a key repeated across participants refused: a cosigner who sent this wallet's
 * own keys back, or the same keys as an earlier cosigner. A key counted twice would let one person
 * sign twice, so it is refused here before the library refuses the whole vault.
 */
export function withoutDuplicates(own: ParticipantKeyHashes | undefined, readings: readonly CosignerReading[]): CosignerReading[] {
  const seen = new Set<string>(own ? [own.payment, own.stake] : []);
  return readings.map(reading => {
    if (reading.ok === false) return reading;
    const { payment, stake } = reading.cosigner.hashes;
    if (own && (payment === own.payment || stake === own.stake || payment === own.stake || stake === own.payment)) {
      return { ok: false, problem: 'SAME_AS_YOURS' } as const;
    }
    if (seen.has(payment) || seen.has(stake)) return { ok: false, problem: 'SAME_AS_ANOTHER' } as const;
    seen.add(payment);
    seen.add(stake);
    return reading;
  });
}

/**
 * The backup holders' readings checked against every owner key (this wallet's and the cosigners')
 * and against each other. A key that is also an owner key is refused (`SAME_AS_OWNER`): it would let
 * one person sign on both paths.
 */
export function holdersWithoutDuplicates(
  own: ParticipantKeyHashes | undefined,
  owners: readonly CosignerReading[],
  holders: readonly CosignerReading[],
): CosignerReading[] {
  const ownerKeys = new Set<string>(own ? [own.payment, own.stake] : []);
  for (const r of owners) if (r.ok) { ownerKeys.add(r.cosigner.hashes.payment); ownerKeys.add(r.cosigner.hashes.stake); }
  const checked = withoutDuplicates(undefined, holders);
  return checked.map((reading, i) => {
    const original = holders[i];
    if (!original?.ok) return reading;
    const { payment, stake } = original.cosigner.hashes;
    if (ownerKeys.has(payment) || ownerKeys.has(stake)) return { ok: false, problem: 'SAME_AS_OWNER' } as const;
    return reading;
  });
}

/**
 * The backup holders named like an owner (case and spacing aside). The same person may hold both
 * roles with different keys; then, after the date, that person can spend alone, so the screen says so.
 */
export function holdersNamedLikeOwners(owners: readonly ReadyCosigner[], holders: readonly ReadyCosigner[]): string[] {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  const names = new Set(owners.map(o => norm(o.label)));
  return holders.filter(h => names.has(norm(h.label))).map(h => h.label);
}

// -------------------------------------------------------------------------------------------------
// 4b. The dated backup path (GV-69)

export interface BackupChoice {
  /** The vault has a dated backup path. Chosen on the template step, before this wallet's keys. */
  readonly enabled: boolean;
  /** K: the backup holders a spend needs after the date. */
  readonly threshold: number;
  /** The day, `YYYY-MM-DD`, in this device's time zone. */
  readonly date: string;
  /** The time, `HH:MM`, in this device's time zone. */
  readonly time: string;
}

export type BackupProblem = 'INVALID_TIME' | 'BACKUP_TOO_SOON' | 'HOLDERS_REQUIRED' | 'TOO_MANY_HOLDERS' | 'BACKUP_THRESHOLD_OUT_OF_RANGE';

const pad = (n: number) => String(n).padStart(2, '0');
const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_TEXT = /^(\d{2}):(\d{2})$/;

/** A time as the date and time fields show it, in this device's time zone. */
export function localDateTime(ms: number): { readonly date: string; readonly time: string } {
  const d = new Date(ms);
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

/** No backup path; if one is chosen, one holder needed and the date two years from now, to the minute. */
export function defaultBackupChoice(nowMs: number): BackupChoice {
  const at = defaultBackupTime(nowMs) ?? nowMs;
  return Object.freeze({ enabled: false, threshold: 1, ...localDateTime(Math.ceil(at / 60_000) * 60_000) });
}

/** The chosen time in Unix milliseconds, or undefined when the fields don't name a real minute. */
export function backupTimeOf(choice: Pick<BackupChoice, 'date' | 'time'>): number | undefined {
  const d = DATE_TEXT.exec(choice.date);
  const t = TIME_TEXT.exec(choice.time);
  if (!d || !t) return undefined;
  const [y, mo, da, h, mi] = [Number(d[1]), Number(d[2]), Number(d[3]), Number(t[1]), Number(t[2])];
  const at = new Date(y, mo - 1, da, h, mi);
  // Date rolls 31 February over to March: such a day is not one the user picked.
  if (at.getFullYear() !== y || at.getMonth() !== mo - 1 || at.getDate() !== da || at.getHours() !== h || at.getMinutes() !== mi) return undefined;
  return at.getTime();
}

export type BackupTerms =
  | { readonly ok: true; readonly threshold: number; readonly afterSlot: number; readonly opensAtMs: number }
  | { readonly ok: false; readonly problem: BackupProblem; readonly earliestMs?: number };

/**
 * The script terms of the choice for `holders` backup holders: the slot (rounded up, so the path
 * never opens before the time chosen) and when it opens. The date is at least 180 days after now.
 */
export function backupTerms(network: VaultNetwork, nowMs: number, choice: BackupChoice, holders: number): BackupTerms {
  if (holders < 1) return { ok: false, problem: 'HOLDERS_REQUIRED' };
  if (holders > MAX_BACKUP_KEYS) return { ok: false, problem: 'TOO_MANY_HOLDERS' };
  if (!Number.isInteger(choice.threshold) || choice.threshold < 1 || choice.threshold > holders) return { ok: false, problem: 'BACKUP_THRESHOLD_OUT_OF_RANGE' };
  const at = backupTimeOf(choice);
  if (at === undefined) return { ok: false, problem: 'INVALID_TIME' };
  const check = checkBackupTime(nowMs, at);
  if (check.ok === false) return check.code === 'BACKUP_TOO_SOON' ? { ok: false, problem: 'BACKUP_TOO_SOON', earliestMs: check.earliestMs } : { ok: false, problem: 'INVALID_TIME' };
  const afterSlot = backupPathSlotAt(network, at);
  const opensAtMs = afterSlot === undefined ? undefined : backupPathOpensAtMs(network, afterSlot);
  if (afterSlot === undefined || opensAtMs === undefined) return { ok: false, problem: 'INVALID_TIME' };
  return { ok: true, threshold: choice.threshold, afterSlot, opensAtMs };
}

// -------------------------------------------------------------------------------------------------
// 5. Scripts, address and vault id

export interface CreatedVault {
  readonly network: VaultNetwork;
  readonly threshold: number;
  readonly scripts: VaultScripts;
  readonly vaultId: string;
  readonly addresses: VaultAddresses;
  readonly own: OwnVaultKeys;
  readonly cosigners: readonly ReadyCosigner[];
  /** The dated backup path, when the vault has one. */
  readonly backup?: CreatedBackup;
}

export interface CreatedBackup {
  readonly threshold: number;
  readonly afterSlot: number;
  readonly opensAtMs: number;
  readonly holders: readonly ReadyCosigner[];
}

/**
 * The vault: scripts with each script's key hashes sorted by bytes, the base and reward addresses
 * and the vault id. Throws `GeroVaultError` for anything outside the template's bounds.
 */
export async function buildCreatedVault(input: {
  readonly network: VaultNetwork;
  readonly template: Pick<TemplateChoice, 'owners' | 'threshold' | 'acknowledged'>;
  readonly own: OwnVaultKeys;
  readonly cosigners: readonly ReadyCosigner[];
  readonly backup?: CreatedBackup;
}): Promise<CreatedVault> {
  const { network, template, own, cosigners, backup } = input;
  if (cosigners.length + 1 !== template.owners) {
    throw new GeroVaultError('TOO_FEW_OWNERS', `The vault has ${template.owners} owners, this wallet and ${template.owners - 1} cosigners`);
  }
  const scripts = await buildVaultFromParticipants({
    template: backup
      ? { kind: 'backup', threshold: template.threshold, backupThreshold: backup.threshold, backupAfterSlot: backup.afterSlot }
      : { kind: 'standard', threshold: template.threshold },
    owners: [{ roleKeys: own.roleKeys, index: own.index }, ...cosigners.map(c => ({ vaultKeys: c.vaultKeys }))],
    ...(backup ? { backups: backup.holders.map(h => ({ vaultKeys: h.vaultKeys })) } : {}),
    acknowledged: template.acknowledged ? templateWarnings(template.owners, template.threshold) : [],
  });
  return Object.freeze({
    network,
    threshold: template.threshold,
    scripts,
    vaultId: vaultIdOf(scripts, network),
    addresses: vaultAddresses(scripts, network),
    own,
    cosigners: Object.freeze([...cosigners]),
    ...(backup ? { backup: Object.freeze({ ...backup, holders: Object.freeze([...backup.holders]) }) } : {}),
  });
}

/** A script as the Details layer shows it: its threshold and key hashes in script order, and its backup path. */
export function scriptKeys(script: VaultScript): {
  readonly threshold: number;
  readonly keys: readonly string[];
  readonly backup?: { readonly threshold: number; readonly keys: readonly string[]; readonly afterSlot: number };
} {
  const parsed = parseVaultScript(script.script);
  if (!parsed) return { threshold: 0, keys: [] };
  if (parsed.kind === 'standard') return { threshold: parsed.threshold, keys: parsed.owners };
  return { threshold: parsed.threshold, keys: parsed.owners, backup: { threshold: parsed.backupThreshold, keys: parsed.backups, afterSlot: parsed.backupAfterSlot } };
}

// -------------------------------------------------------------------------------------------------
// 6. The first manifest and the verification ceremony

/**
 * - `EXTERNAL_COSIGNERS`: an external cosigner's manifest entry carries this owner's signature
 *   (`importSig`) by its vault payment key, which this module cannot make yet. Without the
 *   manifest there is no verification number, and funding stays closed.
 * - `ACK_REFUSED`: this device's own check of the manifest refused it (`code` says why).
 */
export type ManifestState =
  | { readonly ok: true; readonly manifest: VaultManifest; readonly ack: ManifestAck }
  | { readonly ok: false; readonly reason: 'EXTERNAL_COSIGNERS' }
  | { readonly ok: false; readonly reason: 'ACK_REFUSED'; readonly code: ManifestAckRefusalCode };

/** Version 1 of the vault's manifest, and this device's check of it. `revisedAt` is unix seconds. */
export async function firstManifest(vault: CreatedVault, revisedAt: number): Promise<ManifestState> {
  const holders = vault.backup?.holders ?? [];
  if ([...vault.cosigners, ...holders].some(c => c.source === 'external')) return { ok: false, reason: 'EXTERNAL_COSIGNERS' };
  const manifest = newManifest({
    vault: vault.scripts,
    network: vault.network,
    owners: [vault.own, ...vault.cosigners].map(p => ({ vaultKeys: p.vaultKeys })),
    ...(holders.length > 0 ? { backupHolders: holders.map(p => ({ vaultKeys: p.vaultKeys })) } : {}),
    revisedAt,
  });
  const ack = await checkManifestBeforeAck({
    manifest,
    network: vault.network,
    own: { kind: 'participant', roleKeys: vault.own.roleKeys, index: vault.own.index, role: 'owner' },
    accepted: [],
  });
  if (ack.ok === false) return { ok: false, reason: 'ACK_REFUSED', code: ack.code };
  return { ok: true, manifest, ack };
}

/**
 * The final manifest the background built for an invitation setup (every owner's device binding
 * in it), checked by this page as it checks its own first manifest: it must be this very vault,
 * and this device's own check of it must pass. Undefined for anything else.
 */
export async function finalManifestState(vault: CreatedVault, cbor: string): Promise<Extract<ManifestState, { ok: true }> | undefined> {
  const decoded = decodeManifest(cbor);
  if (decoded.ok !== true || decoded.manifest.vaultId !== vault.vaultId || decoded.manifest.network !== vault.network) return undefined;
  const ack = await checkManifestBeforeAck({
    manifest: decoded.manifest,
    network: vault.network,
    own: { kind: 'participant', roleKeys: vault.own.roleKeys, index: vault.own.index, role: 'owner' },
    accepted: [],
  });
  return ack.ok === true ? { ok: true, manifest: decoded.manifest, ack } : undefined;
}

export interface VerificationView {
  /** Eight groups of five digits. */
  readonly groups: readonly string[];
  /** `gero-vault/v1|VERIFY|<network>|<vaultId>|<verificationDigest>`: what the QR holds. */
  readonly qrPayload: string;
  readonly digest: string;
}

export function verificationView(manifest: VaultManifest): VerificationView {
  return Object.freeze({
    groups: verificationNumber(manifest),
    qrPayload: verificationQrPayload(manifest),
    digest: verificationDigest(manifest),
  });
}

/** The Gero cosigners a number or a QR can verify: every owner but this wallet. */
function geroCosigner(vault: CreatedVault, credential: string): boolean {
  return vault.cosigners.some(c => c.source === 'gero' && c.hashes.payment === credential);
}

/** The records with one record replaced: one per cosigner and method, for the current digest. */
function withRecord(records: readonly CosignerVerification[], record: CosignerVerification): CosignerVerification[] {
  return [...records.filter(r => !(r.credential === record.credential && r.method === record.method)), record];
}

/**
 * The user read the number with this cosigner and both screens show the same. Throws for anyone
 * who is not a Gero cosigner of this vault.
 */
export function recordNumberMatch(
  vault: CreatedVault,
  manifest: VaultManifest,
  records: readonly CosignerVerification[],
  credential: string,
  atSeconds: number,
): CosignerVerification[] {
  if (!geroCosigner(vault, credential)) throw new GeroVaultError('INVALID_VERIFICATION', 'Only a Gero cosigner is verified by the number');
  return withRecord(records, numberVerification(manifest, credential as Ed25519KeyHashHex, atSeconds));
}

/**
 * A cosigner who joined through the invite QR this device showed in person (a two-owner vault,
 * `PROTOCOL.md` 5): recorded as a QR check over this manifest's verification digest. The
 * background decided it (the ACCEPT carried the MAC of that QR's capability); this only writes
 * the record the funding gate reads.
 */
export function recordInviteQr(
  vault: CreatedVault,
  manifest: VaultManifest,
  records: readonly CosignerVerification[],
  credential: string,
  atSeconds: number,
): CosignerVerification[] {
  if (!geroCosigner(vault, credential)) throw new GeroVaultError('INVALID_VERIFICATION', 'Only a Gero cosigner is verified by the QR');
  const record = qrVerification(manifest, credential as Ed25519KeyHashHex, verificationQrPayload(manifest), atSeconds);
  return record ? withRecord(records, record) : [...records];
}

export type QrRefusal = 'OTHER_VAULT' | 'DIFFERENT_KEYS' | 'MALFORMED_QR';

/**
 * This device scanned the cosigner's QR in person. Only a `MATCH` is recorded: the same vault id
 * with another verification set (`DIFFERENT_KEYS`) means someone holds other keys.
 */
export function recordQrScan(
  vault: CreatedVault,
  manifest: VaultManifest,
  records: readonly CosignerVerification[],
  credential: string,
  payload: string,
  atSeconds: number,
): { readonly ok: true; readonly records: CosignerVerification[] } | { readonly ok: false; readonly code: QrRefusal } {
  if (!geroCosigner(vault, credential)) throw new GeroVaultError('INVALID_VERIFICATION', 'Only a Gero cosigner is verified by the QR');
  const record = qrVerification(manifest, credential as Ed25519KeyHashHex, payload.trim(), atSeconds);
  if (!record) {
    const comparison = compareVerificationQr(payload.trim(), manifest);
    return { ok: false, code: comparison === 'MATCH' ? 'MALFORMED_QR' : comparison };
  }
  return { ok: true, records: withRecord(records, record) };
}

export interface VerificationState {
  /** Each cosigner, as the library reads the records against this manifest. */
  readonly cosigners: readonly CosignerStatus[];
  /** Cosigners verified for this verification set. */
  readonly verified: number;
  /** `fundingVerified`: funding a vault from this wallet waits for it. */
  readonly fundingOpen: boolean;
}

export async function verificationState(manifest: VaultManifest, ack: ManifestAck, records: readonly CosignerVerification[]): Promise<VerificationState> {
  const cosigners = await cosignerVerificationStatus(manifest, ack, records);
  return Object.freeze({
    cosigners,
    verified: cosigners.filter(c => c.state === 'verified').length,
    fundingOpen: await fundingVerified(manifest, ack, records),
  });
}

// -------------------------------------------------------------------------------------------------
// 7. Save

/** What the store keeps of the new vault, with its first manifest when there is one. */
export function candidateInput(vault: CreatedVault, name: string, manifest?: VaultManifest): VaultCandidateInput {
  const vaultName = vaultNameOf(name);
  return {
    vaultId: vault.vaultId,
    network: vault.network,
    origin: 'created',
    ...(vaultName !== undefined ? { name: vaultName } : {}),
    paymentScriptCbor: vault.scripts.payment.cbor,
    stakeScriptCbor: vault.scripts.stake.cbor,
    participants: [
      { role: 'owner', vaultKeys: vault.own.vaultKeys, self: true },
      ...vault.cosigners.map(c => ({ role: 'owner' as const, vaultKeys: c.vaultKeys, label: c.label })),
      ...(vault.backup?.holders ?? []).map(h => ({ role: 'backupHolder' as const, vaultKeys: h.vaultKeys, label: h.label })),
    ],
    ownIndex: vault.own.index,
    ...(manifest ? { manifest: encodeManifest(manifest) } : {}),
  };
}

/** Save refused because another vault of this wallet took its index since the setup began. */
export class IndexTakenError extends Error {
  readonly code = 'INDEX_TAKEN';

  constructor() {
    super('Another vault of this wallet holds this index');
    this.name = 'IndexTakenError';
  }
}

/**
 * Save refused because another wallet record of the same recovery phrase (the same CIP-1854
 * account key, `vaultKeyGroup.ts`) took this index since the setup began.
 */
export class IndexTakenElsewhereError extends Error {
  readonly code = 'INDEX_TAKEN_ELSEWHERE';

  constructor() {
    super('A vault of another wallet with the same keys holds this index');
    this.name = 'IndexTakenElsewhereError';
  }
}

/**
 * Save refused because an invitation (an open setup or a joined invitation, of this record or of
 * another record of the same recovery phrase) holds this index since the setup began.
 */
export class IndexHeldError extends Error {
  readonly code = 'INDEX_HELD';

  constructor() {
    super('An invitation holds this index');
    this.name = 'IndexHeldError';
  }
}

/**
 * Whether an invitation takes `index`, as an allocation would read `holds` now: held by an open
 * setup or a joined invitation, or released and never to be reused. The hold of `ownSetupId` (the
 * invitation setup this very create flow runs) is the flow's own and is not a conflict; a second
 * hold at the same index is. Holds that do not read back take every index.
 */
export function invitationTakesIndex(
  index: number,
  holds: Pick<ParticipantIndexHistory, 'held' | 'released'> | null | undefined,
  ownSetupId?: string,
): boolean {
  if (!holds || !Array.isArray(holds.held) || !Array.isArray(holds.released)) return true;
  const others = holds.held.filter(h => !(ownSetupId !== undefined && h?.kind === 'setup' && h.setupId === ownSetupId && h.index === index));
  return isIndexTaken({ onChain: [], held: others, released: holds.released }, index);
}

/**
 * Stores the vault as a candidate and accepts it with this device's verification records.
 *
 * The index is checked again against what the store holds now: another tab of this wallet may
 * have saved a vault at the same index since this setup allocated it, and two vaults must never
 * share this wallet's keys. A candidate left by an earlier attempt of this flow (origin `created`)
 * that failed between the two writes is accepted now; a restored or imported candidate of the
 * same vault is not taken over, and a vault already accepted is not written again.
 *
 * `sameKeyWalletIds` are the other records of the same CIP-1854 account key: the index is checked
 * against their vaults too, and one whose store cannot be read refuses the save
 * (`KEY_GROUP_UNAVAILABLE`). The same vault held there at the same index is the same keys for the
 * same vault, so it does not refuse.
 */
export async function saveCreatedVault(
  store: VaultStore,
  walletId: number,
  input: VaultCandidateInput,
  verifications: readonly CosignerVerification[],
  sameKeyWalletIds: readonly number[] = [],
): Promise<VaultRecord> {
  const takes = (record: Pick<VaultIndexRow, 'vaultId' | 'ownIndex'>) => record.vaultId !== input.vaultId && record.ownIndex === input.ownIndex;
  const held = await store.indexes(walletId);
  if (held.some(takes)) throw new IndexTakenError();
  const others = await vaultsOfRecords(store, sameKeyWalletIds.filter(id => id !== walletId));
  if (others.some(takes)) throw new IndexTakenElsewhereError();
  try {
    await store.addCandidate(walletId, input);
  } catch (error) {
    if ((error as { code?: string })?.code !== 'VAULT_EXISTS') throw error;
    const existing = await store.get(walletId, input.vaultId);
    if (existing?.status !== 'candidate' || existing.origin !== 'created') throw error;
  }
  return store.accept(walletId, input.vaultId, { verifications });
}
