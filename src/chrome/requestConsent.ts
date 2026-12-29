/** What a dApp request was admitted with, read from the worker's state. */
export interface ConsentState {
  walletId: number | string | undefined;
  network: string | undefined;
  locked: boolean;
  /** Whether the requesting site is connected to the active wallet. */
  connected: boolean;
}

/**
 * Pins a dApp request to the wallet it was admitted with. A request can wait minutes for the
 * user or for a sync; the returned check tells, when the answer is ready, whether it may still
 * be sent: the site is still connected to the same, unlocked wallet on the same network.
 */
export function pinRequestConsent(read: () => ConsentState): () => boolean {
  const { walletId, network } = read();
  return () => {
    const now = read();
    return walletId !== undefined && now.walletId === walletId && now.network === network && !now.locked && now.connected;
  };
}
