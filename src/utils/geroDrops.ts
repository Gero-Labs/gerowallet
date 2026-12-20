/**
 * Gero Drops constants both the worker (dropClaimPrepare.ts) and the pages read. A leaf module,
 * so a page that only needs to know whether a wallet may claim does not pull in the worker's
 * claim builder and verifier.
 */

/** Hardware wallet types that may claim. Empty until each device has signed a real claim. */
export const DROPS_HARDWARE_WALLET_TYPES: readonly string[] = [];

const HARDWARE_WALLET_TYPES: readonly string[] = ['Ledger', 'Trezor', 'Keystone'];

/** Whether a claim may be signed by this hardware wallet type. False for every software type. */
export function isGeroDropsHardware(
  walletType: string | null | undefined,
  allowed: readonly string[] = DROPS_HARDWARE_WALLET_TYPES,
): boolean {
  return typeof walletType === 'string' && HARDWARE_WALLET_TYPES.includes(walletType) && allowed.includes(walletType);
}

/** Wallet types that sign in the worker with a key the wallet holds (a watch wallet holds none). */
export const DROPS_SOFTWARE_WALLET_TYPES: ReadonlySet<string> = new Set(['Normal', 'Google']);

/** Most projects one claim takes (Nexus's own limit). */
export const DROPS_MAX_PROJECTS = 10;
