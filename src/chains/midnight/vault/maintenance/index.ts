/**
 * Maintenance updates of a GeroVault Midnight contract on ledger 9 (`maintenanceUpdate.ts`), and
 * the requests part's rebuilder seam backed by it. Loads `@midnightntwrk/ledger-v9` (WASM): import
 * it in the background, where requests are reviewed and signed.
 */
import type { MidnightMaintenanceRebuilder } from '@/shared/gerovault/midnight/requests/maintenance';
import { rebuildMidnightMaintenance } from './maintenanceUpdate';

export {
  MIDNIGHT_MAINTENANCE_KEY_VERSION,
  MIDNIGHT_MAINTENANCE_MAX_BYTES,
  MIDNIGHT_MAINTENANCE_MAX_COUNTER,
  MIDNIGHT_VERIFIER_KEY_HEADER,
  MidnightMaintenanceError,
  buildMidnightCommitteeHandover,
  buildMidnightCompletionUpdate,
  buildMidnightMaintenanceUpdate,
  buildMidnightRequestMaintenance,
  decodeMidnightMaintenanceUpdate,
  midnightMaintenanceDataToSign,
  midnightOwnerCommittee,
  midnightVerifierKeySha256,
  readMidnightMaintenanceUpdate,
  rebuildMidnightMaintenance,
  signedMidnightMaintenanceUpdate,
  type MidnightBuiltMaintenance,
  type MidnightMaintenanceErrorCode,
  type MidnightMaintenanceUpdateSpec,
  type MidnightOnChainCommittee,
} from './maintenanceUpdate';

/**
 * The ledger 9 rebuilder `createMidnightVaultRequests({ maintenance })` takes: every review,
 * request and approval check builds the update itself, from the pinned build.
 */
export const midnightLedgerMaintenanceRebuilder: MidnightMaintenanceRebuilder = Object.freeze({
  rebuild: rebuildMidnightMaintenance,
});
