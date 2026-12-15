import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import type { Wallet } from '@/models/types';
import storeMessaging from '@/services/storeMessaging.service';

// The worker may have published the switch before Chrome closed the LOGIN
// channel. Request both fields together even if the store port stayed open.
// Partial broadcasts and the panel's pre-restart state cannot confirm a login.
function restoredAfterRestart(walletId: number): Promise<boolean> {
  return new Promise(resolve => {
    const unsubscribe = storeMessaging.subscribe('walletStore', updates => {
      if (!('loggedWallet' in updates && 'isLocked' in updates)) return;
      const active = updates['loggedWallet'] as { id?: number } | null;
      finish(active?.id === walletId && updates['isLocked'] === false);
    }, { refresh: true });
    const timeout = setTimeout(() => finish(false), 5000);

    function finish(success: boolean) {
      clearTimeout(timeout);
      unsubscribe();
      resolve(success);
    }
  });
}

export async function loginFromPanel(wallet: Wallet): Promise<boolean> {
  const response = await Messaging.sendToBackgroundFromOptions({
    method: MessageTypes.LOGIN,
    data: { wallet },
  }) as { data?: { success?: boolean } } | undefined;
  // A definite failure is final. Never replay LOGIN to recover a lost reply.
  if (response?.data) return response.data.success === true;
  return restoredAfterRestart(wallet.id);
}
