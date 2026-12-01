/**
 * The countdown to a vault's dated backup path (GV-70): how far away the date is, which of the
 * reminders before it are due, and whether the backup holders can already spend alone. Pure: the
 * wallet works it out on every open from the vault's own script, so a missed push changes nothing.
 */
import { vaultFacts } from '@/modules/gerovault/detail/vaultFacts';
import type { VaultRecord } from '@/modules/gerovault/contracts';

const DAY_MS = 86_400_000;

/** The reminders every owner gets before the date, in days (decided with GV-70). */
export const BACKUP_REMINDER_DAYS = [90, 60, 30, 14, 7] as const;

/**
 * `far`: before the first reminder. `soon`: within 90 days, the reminders running. `passed`: the
 * backup holders can spend alone, for good.
 */
export type BackupPhase = 'far' | 'soon' | 'passed';

export interface BackupReminder {
  readonly days: number;
  /** When it falls due (ms). */
  readonly atMs: number;
  readonly reached: boolean;
}

export interface BackupCountdown {
  readonly phase: BackupPhase;
  readonly opensAtMs: number;
  /** Whole days left, rounded up; 0 once the date passed. */
  readonly daysLeft: number;
  readonly reminders: readonly BackupReminder[];
  /** The latest reminder that fell due (its day count), or undefined before the first. */
  readonly stage?: number;
}

export function backupCountdown(opensAtMs: number, nowMs: number): BackupCountdown {
  const left = opensAtMs - nowMs;
  const daysLeft = left <= 0 ? 0 : Math.ceil(left / DAY_MS);
  const reminders = BACKUP_REMINDER_DAYS.map(days => {
    const atMs = opensAtMs - days * DAY_MS;
    return { days, atMs, reached: nowMs >= atMs };
  });
  const reached = reminders.filter(r => r.reached);
  const phase: BackupPhase = left <= 0 ? 'passed' : reached.length > 0 ? 'soon' : 'far';
  return { phase, opensAtMs, daysLeft, reminders, ...(reached.length > 0 ? { stage: reached[reached.length - 1].days } : {}) };
}

export interface VaultBackupStatus {
  readonly vaultId: string;
  readonly name?: string;
  readonly countdown: BackupCountdown;
  readonly afterSlot: number;
  /** The vault everything moved to (a renewal or another migration), once one started. */
  readonly movedTo?: string;
  /** A close-out or migration started: the owners already acted, so no reminder. */
  readonly windingDown: boolean;
}

/** The backup status of a vault, or undefined for a vault without a dated backup path (or an unreadable one). */
export function vaultBackupStatus(record: VaultRecord, nowMs: number): VaultBackupStatus | undefined {
  const backup = vaultFacts(record)?.template.backup;
  if (!backup || backup.opensAtMs === undefined) return undefined;
  return {
    vaultId: record.vaultId,
    ...(record.name ? { name: record.name } : {}),
    countdown: backupCountdown(backup.opensAtMs, nowMs),
    afterSlot: backup.afterSlot,
    ...(record.closeOut?.toVaultId ? { movedTo: record.closeOut.toVaultId } : {}),
    windingDown: record.closeOut !== undefined,
  };
}

/** What a renewal copies from the vault it renews: the same people, threshold and backup threshold. */
export interface RenewalTerms {
  readonly vaultId: string;
  readonly name?: string;
  readonly owners: number;
  readonly threshold: number;
  /** The other owners' names, in the vault's order (this wallet is owner 1). */
  readonly cosignerLabels: readonly string[];
  readonly holderLabels: readonly string[];
  readonly backupThreshold: number;
}

/**
 * The terms a renewal (GV-70) starts from: a new vault with the same owners and backup holders and
 * a later date. Only the names and counts carry over: every participant gives keys at a new index,
 * so nothing of the old vault's keys is reused. Undefined for a vault without a dated backup path.
 */
export function renewalFrom(record: VaultRecord): RenewalTerms | undefined {
  const facts = vaultFacts(record);
  const backup = facts?.template.backup;
  if (!facts || !backup) return undefined;
  const labelOf = (p: { label?: string }) => p.label ?? '';
  return {
    vaultId: record.vaultId,
    ...(record.name ? { name: record.name } : {}),
    owners: facts.template.ownerCount,
    threshold: facts.template.threshold,
    cosignerLabels: facts.participants.filter(p => p.role === 'owner' && !p.self).map(labelOf),
    holderLabels: facts.participants.filter(p => p.role === 'backupHolder').map(labelOf),
    backupThreshold: backup.threshold,
  };
}

/** An accepted vault whose date is near or passed, and whose owners have not moved it yet: it needs them. */
export function needsBackupReminder(record: VaultRecord, status: VaultBackupStatus | undefined): boolean {
  // The reminders are the owners': a backup holder has nothing to renew.
  const owner = record.participants.some(p => p.self === true && p.role === 'owner');
  return owner && record.status === 'accepted' && status !== undefined && !status.windingDown && status.countdown.phase !== 'far';
}
