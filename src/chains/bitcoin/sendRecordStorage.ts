/**
 * Where a wallet's Bitcoin send records live in the private store (sendRecords.ts), and their
 * removal with the wallet. Apart from that file so the wallet database can clean up without
 * loading the Bitcoin libraries.
 */
import { removePrivate } from '@/utils/privateStore';

export const sendRecordsKey = (walletId: number) => `btcSendRecords:${walletId}`;

export async function removeBitcoinSendRecords(walletId: number): Promise<void> {
  await removePrivate(sendRecordsKey(walletId));
}
