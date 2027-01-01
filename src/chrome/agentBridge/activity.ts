/**
 * What each paired assistant asked, kept on this device so the person can see it
 * (Settings → Agent access). Method names and outcome codes only: never what a read returned.
 */
import { AGENT_ACTIVITY_MAX_AGE_MS, AGENT_ACTIVITY_MAX_ENTRIES } from './config';
import type { AgentKv } from './pairings';
import { ACTIVITY_PREFIX, PAIRING_PREFIX } from './walletRecords';

export interface ActivityEntry {
  at: number;
  method: string;
  /** `ok`, or the error code the assistant was given. */
  outcome: string;
}

function isEntry(value: unknown): value is ActivityEntry {
  const e = value as ActivityEntry | null;
  return !!e && typeof e.at === 'number' && typeof e.method === 'string' && typeof e.outcome === 'string';
}

export function createActivityLog(kv: AgentKv, now: () => number) {
  // One write at a time, so two quick requests never drop each other's entry.
  let chain: Promise<unknown> = Promise.resolve();

  async function read(pairingId: string): Promise<ActivityEntry[]> {
    const value = await kv.get<unknown>(`${ACTIVITY_PREFIX}${pairingId}`);
    const cutoff = now() - AGENT_ACTIVITY_MAX_AGE_MS;
    return Array.isArray(value) ? value.filter(isEntry).filter(e => e.at >= cutoff) : [];
  }

  return {
    record(pairingId: string, method: string, outcome: string): Promise<void> {
      const next = chain.then(() => kv.transaction(async () => {
        // A request can finish after deletion. Keep its log deleted too.
        if (!await kv.get(PAIRING_PREFIX + pairingId)) return;
        const entries = await read(pairingId);
        entries.push({ at: now(), method: method.slice(0, 64), outcome: outcome.slice(0, 32) });
        await kv.set(`${ACTIVITY_PREFIX}${pairingId}`, entries.slice(-AGENT_ACTIVITY_MAX_ENTRIES));
      }));
      chain = next.catch(() => undefined);
      return next;
    },

    /** Newest first. */
    async list(pairingId: string): Promise<ActivityEntry[]> {
      await chain;
      return (await read(pairingId)).reverse();
    },

    /** Takes its turn in the write queue, so an entry already being written cannot land after it. */
    clear(pairingId: string): Promise<void> {
      const next = chain.then(() => kv.remove(`${ACTIVITY_PREFIX}${pairingId}`));
      chain = next.catch(() => undefined);
      return next;
    },
  };
}

export type ActivityLog = ReturnType<typeof createActivityLog>;
