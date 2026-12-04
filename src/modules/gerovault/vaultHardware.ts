/**
 * Hardware wallet types that may hold a vault's keys: create a vault, join one, and so be counted
 * on to sign for it. A reviewed constant at the same bar as `CIP113_SEND_HARDWARE_WALLET_TYPES`,
 * not env config: a device listed here can be put into a vault whose funds then wait on it.
 *
 * A type is listed only once the whole path works on that device: its vault keys exported, the
 * invitation attestations, AND every vault signature (spend, proposals, close-out, migration, the
 * backup claim). Listed before signing works, an owner could fund a vault that no screen can sign
 * for. Each listing needs a real preprod run on the device (Ledger #1897, Trezor #1902, Keystone
 * #1904).
 *
 * Read by `canHoldVaultKeys` (Create, Join, Link this device, and the worker's key opening
 * through it), by a recovery import's role keys (`detail/roleKeys.ts`), and by the vault signers
 * (`signerSupport`, `ledgerSignFlow.ts`). Empty means software wallets only.
 */
export const VAULT_KEY_HARDWARE_WALLET_TYPES: readonly string[] = [
  // Vault keys, invitations and signing on the device (GV-105, GV-106). Device run: #1897.
  'Ledger',
];

const HARDWARE_WALLET_TYPES: readonly string[] = ['Ledger', 'Trezor', 'Keystone'];

/** Whether this hardware wallet type may hold vault keys. False for every software type. */
export function isVaultKeyHardware(
  walletType: string | null | undefined,
  allowed: readonly string[] = VAULT_KEY_HARDWARE_WALLET_TYPES,
): boolean {
  return typeof walletType === 'string' && HARDWARE_WALLET_TYPES.includes(walletType) && allowed.includes(walletType);
}
