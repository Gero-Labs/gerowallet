/**
 * The seam to a maintenance update's decoder. A `maintenance` request and the committee handover
 * of a `propose-owners` request carry a serialized ledger `MaintenanceUpdate`. The requests part
 * makes every check on what the update says; reading the ledger's bytes is the maintenance
 * piece's (`src/chains/midnight/vault/maintenance/`), which implements this interface with
 * `@midnightntwrk/ledger-v9`. `createMidnightVaultRequests` requires one, so no review can skip
 * the update.
 */
import type { Hex32, MidnightMaintenanceBody, MidnightVaultNetwork } from '@/modules/gerovault/midnight/contracts';

/** What a serialized `MaintenanceUpdate` says. */
export interface MidnightDecodedMaintenance {
  /** The contract the update is for. */
  readonly contract: Hex32;
  /** The committee counter it is signed at, decimal. */
  readonly counter: string;
  /** Its inserts (each verifier key named by circuit and SHA-256), removals and authority change. */
  readonly body: MidnightMaintenanceBody;
  /** The bytes the committee signs (`MidnightUpgradeApproval`). */
  readonly dataToSign: Uint8Array;
}

export interface MidnightMaintenanceDecoder {
  /** The update `update` (hex) names, or undefined when it is not a well-formed update of `network`. Never throws. */
  decode(update: string, network: MidnightVaultNetwork): Promise<MidnightDecodedMaintenance | undefined>;
}
