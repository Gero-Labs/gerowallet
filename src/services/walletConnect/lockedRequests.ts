/**
 * WalletConnect methods still served while the wallet is locked. The signing and payment
 * methods end in an approval screen, where the user can unlock, and their result is released
 * only to an unlocked wallet (sessionBinding.ts). The other two tell nothing about the wallet
 * and are open on the injected connector as well.
 */
const SERVED_WHILE_LOCKED: ReadonlySet<string> = new Set([
  'cardano_getNetworkId',
  'cardano_submitTx',
  'cardano_signTx',
  'cardano_signData',
  'signPsbt',
  'signMessage',
  'sendTransfer',
]);

/**
 * Whether a request must be refused while the wallet is locked. Anything not listed above is,
 * so a wallet read added later stays closed behind the lock screen.
 */
export function refusedWhileLocked(method: string): boolean {
  return !SERVED_WHILE_LOCKED.has(method);
}
