import { describe, expect, it } from 'vitest';
import { REMINDER_EXPIRING_MS, REMINDER_INTERVAL_MS, createReminderRecords, reminderDue } from './proposalReminders';

const DAY = REMINDER_INTERVAL_MS;
const HOUR = 60 * 60 * 1000;
const SEEN = 1_800_000_000_000;
const EXPIRES = (SEEN + 2 * DAY) / 1000; // the 48 h default validity

describe('reminderDue', () => {
  it('is nothing in the first day, then one day slot per full day', () => {
    expect(reminderDue(SEEN, EXPIRES, SEEN + DAY - 1, [])).toBeNull();
    expect(reminderDue(SEEN, EXPIRES, SEEN + DAY, [])).toEqual({ kind: 'waiting', slots: ['day:1'] });
    expect(reminderDue(SEEN, EXPIRES, SEEN + DAY + HOUR, ['day:1'])).toBeNull();
  });

  it('turns to the expiring reminder in the last two hours, and a day inside that window is its', () => {
    const at = SEEN + 2 * DAY - REMINDER_EXPIRING_MS;
    expect(reminderDue(SEEN, EXPIRES, at, ['day:1'])).toEqual({ kind: 'expiring', slots: ['day:1', 'expiring'] });
    expect(reminderDue(SEEN, EXPIRES, at + HOUR, ['day:1', 'expiring'])).toBeNull();
    // A request valid for exactly one day: its first day slot falls in the window, so only `expiring`.
    expect(reminderDue(SEEN, (SEEN + DAY) / 1000, SEEN + DAY - HOUR, [])).toEqual({ kind: 'expiring', slots: ['expiring'] });
  });

  it('tells one reminder for slots that fell due while the browser was closed', () => {
    const exp7 = (SEEN + 7 * DAY) / 1000;
    expect(reminderDue(SEEN, exp7, SEEN + 4 * DAY + HOUR, ['day:1'])).toEqual({ kind: 'waiting', slots: ['day:1', 'day:2', 'day:3', 'day:4'] });
  });

  it('is nothing past the expiry, before it was seen, or for a request first seen inside the last two hours', () => {
    expect(reminderDue(SEEN, EXPIRES, EXPIRES * 1000, [])).toBeNull();
    expect(reminderDue(SEEN, EXPIRES, SEEN - 1, [])).toBeNull();
    expect(reminderDue(SEEN, (SEEN + HOUR) / 1000, SEEN + 30 * 60_000, [])).toBeNull();
    expect(reminderDue(Number.NaN, EXPIRES, SEEN, [])).toBeNull();
  });
});

describe('reminder records', () => {
  function kv() {
    const map = new Map<string, unknown>();
    return {
      map,
      get: async <T>(k: string) => map.get(k) as T | undefined,
      set: async (k: string, v: unknown) => { map.set(k, v); },
      remove: async (k: string) => { map.delete(k); },
      entries: async (prefix: string) => [...map.entries()].filter(([k]) => k.startsWith(prefix)),
    };
  }

  it('adds slots, reads back only strings, and prunes requests no longer held', async () => {
    const store = kv();
    const records = createReminderRecords(store);
    await records.mark('v', 'p1', ['day:1']);
    await records.mark('v', 'p1', ['day:1', 'expiring']);
    await records.mark('v', 'p2', ['day:1']);
    expect(await records.told('v', 'p1')).toEqual(['day:1', 'expiring']);
    store.map.set('vaultProposalReminder:v:p3', { told: ['day:1', 7] });
    expect(await records.told('v', 'p3')).toEqual(['day:1']);
    await records.prune(new Set(['v:p1']));
    expect([...store.map.keys()]).toEqual(['vaultProposalReminder:v:p1']);
  });
});
