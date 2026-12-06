import { liveQuery } from 'dexie';
import { getDb, setWalletConfiguration } from '@/db/wallet-db';

// Account-local. Deleted with the wallet. Neither a global feature flag nor a cloud preference.
const KEY = 'cardanoOwnershipProofBeta';

export async function isOwnershipEnabled(walletId: number): Promise<boolean> {
  if (!Number.isSafeInteger(walletId) || walletId < 1) return false;
  const db = await getDb(walletId);
  const entry = await db?.table('config').get(KEY);
  return entry?.value === true;
}

export async function setOwnershipEnabled(walletId: number, enabled: boolean): Promise<void> {
  if (!Number.isSafeInteger(walletId) || walletId < 1) throw new Error('Missing wallet');
  await setWalletConfiguration(walletId, KEY, enabled === true);
}

/** Includes the initial value. Losing access to the setting must cancel a running proof. */
export function onOwnershipEnabledChange(walletId: number, callback: (enabled: boolean) => void): () => void {
  if (!Number.isSafeInteger(walletId) || walletId < 1) {
    callback(false);
    return () => {};
  }
  let stopped = false;
  let sub: { unsubscribe(): void } | undefined;
  // Open the database first. Awaiting getDb() inside a non-async liveQuery
  // callback loses Dexie's tracking context before the config read.
  void getDb(walletId).then((db) => {
    if (stopped) return;
    if (!db) return callback(false);
    sub = liveQuery(() => db.table('config').get(KEY)).subscribe({
      next: (entry) => callback(entry?.value === true),
      error: () => callback(false),
    });
  }, () => { if (!stopped) callback(false); });
  return () => {
    stopped = true;
    sub?.unsubscribe();
  };
}
