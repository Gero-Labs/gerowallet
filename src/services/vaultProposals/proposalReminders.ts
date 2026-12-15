/**
 * Repeat reminders for vault requests (GV-30, the reminder slice of GV-122): a request that waits
 * for this device's owner to sign reminds that owner again, computed on this device from the
 * request it already holds, so gero-sync learns nothing new.
 *
 * Cadence: one reminder for every full day the request has waited since this device first saw it
 * (`day:1`, `day:2`, …), and one more when it is within `REMINDER_EXPIRING_MS` of its expiry
 * (`expiring`). A request first seen inside that window gets no `expiring` reminder: the push that
 * brought it already told. Nothing after the expiry.
 *
 * Exactly once per slot: the slots already told are kept in the private store
 * (`vaultProposalReminder:<vaultId>:<proposalId>`), so a worker restart never repeats one. When
 * several slots fell due while the browser was closed, only the newest is told and all are marked.
 *
 * The worker checks every `VAULT_REMINDER_PERIOD_MINUTES` (a chrome alarm). An extension cannot
 * remind while the browser is closed; the next check after it opens does.
 */
import type { InviteKv } from '@/services/vaultInvites/inviteRecords';

export const REMINDER_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const REMINDER_EXPIRING_MS = 2 * 60 * 60 * 1000;
export const VAULT_REMINDER_ALARM = 'vault-reminders';
export const VAULT_REMINDER_PERIOD_MINUTES = 30;
export const REMINDER_PREFIX = 'vaultProposalReminder:';
/** Day slots counted at most: a request is valid for 7 days at most (`MAX_VALIDITY_SLOTS`), so this is never reached. */
const MAX_DAY_SLOTS = 14;

export type ReminderKind = 'waiting' | 'expiring';

export interface ReminderDue {
  readonly kind: ReminderKind;
  /** Every slot due now, the told ones included: all are marked when this reminder is told. */
  readonly slots: readonly string[];
}

/**
 * The reminder due now for a request first seen at `firstSeenAt` (ms) that expires at `expiresAt`
 * (unix seconds), given the slots already told; null when there is none.
 */
export function reminderDue(firstSeenAt: number, expiresAt: number, now: number, told: readonly string[]): ReminderDue | null {
  const expiresMs = expiresAt * 1000;
  if (!Number.isFinite(firstSeenAt) || !Number.isFinite(expiresMs) || now >= expiresMs || now < firstSeenAt) return null;
  const windowOpens = expiresMs - REMINDER_EXPIRING_MS;
  const slots: string[] = [];
  for (let n = 1; n <= MAX_DAY_SLOTS; n++) {
    const at = firstSeenAt + n * REMINDER_INTERVAL_MS;
    // A day that falls inside the expiring window is the `expiring` reminder's.
    if (at > now || at >= windowOpens) break;
    slots.push(`day:${n}`);
  }
  const expiring = now >= windowOpens && firstSeenAt < windowOpens;
  if (expiring) slots.push('expiring');
  const fresh = slots.filter(s => !told.includes(s));
  if (fresh.length === 0) return null;
  return { kind: expiring ? 'expiring' : 'waiting', slots };
}

interface StoredReminders {
  readonly told: readonly string[];
}

/** The slots already told, per request, in the private store. */
export function createReminderRecords(kv: InviteKv) {
  const key = (vaultId: string, proposalId: string) => `${REMINDER_PREFIX}${vaultId}:${proposalId}`;
  return {
    async told(vaultId: string, proposalId: string): Promise<readonly string[]> {
      const stored = await kv.get<StoredReminders>(key(vaultId, proposalId));
      return Array.isArray(stored?.told) ? stored.told.filter((s): s is string => typeof s === 'string') : [];
    },
    async mark(vaultId: string, proposalId: string, slots: readonly string[]): Promise<void> {
      const told = new Set(await this.told(vaultId, proposalId));
      for (const s of slots) told.add(s);
      await kv.set(key(vaultId, proposalId), { told: [...told] } satisfies StoredReminders);
    },
    /** Drops the records of requests this device no longer holds (`keep`: `vaultId:proposalId`). */
    async prune(keep: ReadonlySet<string>): Promise<void> {
      for (const [k] of await kv.entries(REMINDER_PREFIX)) {
        if (!keep.has(k.slice(REMINDER_PREFIX.length))) await kv.remove(k);
      }
    },
  };
}
