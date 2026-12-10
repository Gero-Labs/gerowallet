/**
 * Hardware wallet types that may hold a vault's keys: create a vault, join one, and so be counted
 * on to sign for it. A reviewed constant at the same bar as `CIP113_SEND_HARDWARE_WALLET_TYPES`,
 * not env config: a device listed here can be put into a vault whose funds then wait on it.
 *
 * A type is listed only once the whole path works on that device: its vault keys exported, the
 * invitation attestations, AND every vault signature (spend, proposals, close-out, migration, the
 * backup claim). Listed before signing works, an owner could fund a vault that no screen can sign
 * for. A listed device's flag (below) waits on a real preprod run on the device (Ledger #1897,
 * Trezor #1902, Keystone #1904).
 *
 * Read by `canHoldVaultKeys` (Create, Join, Link this device, and the worker's key opening
 * through it), by a recovery import's role keys (`detail/roleKeys.ts`), and by the vault signers
 * (`signerSupport`, `ledgerSignFlow.ts`). Empty means software wallets only.
 *
 * Two gates, both required for a device to take a NEW vault key: this build list (the device's code
 * is in the build and reviewed) AND its flag in the gero-sync flag service
 * (`VAULT_HARDWARE_FLAGS`), turned on only after that device's preprod run. The flag gates only a
 * new key going in (`mayAddVaultKey`): Create, Join, Link this device. Signing with a key a vault
 * already holds, closing out, migrating, a backup claim and a recovery import never read it, so a
 * flag switched off (a kill switch) strands nobody's funds. `vaultHardwareGate.spec.ts` fails if one
 * of those paths starts reading it.
 */
export const VAULT_KEY_HARDWARE_WALLET_TYPES: readonly string[] = [
  // Vault keys, invitations and signing on the device (GV-105, GV-106). Device run: #1897.
  'Ledger',
  // Vault keys, invitations and full-display signing through QR codes (GV-108), built from the
  // firmware source. Device run: #1904; until it passes, `isVaultsKeystoneEnabled` stays off, so
  // no Keystone takes a new vault key.
  'Keystone',
  // Vault keys, invitations and signing on the device (GV-107). A NEW Trezor key waits on its flag
  // (`isVaultsTrezorEnabled`, off) until the device run passes: #1902.
  'Trezor',
];

const HARDWARE_WALLET_TYPES: readonly string[] = ['Ledger', 'Trezor', 'Keystone'];

/** Whether this hardware wallet type may hold vault keys. False for every software type. */
export function isVaultKeyHardware(
  walletType: string | null | undefined,
  allowed: readonly string[] = VAULT_KEY_HARDWARE_WALLET_TYPES,
): boolean {
  return typeof walletType === 'string' && HARDWARE_WALLET_TYPES.includes(walletType) && allowed.includes(walletType);
}

/**
 * The flag of each device type in the gero-sync flag service. Default OFF, and only an exact `true`
 * opens it. On a page, a flag not loaded yet or a service that cannot be reached is closed (the
 * store's fallback). The worker reads the last values a page loaded (`featureFlagMirror.ts`, never
 * the fallbacks), closed until a page loaded them once; every action it gates starts from a page,
 * which holds it back on its own reading first.
 */
export const VAULT_HARDWARE_FLAGS = {
  Ledger: 'isVaultsLedgerEnabled',
  Trezor: 'isVaultsTrezorEnabled',
  Keystone: 'isVaultsKeystoneEnabled',
} as const;

export type VaultHardwareFlag = typeof VAULT_HARDWARE_FLAGS[keyof typeof VAULT_HARDWARE_FLAGS];

/** The device flags as they are read now: the pages' flag store, or the worker's private-store mirror. */
export type VaultHardwareFlags = Readonly<Partial<Record<VaultHardwareFlag, unknown>>>;

/**
 * Whether this wallet type may put a NEW key into a vault now (Create, Join, Link this device). A
 * software wallet needs no flag; a hardware wallet needs its type in the build list AND its flag
 * exactly true. Never ask this for signing or recovery: those read `isVaultKeyHardware` only.
 */
export function mayAddVaultKey(
  walletType: string | null | undefined,
  flags: VaultHardwareFlags,
  allowed: readonly string[] = VAULT_KEY_HARDWARE_WALLET_TYPES,
): boolean {
  if (typeof walletType !== 'string' || !HARDWARE_WALLET_TYPES.includes(walletType)) return true;
  if (!isVaultKeyHardware(walletType, allowed)) return false;
  return flags[VAULT_HARDWARE_FLAGS[walletType as keyof typeof VAULT_HARDWARE_FLAGS]] === true;
}
