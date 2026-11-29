/**
 * The seam to a maintenance update's decoder. A `maintenance` request and the committee handover
 * of a `propose-owners` request carry a ledger `MaintenanceUpdate`. ledger-v9 gives that class no
 * serialization of its own, so the bytes are an unproven ledger 9 transaction of the vault's
 * network whose only content is the update (the carrier `src/chains/midnight/vault/maintenance/`
 * builds and reads). The requests part makes every check on what the update says; reading the
 * ledger's bytes is the maintenance piece's, which implements this interface with
 * `@midnightntwrk/ledger-v9` (`midnightLedgerMaintenanceDecoder`). `createMidnightVaultRequests`
 * requires one, so no review can skip the update.
 */
import type { Hex32, MidnightMaintenanceBody, MidnightVaultNetwork } from '@/modules/gerovault/midnight/contracts';

/** What a carried `MaintenanceUpdate` says. */
export interface MidnightDecodedMaintenance {
  /** The contract the update is for (`MaintenanceUpdate.address`). */
  readonly contract: Hex32;
  /**
   * The committee counter it is valid against (`MaintenanceUpdate.counter`), decimal: the one on
   * chain when it applies. Applying it raises the chain's counter by one, and a committee it
   * installs carries that next value (the reader refuses any other).
   */
  readonly counter: string;
  /** Its inserts (each verifier key named by circuit and SHA-256), removals and authority change. */
  readonly body: MidnightMaintenanceBody;
  /** The bytes the committee signs (`MidnightUpgradeApproval`). */
  readonly dataToSign: Uint8Array;
}

export interface MidnightMaintenanceDecoder {
  /** The update the carrier `update` (hex) holds, or undefined when it is not a well-formed carrier of `network`. Never throws. */
  decode(update: string, network: MidnightVaultNetwork): Promise<MidnightDecodedMaintenance | undefined>;
}
