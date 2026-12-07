import { liveQuery } from 'dexie';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { getDb } from '@/db/wallet-db';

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
  const db = await getDb(walletId);
  if (!db) throw new Error('Wallet database unavailable');
  const config = db.table('config');
  // Replacing the opt-in also clears its local completion date on disable.
  await db.transaction('rw', config, async () => {
    if (enabled === true && (await config.get(KEY))?.value === true) return;
    await config.put({ key: KEY, value: enabled === true });
  });
}

// Numeric wallet IDs can be reused. Bind the date to this account without
// storing its public key, the payment key hash, or any proof material.
function accountTag(publicKey: string): string {
  return bytesToHex(sha256(utf8ToBytes('GeroWallet/local-check-history/v1/' + publicKey)));
}

export async function recordOwnershipCheck(walletId: number, publicKey: string): Promise<void> {
  if (!Number.isSafeInteger(walletId) || walletId < 1 || !publicKey) throw new Error('Missing account');
  const checkedAt = Date.now();
  const db = await getDb(walletId);
  if (!db) throw new Error('Wallet database unavailable');
  const config = db.table('config');
  await db.transaction('rw', config, async () => {
    const entry = await config.get(KEY);
    if (entry?.value !== true) return;
    // Keep value boolean. Only value is copied into the shared wallet store.
    await config.put({ key: KEY, value: true, checkedAt, accountTag: accountTag(publicKey) });
  });
}

/** Includes the initial value. Losing access to the setting must cancel a running proof. */
export function onOwnershipEnabledChange(
  walletId: number, callback: (enabled: boolean, checkedAt?: number) => void, publicKey?: string,
): () => void {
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
      next: (entry) => {
        const at = entry?.checkedAt;
        if (entry?.value === true && publicKey && Number.isSafeInteger(at) && at > 0 && at <= Date.now()
          && entry.accountTag === accountTag(publicKey)) {
          callback(true, at);
        } else callback(entry?.value === true);
      },
      error: () => callback(false),
    });
  }, () => { if (!stopped) callback(false); });
  return () => {
    stopped = true;
    sub?.unsubscribe();
  };
}
