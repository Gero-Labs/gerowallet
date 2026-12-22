/** Test helpers for the agent connector specs (not imported by the extension). */
import type { AgentKv } from './pairings';

export function memoryKv(): AgentKv & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    transaction: work => work(),
    async get<T>(key: string) {
      return structuredClone(data.get(key)) as T | undefined;
    },
    async set(key, value) {
      data.set(key, structuredClone(value));
    },
    async remove(key) {
      data.delete(key);
    },
    async entries(prefix) {
      return [...data.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key, structuredClone(value)]);
    },
  };
}

/** Deterministic bytes: 1, 2, 3, … across calls. */
export function countingRandom(): (length: number) => Uint8Array {
  let next = 1;
  return (length) => Uint8Array.from({ length }, () => next++ & 255);
}

/** A permission change nobody refuses (the third argument of `PairingStore.setScopes`). */
export const freely = async (): Promise<void> => undefined;

/** The wallet the specs pair with: its id, and the digest of its identity (`walletBindingOf`). */
export const WALLET = Object.freeze({ id: 7, key: '07'.repeat(32) });
/** Another wallet's identity: one that only shares WALLET's id, as after a delete and a new PassKey wallet. */
export const OTHER_KEY = 'ee'.repeat(32);
