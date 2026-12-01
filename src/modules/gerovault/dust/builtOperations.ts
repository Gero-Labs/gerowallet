/**
 * The DUST operations this device built, by transaction id, per wallet. Only the device that
 * proposed a DUST operation puts up its collateral: on any other device a body that names this
 * wallet's first address as collateral is refused (`collateral_not_built_here`), so another owner
 * cannot make this wallet's ADA the collateral of a transaction it did not build.
 *
 * Kept on this device only (`chrome.storage.local`, shared by the extension's pages and its
 * background worker), never synced. Entries expire after a few days: a DUST operation is valid for
 * 24 hours. Pure apart from the storage: the background imports it.
 */
export interface BuiltOperationStorage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

const STORAGE_KEY = 'gerovault.builtDustOperations';
const MAX_ENTRIES_PER_WALLET = 50;
export const BUILT_OPERATION_KEEP_MS = 3 * 24 * 3600 * 1000;
const TX_ID = /^[0-9a-f]{64}$/;

interface Entry {
  readonly txId: string;
  readonly at: number;
}

type Records = Record<string, Entry[]>;

const memory = new Map<string, unknown>();
const memoryStorage: BuiltOperationStorage = {
  get: async key => memory.get(key),
  set: async (key, value) => {
    memory.set(key, value);
  },
};

interface ChromeLocal {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

/** `chrome.storage.local` where the extension has it, otherwise this page's memory (tests, previews). */
export function defaultBuiltOperationStorage(): BuiltOperationStorage {
  const local = (globalThis as { chrome?: { storage?: { local?: ChromeLocal } } }).chrome?.storage?.local;
  if (!local || typeof local.get !== 'function' || typeof local.set !== 'function') return memoryStorage;
  return {
    get: async key => (await local.get(key))?.[key],
    set: async (key, value) => local.set({ [key]: value }),
  };
}

function readRecords(value: unknown): Records {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const records: Records = {};
  for (const [wallet, entries] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(entries)) continue;
    records[wallet] = entries.filter((e): e is Entry => !!e && typeof e === 'object'
      && typeof (e as Entry).txId === 'string' && TX_ID.test((e as Entry).txId) && Number.isSafeInteger((e as Entry).at));
  }
  return records;
}

/** Records that this device built `txId` for `walletId`. */
export async function recordBuiltOperation(walletId: number, txId: string, storage: BuiltOperationStorage = defaultBuiltOperationStorage(), now: number = Date.now()): Promise<void> {
  if (!Number.isSafeInteger(walletId) || !TX_ID.test(txId)) throw new TypeError('A wallet id and a transaction id');
  const records = readRecords(await storage.get(STORAGE_KEY));
  const kept = (records[String(walletId)] ?? []).filter(e => now - e.at <= BUILT_OPERATION_KEEP_MS && e.txId !== txId);
  records[String(walletId)] = [...kept, { txId, at: now }].slice(-MAX_ENTRIES_PER_WALLET);
  await storage.set(STORAGE_KEY, records);
}

/** Whether this device built `txId` for `walletId` within the last few days. A read failure is "no". */
export async function wasBuiltHere(walletId: number, txId: string, storage: BuiltOperationStorage = defaultBuiltOperationStorage(), now: number = Date.now()): Promise<boolean> {
  try {
    const records = readRecords(await storage.get(STORAGE_KEY));
    return (records[String(walletId)] ?? []).some(e => e.txId === txId && now - e.at <= BUILT_OPERATION_KEEP_MS);
  } catch {
    return false;
  }
}
