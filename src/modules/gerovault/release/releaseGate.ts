/**
 * The release gate of vaults, as the pages read it: which networks are open to NEW value right now.
 *
 * - Preprod is open, as before.
 * - Mainnet is open only while the flag service says `isVaultsMainnetEnabled` is true (Stage 0, the
 *   team canary; turning it off is the kill switch). Until the flags have loaded, and whenever the
 *   service cannot be reached on a device that never had them, it is closed.
 * - Preview is closed.
 *
 * What the gate holds back is what puts value at risk: creating a vault, joining one by
 * invitation, importing a recovery package of a vault the chain has never seen, and this wallet's
 * own Send into a vault. It never holds back the way out: a vault the wallet already holds stays
 * on screen, and its owners still spend from it, sign, close it out and migrate it, and a backup
 * holder still claims (`isVaultNetwork` in `contracts.ts` is the only network check there). The
 * recovery of an existing vault with every Gero service off reads no flag at all.
 *
 * The background reads none of this: as with the GeroVault flag, the gate is the pages'.
 */
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { isVaultNetworkOpen, type VaultReleaseFlags } from '@/modules/gerovault/contracts';

/** The release flags as this page has them now. Reactive: a computed that calls it follows a flip. */
export function vaultReleaseFlags(): VaultReleaseFlags {
  return { isVaultsMainnetEnabled: featureFlagsStore.isVaultsMainnetEnabled() };
}

/** Whether `network` is open to new value right now. */
export function vaultNetworkOpenNow(network: unknown): boolean {
  return isVaultNetworkOpen(network, vaultReleaseFlags());
}

/** The gate as a dependency, so a test hands in its own. */
export type VaultNetworkGate = (network: unknown) => boolean;
