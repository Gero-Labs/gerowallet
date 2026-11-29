/**
 * The lifecycle of a proposal (`PROTOCOL.md` 4.6), computed on each device from what it verified
 * itself and from what it reads on chain. Nothing here is taken from the relay.
 *
 *   collecting → ready → submitted → confirmed
 *   side exits: expired, stale, cancelled, conflict
 *
 * Pure: the clock and the chain facts come in as arguments.
 */

export type ProposalState = 'collecting' | 'ready' | 'submitted' | 'confirmed' | 'expired' | 'stale' | 'cancelled' | 'conflict';

/** What this device read on chain for one proposal. A field left out is not known (not read yet, or the read failed). */
export interface ProposalChainFacts {
  /** The proposal's transaction is on chain. */
  readonly confirmed?: boolean;
  /** Every input of the transaction is still in the vault's UTxO set. */
  readonly inputsUnspent?: boolean;
}

export interface LifecycleInput {
  /** Unix milliseconds, this device's clock. */
  readonly nowMs: number;
  /** The transaction's validity upper bound, unix seconds. */
  readonly expiresAt: number;
  readonly threshold: number;
  /** Valid owner witnesses this device holds, one per owner. */
  readonly signatures: number;
  /** A `cancel` from a device of the proposer's owner arrived. Advisory. */
  readonly cancelled: boolean;
  /** A second, different `freeze` arrived for the proposal id. */
  readonly conflict: boolean;
  /** This device submitted the transaction, or a `submitted` frame arrived. */
  readonly submitted: boolean;
  readonly chain?: ProposalChainFacts;
}

/**
 * The state shown for a proposal. In order: a conflict is never anything else; a transaction seen
 * on chain is confirmed whatever was said about it; a submitted one waits for the chain until it
 * expires; then a cancel, spent inputs and the expiry close it; otherwise it collects signatures.
 */
export function proposalState(input: LifecycleInput): ProposalState {
  if (input.conflict) return 'conflict';
  if (input.chain?.confirmed === true) return 'confirmed';
  const expired = input.nowMs >= input.expiresAt * 1000;
  // After the expiry a submission that this device cannot look up stays "submitted": it may be on chain.
  if (input.submitted && (!expired || input.chain?.confirmed === undefined)) return 'submitted';
  if (input.cancelled) return 'cancelled';
  if (input.chain?.inputsUnspent === false) return 'stale';
  if (expired) return 'expired';
  return input.signatures >= input.threshold ? 'ready' : 'collecting';
}

const CLOSED: readonly ProposalState[] = ['confirmed', 'expired', 'stale', 'cancelled', 'conflict'];

/** A closed proposal offers neither Sign nor Submit. */
export function isClosedState(state: ProposalState): boolean {
  return CLOSED.includes(state);
}

/** Honest devices offer Sign only while a proposal collects signatures or is ready. */
export function canSignIn(state: ProposalState): boolean {
  return state === 'collecting' || state === 'ready';
}

/** Submit is offered once the threshold is met and nothing closed the proposal. */
export function canSubmitIn(state: ProposalState): boolean {
  return state === 'ready';
}
