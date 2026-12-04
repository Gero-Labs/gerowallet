/**
 * The hardware wallets that may hold a vault's keys and sign for a vault. Reviewed release
 * constants, at the same bar as `CIP113_SEND_HARDWARE_WALLET_TYPES`: a device is listed only once
 * it has created, joined and signed a real vault on preprod. A vault funded with a key the device
 * cannot sign for afterwards is stuck until its other owners move the funds.
 *
 * - Ledger (GV-105, GV-106): listed, as before this list existed; its device runs are #1896 and #1897.
 * - Keystone (GV-108): NOT listed until its device run (#1904) passes. Its path is built from the
 *   firmware source only (`src/modules/gerovault/keystone/`).
 * - Trezor (GV-107): NOT listed until its device run passes.
 *
 * Read by `canHoldVaultKeys` (create, join, link a device, and the worker's `openVaultKey`),
 * `signerSupport` (an unlisted device is `hardware`: signing comes later), the role keys source
 * (recovery export and import) and the worker's device signing steps (`ledgerSignFlow.ts`). Kept
 * free of page-only imports: the background imports this file.
 */
import { WalletType } from '@/models/types';

export const VAULT_KEY_HARDWARE_WALLET_TYPES: readonly string[] = [WalletType.Ledger];

const HARDWARE_WALLET_TYPES: readonly string[] = [WalletType.Ledger, WalletType.Trezor, WalletType.Keystone];

/** Whether a hardware wallet of this type may hold vault keys and sign for a vault. False for every software type. */
export function isVaultKeyHardware(
  walletType: string | null | undefined,
  allowed: readonly string[] = VAULT_KEY_HARDWARE_WALLET_TYPES,
): boolean {
  return typeof walletType === 'string' && HARDWARE_WALLET_TYPES.includes(walletType) && allowed.includes(walletType);
}
