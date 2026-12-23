/**
 * Private records shared by the connector and the database deletion path. A PassKey restore
 * can reuse both the id and the account key, so deletion must also revoke the pairing itself.
 */
import { historyMarkKey } from '@/services/historyCheckpoint';
import { getPrivate, getPrivateEntries, removePrivate, withPrivateTransaction } from '@/utils/privateStore';
import { ASSISTANT_LOCK_KEY } from './assistantLock';

export const PAIRING_PREFIX = 'agentPairing:';
export const ACTIVITY_PREFIX = 'agentActivity:';

/** Include expired and malformed rows if they still name the wallet. */
export function pairingKeysForWallet(entries: [string, unknown][], walletId: number, keepKey?: string): string[] {
  const keys: string[] = [];
  for (const [key, value] of entries) {
    const row = value as { walletIds?: unknown; walletKey?: unknown } | null;
    if (!Array.isArray(row?.walletIds) || !row.walletIds.includes(walletId)) continue;
    if (keepKey !== undefined && row.walletKey === keepKey) continue;
    keys.push(key);
  }
  return keys;
}

/** The latest payment's receipt. */
export const purchaseKey = (walletId: number): string => 'agentAccess:purchase:' + walletId;
/** The owner's purchase limit, a lovelace string. Absent: no limit. */
export const purchaseLimitKey = (walletId: number): string => 'agentAccess:purchaseLimit:' + walletId;

export async function removeCheckoutRecords(walletId: number): Promise<void> {
  await removePrivate(purchaseKey(walletId));
  await removePrivate(purchaseLimitKey(walletId));
}

/** Proposals of one wallet: the open ones and the recent settled ones (`proposals.ts`). */
export const PROPOSALS_PREFIX = 'agentAccess:proposals:';
export const proposalsKey = (walletId: number): string => PROPOSALS_PREFIX + walletId;
/** The owner's limits on proposals. Absent: none. */
export const proposalLimitsKey = (walletId: number): string => 'agentAccess:proposalLimits:' + walletId;

/** The owner's choice of where requests ask ("Ask me on", `route.ts`). Absent: not chosen. */
export const proposalRouteKey = (walletId: number): string => 'agentAccess:askOn:' + walletId;

export async function removeProposalRecords(walletId: number): Promise<void> {
  await removePrivate(proposalsKey(walletId));
  await removePrivate(proposalLimitsKey(walletId));
  await removePrivate(proposalRouteKey(walletId));
}

/** Backstop when the deletion message never reached the worker. The worker's pairing updates
 * and activity writes also use a private-store transaction, so none can undo this cleanup.
 */
export function removeAgentWalletRecords(walletId: number): Promise<void> {
  return withPrivateTransaction(async () => {
    const keys = pairingKeysForWallet(await getPrivateEntries(PAIRING_PREFIX), walletId);
    for (const key of keys) {
      await removePrivate(key);
      await removePrivate(ACTIVITY_PREFIX + key.slice(PAIRING_PREFIX.length));
    }
    const lock = await getPrivate<{ walletId: number }>(ASSISTANT_LOCK_KEY);
    if (lock?.walletId === walletId) await removePrivate(ASSISTANT_LOCK_KEY);
    await removeCheckoutRecords(walletId);
    await removeProposalRecords(walletId);
    // What is known of the deleted wallet's history is nothing about the next one with its id.
    await removePrivate(historyMarkKey(walletId));
  });
}
