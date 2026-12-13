/**
 * Maintenance updates of a GeroVault Midnight contract on ledger 9 (`maintenanceUpdate.ts`), and
 * the requests part's decoder seam backed by it. Loads `@midnightntwrk/ledger-v9` (WASM): import
 * it in the background, where requests are reviewed and signed.
 */
import type { MidnightMaintenanceDecoder } from '@/shared/gerovault/midnight/requests/maintenance';
import { decodeMidnightMaintenanceUpdate } from './maintenanceUpdate';

export {
  MIDNIGHT_MAINTENANCE_KEY_VERSION,
  MIDNIGHT_MAINTENANCE_MAX_BYTES,
  MIDNIGHT_MAINTENANCE_MAX_COUNTER,
  MIDNIGHT_VERIFIER_KEY_HEADER,
  MidnightMaintenanceError,
  buildMidnightCommitteeHandover,
  buildMidnightCompletionUpdate,
  buildMidnightMaintenanceUpdate,
  decodeMidnightMaintenanceUpdate,
  midnightMaintenanceDataToSign,
  midnightOwnerCommittee,
  midnightVerifierKeySha256,
  readMidnightMaintenanceUpdate,
  signedMidnightMaintenanceUpdate,
  type MidnightBuiltMaintenance,
  type MidnightMaintenanceErrorCode,
  type MidnightMaintenanceUpdateSpec,
  type MidnightOnChainCommittee,
} from './maintenanceUpdate';

/** The ledger 9 decoder `createMidnightVaultRequests({ maintenance })` takes. */
export const midnightLedgerMaintenanceDecoder: MidnightMaintenanceDecoder = Object.freeze({
  decode: async (update: string, network: Parameters<MidnightMaintenanceDecoder['decode']>[1]) => decodeMidnightMaintenanceUpdate(update, network),
});
