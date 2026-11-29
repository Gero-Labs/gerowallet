/**
 * GeroVault on Midnight, the vaults home, the vault screen and its tabs (src/modules/gerovault/midnight/vault/): English.
 *
 * - Keys start with `gerovaultMidnight.vault.`.
 * - Spread once into `us.ts`: add keys here, never there.
 * - `vault.es.ts` and `vault.de.ts` carry the same keys (`i18n.parity.spec.ts`).
 * - Data only, literal strings: `scripts/i18n-compiler.mjs` reads this file without running it.
 */
export default {
  'gerovaultMidnight.vault.funding.reason.NOT_ACCEPTED': 'You have not accepted this vault yet. Review and accept it before you deposit.',
  'gerovaultMidnight.vault.funding.reason.NETWORK_CLOSED': 'Midnight vaults are not available on this network yet.',
  'gerovaultMidnight.vault.funding.reason.BUILD_UNKNOWN': 'This vault runs a contract version Gero does not recognize on this network.',
  'gerovaultMidnight.vault.funding.reason.LIFECYCLE_DEPLOYING': 'This vault is still being set up on the network.',
  'gerovaultMidnight.vault.funding.reason.LIFECYCLE_INCOMPLETE': 'The setup of this vault is not finished yet.',
  'gerovaultMidnight.vault.funding.reason.LIFECYCLE_TEMPORARY': 'This vault was recovered. Move its funds to a new vault instead of adding more.',
  'gerovaultMidnight.vault.funding.reason.LIFECYCLE_MOVED': 'The funds of this vault have moved to a new vault. Deposit there instead.',
  'gerovaultMidnight.vault.funding.reason.STATE_UNAVAILABLE': 'Gero could not read this vault from the network, so it cannot check it. Try again when you are online.',
  'gerovaultMidnight.vault.funding.reason.STATE_OTHER_VAULT': 'What Gero read from the network belongs to another vault. Check again.',
  'gerovaultMidnight.vault.funding.reason.STATE_UNDECODED': 'Gero cannot read the contract at this address as a vault of its version.',
  'gerovaultMidnight.vault.funding.reason.STATE_NETWORK_MISMATCH': 'The contract at this address was set up for another network.',
  'gerovaultMidnight.vault.funding.reason.BUILD_NOT_MATCHED': 'The contract at this address is not the contract version this vault should run.',
  'gerovaultMidnight.vault.funding.reason.VERIFIER_KEYS_MISSING': 'Part of the vault contract is not on the network yet.',
  'gerovaultMidnight.vault.funding.reason.VERIFIER_KEYS_MISMATCHED': 'Part of the vault contract on the network differs from the version Gero checked.',
  'gerovaultMidnight.vault.funding.reason.VERIFIER_KEYS_UNEXPECTED': 'The vault contract on the network has an operation the checked version does not have.',
  'gerovaultMidnight.vault.funding.reason.AUTHORITY_INTERIM': 'Only the person who set up this vault can still change its contract. This passes to the owners when the setup is finished.',
  'gerovaultMidnight.vault.funding.reason.AUTHORITY_TEMPORARY': 'After the recovery, the previous owners can still change this contract. Move the funds to a new vault.',
  'gerovaultMidnight.vault.funding.reason.AUTHORITY_DRIFT': "The keys that can change this contract are not the owners' keys and approval count.",
  'gerovaultMidnight.vault.funding.reason.NOT_VERIFIED': 'You have not verified the owners and settings of this vault on this device.',
  'gerovaultMidnight.vault.funding.reason.CONFIG_CHANGED': 'The owners or settings of this vault are no longer the ones you verified on this device. Verify them again.',
  'gerovaultMidnight.vault.funding.reason.RECOVERY_PENDING': 'A recovery is pending. If it goes through, the proposed owners control this vault and everything in it. You can deposit again once it is cancelled or has expired.',
  'gerovaultMidnight.vault.funding.reason.FIRST_PAYOUT_PENDING': 'Until the owners have made one payout from this vault, it can hold at most 10 NIGHT.',
  'gerovaultMidnight.vault.funding.block.NOT_ACCEPTED': 'Not accepted on this device',
  'gerovaultMidnight.vault.funding.block.UNKNOWN_BUILD': 'Contract version not recognized',
  'gerovaultMidnight.vault.funding.block.NOT_READY': 'Not ready',
  'gerovaultMidnight.vault.funding.block.TEMPORARY': 'Recovered vault',
  'gerovaultMidnight.vault.funding.block.UPGRADE_KEYS_OUT_OF_STEP': 'Contract change keys out of step with the owners',
  'gerovaultMidnight.vault.funding.block.NOT_VERIFIED_HERE': 'Not verified on this device',
  'gerovaultMidnight.vault.funding.block.RECOVERY_PENDING': 'Recovery pending',
  'gerovaultMidnight.vault.funding.block.FIRST_PAYOUT_PENDING': 'Waiting for a first payout',
};
