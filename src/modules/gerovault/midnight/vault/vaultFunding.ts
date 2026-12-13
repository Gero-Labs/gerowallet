/**
 * GeroVault on Midnight: why this wallet will not fund a vault, as reason codes.
 *
 * `MidnightFundingBlock` (`../contracts.ts`) is the coarse answer other pieces act on. The screen
 * needs to say exactly which condition failed, so the read model gives a finer
 * `MidnightFundingReason` for every failing condition, each mapped to the one block it belongs to.
 * Both lists are in a fixed order, so a screen lists them the same way every time.
 *
 * Each reason has copy under `gerovaultMidnight.vault.funding.reason.<code>`, each block under
 * `gerovaultMidnight.vault.funding.block.<code>`.
 *
 * The gate is about deposits only. A payout is the owners' own signed operation and never reads
 * it: owners can still pay out while a recovery is pending.
 */
import type { MidnightFundingBlock } from '../contracts';

/**
 * Every condition the deposit gate checks, in the order the screen lists them:
 * - `NOT_ACCEPTED`: the vault is a candidate on this device;
 * - `NETWORK_CLOSED`: not a network this wallet opens Midnight vaults on (`GEROVAULT_MIDNIGHT_NETWORKS`);
 * - `BUILD_UNKNOWN`: the record names no pinned build, or one not allowed on its network;
 * - `LIFECYCLE_DEPLOYING`, `LIFECYCLE_INCOMPLETE`: the record says the deployment is not complete;
 * - `LIFECYCLE_TEMPORARY`: recovered, the funds must move to a new vault (#1748);
 * - `LIFECYCLE_MOVED`: the funds moved to a successor; the old vault is only watched;
 * - `STATE_UNAVAILABLE`: no state read, so nothing on chain could be checked;
 * - `STATE_OTHER_VAULT`: the state read is of another network or contract than the record;
 * - `STATE_UNDECODED`: the state does not decode with the build's reader;
 * - `STATE_NETWORK_MISMATCH`: the contract's network word names another network than the record;
 * - `BUILD_NOT_MATCHED`: the client did not find the record's build in the deployed keys;
 * - `VERIFIER_KEYS_MISSING`: a circuit of the build has no verifier key on chain;
 * - `VERIFIER_KEYS_MISMATCHED`: a verifier key on chain is not the audited build's;
 * - `VERIFIER_KEYS_UNEXPECTED`: the contract has an operation the build does not have;
 * - `AUTHORITY_INTERIM`: the upgrade authority is still the deployer's interim key;
 * - `AUTHORITY_TEMPORARY`: the upgrade authority is the old owners' after a recovery;
 * - `AUTHORITY_DRIFT`: the upgrade authority is not the owners' upgrade keys at the owner threshold;
 * - `NOT_VERIFIED`: this device never verified the vault's configuration (imported by address);
 * - `CONFIG_CHANGED`: the configuration on chain is not the one this device verified; it stays
 *   closed until this device's user has verified the new configuration (`vaultReverify.ts`);
 * - `RECOVERY_PENDING`: guardians proposed new owners and the proposal can still apply. The
 *   contract's `deposit` does not look at a pending recovery, and `applyRecovery` needs no further
 *   approval between its two times: anyone can call it, and it replaces the owners. So a deposit
 *   made now may be under other owners minutes later, in a vault that is then temporary (#1748),
 *   which this gate already refuses to fund. Closed from the proposal until it is cancelled,
 *   withdrawn or can no longer apply (the read model's `recoveryAlert` is `pending`);
 * - `FIRST_PAYOUT_PENDING`: the vault would hold more than `MIDNIGHT_FIRST_PAYOUT_DRILL_LIMIT`
 *   before one threshold payout has landed (only for a deposit amount, `midnightDepositGate`).
 */
export const MIDNIGHT_FUNDING_REASONS = Object.freeze([
  'NOT_ACCEPTED',
  'NETWORK_CLOSED',
  'BUILD_UNKNOWN',
  'LIFECYCLE_DEPLOYING',
  'LIFECYCLE_INCOMPLETE',
  'LIFECYCLE_TEMPORARY',
  'LIFECYCLE_MOVED',
  'STATE_UNAVAILABLE',
  'STATE_OTHER_VAULT',
  'STATE_UNDECODED',
  'STATE_NETWORK_MISMATCH',
  'BUILD_NOT_MATCHED',
  'VERIFIER_KEYS_MISSING',
  'VERIFIER_KEYS_MISMATCHED',
  'VERIFIER_KEYS_UNEXPECTED',
  'AUTHORITY_INTERIM',
  'AUTHORITY_TEMPORARY',
  'AUTHORITY_DRIFT',
  'NOT_VERIFIED',
  'CONFIG_CHANGED',
  'RECOVERY_PENDING',
  'FIRST_PAYOUT_PENDING',
] as const);
export type MidnightFundingReason = (typeof MIDNIGHT_FUNDING_REASONS)[number];

/** `MidnightFundingBlock` as a runtime list, in the order a screen lists them. */
export const MIDNIGHT_FUNDING_BLOCKS = Object.freeze([
  'NOT_ACCEPTED',
  'UNKNOWN_BUILD',
  'NOT_READY',
  'TEMPORARY',
  'UPGRADE_KEYS_OUT_OF_STEP',
  'NOT_VERIFIED_HERE',
  'RECOVERY_PENDING',
  'FIRST_PAYOUT_PENDING',
] as const satisfies readonly MidnightFundingBlock[]);

/**
 * The block each reason belongs to. Decisions (w10, 2026-11-29):
 * - a closed network, a missing or foreign state read and an interim authority are `NOT_READY`:
 *   the vault may become fundable once the deployment completes or a good read arrives;
 * - anything that says the contract is not exactly the audited build (an undecodable state, a
 *   foreign network word, a missing build match, a mismatched or unexpected verifier key) is
 *   `UNKNOWN_BUILD`;
 * - a moved vault is `TEMPORARY`: it is the recovered vault whose funds have left;
 * - a pending recovery has a block of its own (decided 2026-11-29): the vault is not temporary
 *   yet, and owners who cancel in time reopen the gate.
 */
export const MIDNIGHT_FUNDING_REASON_BLOCK: Readonly<Record<MidnightFundingReason, MidnightFundingBlock>> = Object.freeze({
  NOT_ACCEPTED: 'NOT_ACCEPTED',
  NETWORK_CLOSED: 'NOT_READY',
  BUILD_UNKNOWN: 'UNKNOWN_BUILD',
  LIFECYCLE_DEPLOYING: 'NOT_READY',
  LIFECYCLE_INCOMPLETE: 'NOT_READY',
  LIFECYCLE_TEMPORARY: 'TEMPORARY',
  LIFECYCLE_MOVED: 'TEMPORARY',
  STATE_UNAVAILABLE: 'NOT_READY',
  STATE_OTHER_VAULT: 'NOT_READY',
  STATE_UNDECODED: 'UNKNOWN_BUILD',
  STATE_NETWORK_MISMATCH: 'UNKNOWN_BUILD',
  BUILD_NOT_MATCHED: 'UNKNOWN_BUILD',
  VERIFIER_KEYS_MISSING: 'NOT_READY',
  VERIFIER_KEYS_MISMATCHED: 'UNKNOWN_BUILD',
  VERIFIER_KEYS_UNEXPECTED: 'UNKNOWN_BUILD',
  AUTHORITY_INTERIM: 'NOT_READY',
  AUTHORITY_TEMPORARY: 'TEMPORARY',
  AUTHORITY_DRIFT: 'UPGRADE_KEYS_OUT_OF_STEP',
  NOT_VERIFIED: 'NOT_VERIFIED_HERE',
  CONFIG_CHANGED: 'NOT_VERIFIED_HERE',
  RECOVERY_PENDING: 'RECOVERY_PENDING',
  FIRST_PAYOUT_PENDING: 'FIRST_PAYOUT_PENDING',
});

/** Whether this wallet funds the vault, and if not, every reason why. */
export interface MidnightFundingGate {
  /** True only when `reasons` is empty. */
  readonly open: boolean;
  /** Every failing condition, in `MIDNIGHT_FUNDING_REASONS` order, each once. */
  readonly reasons: readonly MidnightFundingReason[];
  /** The blocks of `reasons`, in `MIDNIGHT_FUNDING_BLOCKS` order, each once. */
  readonly blocks: readonly MidnightFundingBlock[];
}

// Every member of the unions is listed.
type Missing<Union, Listed> = Exclude<Union, Listed>;
const allBlocks: Missing<MidnightFundingBlock, (typeof MIDNIGHT_FUNDING_BLOCKS)[number]> extends never ? true : false = true;
void allBlocks;

/** The gate for a set of failing conditions, in the fixed orders. */
export function fundingGate(failing: Iterable<MidnightFundingReason>): MidnightFundingGate {
  const found = new Set(failing);
  const reasons = MIDNIGHT_FUNDING_REASONS.filter(reason => found.has(reason));
  const blockSet = new Set(reasons.map(reason => MIDNIGHT_FUNDING_REASON_BLOCK[reason]));
  return Object.freeze({
    open: reasons.length === 0,
    reasons: Object.freeze(reasons),
    blocks: Object.freeze(MIDNIGHT_FUNDING_BLOCKS.filter(block => blockSet.has(block))),
  });
}

/** `gerovaultMidnight.vault.funding.reason.<code>`. */
export function fundingReasonCopyKey(reason: MidnightFundingReason): string {
  return `gerovaultMidnight.vault.funding.reason.${reason}`;
}

/** `gerovaultMidnight.vault.funding.block.<code>`. */
export function fundingBlockCopyKey(block: MidnightFundingBlock): string {
  return `gerovaultMidnight.vault.funding.block.${block}`;
}
