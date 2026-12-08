/**
 * What the Tax view keeps in page memory (stake-key grants, finished reads) belongs to the wallet
 * that was logged in and unlocked when it was got. Locking does not reload the page, and neither does
 * switching wallets, so both are dropped here: when the wallet locks, logs out, or another wallet
 * logs in. Otherwise the next wallet in the same tab could read, or be shown, the last one's year
 * without its proof.
 */
import { effectScope, watch } from 'vue';
import { walletStore } from '@/stores/walletStore';

export interface TaxSessionSource {
  readonly walletId: () => unknown;
  readonly locked: () => boolean;
}

const fromWalletStore: TaxSessionSource = {
  walletId: () => (walletStore.loggedWallet as { id?: unknown } | null)?.id ?? null,
  locked: () => walletStore.isLocked,
};

let stopWatching: (() => void) | null = null;

/**
 * Starts watching the logged wallet once per page (later calls do nothing), calling `reset` when it
 * locks or changes; `source` is for tests. The watch outlives the component that started it: the
 * grants and reads it guards are the page's.
 */
export function watchTaxSession(reset: () => void, source: TaxSessionSource = fromWalletStore): void {
  if (stopWatching !== null) return;
  const scope = effectScope(true);
  scope.run(() => {
    watch(
      () => [source.walletId(), source.locked()] as const,
      ([id, locked], [previousId, wasLocked]) => {
        if ((locked && !wasLocked) || id !== previousId) reset();
      },
      { flush: 'sync' },
    );
  });
  stopWatching = () => scope.stop();
}

/** Tests: stops the watch, so the next `watchTaxSession` starts a fresh one. */
export function stopTaxSessionWatch(): void {
  stopWatching?.();
  stopWatching = null;
}
