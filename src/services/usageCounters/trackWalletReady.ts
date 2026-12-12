import { geroStore } from '@/stores/geroStore';
import { debugLog } from '@/utils/debug';
import type { WalletReadyMethod } from './usageCatalogue';
import { trackFunnel } from './trackFunnel';
import { trackUsage } from './trackUsage';

/**
 * A wallet record was created and logged in. The first wallet on this device is the funnel's
 * `wallet_ready`; with any other wallet already here it is `feature_done` `wallet_add` instead. An added
 * account (a record under another wallet) is neither. Only the method leaves the page, never the wallet.
 */
export function trackWalletReady(method: WalletReadyMethod, wallet: { id?: number; parentWalletId?: number } | null | undefined): void {
  try {
    if (!wallet || typeof wallet.id !== 'number' || wallet.parentWalletId != null) return;
    const id = wallet.id;
    const others = Object.values(geroStore.wallets ?? {}).some((w) => w && w.id !== id && w.parentWalletId !== id);
    if (others) trackUsage({ type: 'feature_done', subject: 'wallet_add' });
    else trackFunnel({ type: 'wallet_ready', subject: method });
  } catch { debugLog('usage counters: wallet ready not counted'); }
}
