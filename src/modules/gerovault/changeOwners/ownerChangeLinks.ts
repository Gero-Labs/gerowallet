/**
 * What ties a change of owners (GV-110) to the screens it crosses: logging in to the wallet that
 * creates the new vault, and finding the old vault a setup belongs to when Create is reopened by
 * "Continue setup" (whose link names the setup only).
 */
import { watch } from 'vue';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import type { Wallet } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import type { VaultRecord, VaultStore } from '@/modules/gerovault/contracts';

/** How long a switch may take before the page reports it failed. */
const SWITCH_WAIT_MS = 5_000;

/**
 * Logs in to `wallet` as the account switcher does, and resolves once this page's wallet store has
 * it: a page built before that would be built for the previous wallet. False when the background
 * refused, or the store did not follow in time.
 */
export async function switchToWallet(wallet: Wallet): Promise<boolean> {
  const response = await Messaging.sendToBackgroundFromOptions({ method: MessageTypes.LOGIN, data: { wallet } }) as { data?: { success?: boolean } } | undefined;
  if (!response?.data?.success) return false;
  const logged = () => (walletStore.loggedWallet as { id?: unknown } | null)?.id === wallet.id;
  if (logged()) return true;
  return new Promise<boolean>(resolve => {
    const timer = setTimeout(() => { stop(); resolve(false); }, SWITCH_WAIT_MS);
    const stop = watch(logged, now => {
      if (!now) return;
      clearTimeout(timer);
      stop();
      resolve(true);
    });
  });
}

/**
 * The old vault whose change of owners is building the new vault of `setupId` in `creatorWalletId`:
 * looked for in the accepted vaults of every wallet on this device (the old vault is another
 * wallet's for "Replace my key"). Undefined when none, or when a wallet's vaults cannot be read.
 */
export async function findChangeBySetup(
  store: Pick<VaultStore, 'list'>,
  walletIds: readonly number[],
  setupId: string,
  creatorWalletId: number,
): Promise<{ readonly record: VaultRecord; readonly walletId: number } | undefined> {
  for (const walletId of walletIds) {
    let records: readonly VaultRecord[];
    try {
      records = await store.list(walletId, { status: 'accepted' });
    } catch {
      continue;
    }
    const record = records.find(r => r.ownerChange?.setupId === setupId && r.ownerChange.walletId === creatorWalletId && !r.ownerChange.successorVaultId);
    if (record) return { record, walletId };
  }
  return undefined;
}
