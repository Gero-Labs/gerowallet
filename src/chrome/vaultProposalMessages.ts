/**
 * The GeroVault proposal requests the background answers (`vaultProposalHandlers.ts`). Every one is
 * extension-page-only (`senderTrust.ts`): they open a proposal with this device's keys, sign with
 * the wallet's vault key behind its spending password, or speak for this device in a vault room on
 * gero-sync. Kept free of imports so `senderTrust.ts` can list them.
 */
export const VAULT_PROPOSAL_MESSAGES = [
  'GEROVAULT_PROPOSAL_LIST',
  'GEROVAULT_PROPOSAL_SYNC',
  'GEROVAULT_PROPOSAL_GET',
  'GEROVAULT_PROPOSAL_PROPOSE',
  'GEROVAULT_PROPOSAL_SIGN',
  'GEROVAULT_PROPOSAL_ADD_WITNESS',
  'GEROVAULT_PROPOSAL_REJECT',
  'GEROVAULT_PROPOSAL_CANCEL',
  'GEROVAULT_PROPOSAL_SUBMITTED',
  'GEROVAULT_PROPOSAL_ANNOUNCE_DREP_KEY',
  'GEROVAULT_PROPOSAL_LEAVE',
  'GEROVAULT_PROPOSAL_ACTIVITY',
  'GEROVAULT_PROPOSAL_EXPORT_ACTIVITY',
  'GEROVAULT_PROPOSAL_NOTES',
  'GEROVAULT_PROPOSAL_ADD_NOTE',
  // The vault's shared address book (GV-33), kept and shared by the same room service.
  'GEROVAULT_PROPOSAL_ADDRESS_BOOK_GET',
  'GEROVAULT_PROPOSAL_ADDRESS_BOOK_SET',
  'GEROVAULT_PROPOSAL_ADDRESS_BOOK_REMOVE',
] as const;

export type VaultProposalMessage = (typeof VAULT_PROPOSAL_MESSAGES)[number];
