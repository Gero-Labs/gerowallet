/**
 * What the x402 checkout keeps under a wallet id in the private store, and its removal.
 *
 * Kept free of the stores so `gero-db.ts` can call the removal when a wallet is deleted. The
 * worker is also told of a deletion by a message (`AGENT_WALLET_REMOVED`), but a message can be
 * lost, and a wallet id comes back for the next PassKey wallet: these records must go with the
 * wallet's record whether or not the message arrived. (A pairing needs no such second path: it is
 * bound to the wallet's identity, so one left behind names no wallet.)
 */
import { removePrivate } from '@/utils/privateStore';

/** The latest payment's receipt. */
export const purchaseKey = (walletId: number): string => 'agentAccess:purchase:' + walletId;
/** The owner's purchase limit, a lovelace string. Absent: no limit. */
export const purchaseLimitKey = (walletId: number): string => 'agentAccess:purchaseLimit:' + walletId;

export async function removeAgentWalletRecords(walletId: number): Promise<void> {
  await removePrivate(purchaseKey(walletId));
  await removePrivate(purchaseLimitKey(walletId));
}
