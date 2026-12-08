/**
 * Whether the logged wallet can hold vault keys on this screen, how it unlocks them, and whether it
 * may start a NEW vault here.
 *
 * - `vaultKeyEligibility`: account #0 of a recovery-phrase, PassKey, Google, Ledger, Keystone or Trezor wallet
 *   (`canHoldVaultKeys`) on a network this build has vaults on (`VAULT_NETWORKS`). What an existing
 *   vault's own screens need (linking this device), whatever the release flags say.
 * - `createEligibility`: the same, and the network is open to new value (`releaseGate.ts`: preprod,
 *   and mainnet only while `isVaultsMainnetEnabled` is on), and a hardware wallet's device type is
 *   open to new vault keys (its flag, `vaultHardware.ts`). What Create vault and joining by
 *   invitation need.
 * - `linkEligibility`: `vaultKeyEligibility` and the device type open. What Link this device needs:
 *   it puts this device's binding into a vault, so a closed device flag holds it back. Nothing that
 *   signs for a vault or recovers one reads it.
 */
import { WalletType, type Wallet } from '@/models/types';
import { isVaultNetwork, vaultNetworkOf } from '@/modules/gerovault/contracts';
import { newVaultKeyOpenNow, vaultNetworkOpenNow, type VaultKeyDeviceGate, type VaultNetworkGate } from '@/modules/gerovault/release/releaseGate';
import type { VaultNetwork } from '@/shared/gerovault';
import { canHoldVaultKeys } from './ownAccountKeyFlow';

/**
 * - `password`: the spending password, checked in the background.
 * - `passkey`: the PassKey, in this page.
 * - `session`: a Google wallet's unlocked session, in the background; nothing to type.
 * - `ledger`: a Ledger wallet's device, reached from this page (GV-105).
 * - `keystone`: a Keystone wallet's device, reached from this page through QR codes (GV-108).
 * - `trezor`: a Trezor wallet's device, reached from this page through Trezor Suite (GV-107).
 */
export type KeySource = 'password' | 'passkey' | 'session' | 'ledger' | 'keystone' | 'trezor';

export type CreateEligibility =
  | { readonly ok: true; readonly walletId: number; readonly network: VaultNetwork; readonly keySource: KeySource }
  | { readonly ok: false; readonly reason: 'NO_WALLET' | 'NETWORK_CLOSED' | 'NETWORK_NOT_OPEN' | 'WALLET_NOT_SUPPORTED' | 'DEVICE_NOT_OPEN' };

type EligibilityWallet = Pick<Wallet, 'id' | 'chain' | 'network' | 'type' | 'encryptionMethod' | 'accountIndex' | 'parentWalletId'>;

/** The wallet's vault keys on a vault network of this build; no release flag is read. */
export function vaultKeyEligibility(wallet: EligibilityWallet | null | undefined): CreateEligibility {
  if (!wallet || typeof wallet.id !== 'number') return { ok: false, reason: 'NO_WALLET' };
  if (!canHoldVaultKeys(wallet)) return { ok: false, reason: 'WALLET_NOT_SUPPORTED' };
  const network = vaultNetworkOf(wallet.network);
  if (!network || !isVaultNetwork(network)) return { ok: false, reason: 'NETWORK_CLOSED' };
  const keySource: KeySource = wallet.type === WalletType.Ledger ? 'ledger'
    : wallet.type === WalletType.Keystone ? 'keystone'
    : wallet.type === WalletType.Trezor ? 'trezor'
    : wallet.encryptionMethod === 'mpc' ? 'session' : wallet.encryptionMethod === 'prf' ? 'passkey' : 'password';
  return { ok: true, walletId: wallet.id, network, keySource };
}

/**
 * Whether the wallet may start a new vault (create one, or join one by invitation): its keys, on a
 * network open to new value. `networkOpen` is the release gate; a test hands in its own.
 *
 * `NETWORK_CLOSED` is a network this build has no vaults on (preview). `NETWORK_NOT_OPEN` is one it
 * has them on, not open to this wallet yet (mainnet while the staged release has not reached it, or
 * was switched off): the screen says so, and does not send the user to another network.
 */
export function createEligibility(
  wallet: EligibilityWallet | null | undefined,
  networkOpen: VaultNetworkGate = vaultNetworkOpenNow,
  deviceOpen: VaultKeyDeviceGate = newVaultKeyOpenNow,
): CreateEligibility {
  const keys = linkEligibility(wallet, deviceOpen);
  if (!keys.ok) return keys;
  return networkOpen(keys.network) ? keys : { ok: false, reason: 'NETWORK_NOT_OPEN' };
}

/**
 * The wallet's vault keys, and its device type open to new vault keys (`DEVICE_NOT_OPEN` while a
 * hardware wallet's flag is off). `deviceOpen` is the flag gate; a test hands in its own.
 */
export function linkEligibility(wallet: EligibilityWallet | null | undefined, deviceOpen: VaultKeyDeviceGate = newVaultKeyOpenNow): CreateEligibility {
  const keys = vaultKeyEligibility(wallet);
  if (!keys.ok) return keys;
  return deviceOpen(wallet?.type) ? keys : { ok: false, reason: 'DEVICE_NOT_OPEN' };
}
