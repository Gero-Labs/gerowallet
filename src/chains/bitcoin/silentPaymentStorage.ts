/**
 * Where a wallet's silent payment record lives in the private store (silentPaymentStore.ts), and
 * its removal with the wallet. Apart from that store so the wallet database can clean up without
 * loading the Bitcoin libraries.
 */
import { removePrivate } from '@/utils/privateStore';

export const silentPaymentStateKey = (walletId: number) => `btcSilentPayments:${walletId}`;
export const silentPaymentOutputsKey = (walletId: number) => `${silentPaymentStateKey(walletId)}:outputs`;

/** A deleted wallet leaves nothing: the scan key first (it reveals every payment), then the outputs. */
export async function removeSilentPaymentData(walletId: number): Promise<void> {
  await removePrivate(silentPaymentStateKey(walletId));
  await removePrivate(silentPaymentOutputsKey(walletId));
}
