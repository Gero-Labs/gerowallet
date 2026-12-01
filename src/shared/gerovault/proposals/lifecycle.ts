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
  /**
   * The vault's UTxO set holds an output of this very transaction (its change): the provider that
   * reported the inputs spent already shows what spent them. Not proof (the confirmed lookup is),
   * but never a reason to call the proposal stale.
   */
  readonly outputSeen?: boolean;
  /**
   * How long ago this device saw the inputs go from unspent to spent (ms), when it saw that happen.
   * A provider that answers for the UTxO set first and for the transaction a little later makes a
   * just-sent proposal look stale; within `SUBMITTED_GRACE_MS` it is shown as submitted instead.
   */
  readonly spentForMs?: number;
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
  /** This device submitted the transaction, or a `submitted` frame arrived. A hint: the chain decides. */
  readonly submitted: boolean;
  /** When that happened on this device's clock (ms); absent when not known. */
  readonly submittedAtMs?: number;
  readonly chain?: ProposalChainFacts;
}

/** How long a `submitted` the chain does not confirm keeps Sign and Submit away. */
export const SUBMITTED_GRACE_MS = 5 * 60 * 1000;

/**
 * The state shown for a proposal. In order: a conflict is never anything else; a transaction seen
 * on chain is confirmed whatever was said about it; a `submitted` is a hint, so it waits for the
 * chain only for a short grace (or while the chain cannot be read), and after that a transaction the
 * chain does not hold is offered for signing and sending again; then a cancel, spent inputs (only
 * once the chain said the transaction is not on it) and the expiry close it; otherwise it collects
 * signatures.
 */
export function proposalState(input: LifecycleInput): ProposalState {
  if (input.conflict) return 'conflict';
  if (input.chain?.confirmed === true) return 'confirmed';
  const expired = input.nowMs >= input.expiresAt * 1000;
  if (input.submitted) {
    // A submission this device cannot look up stays "submitted": it may be on chain.
    if (input.chain?.confirmed === undefined) return 'submitted';
    const waiting = input.submittedAtMs === undefined || input.nowMs - input.submittedAtMs < SUBMITTED_GRACE_MS;
    if (waiting && !expired) return 'submitted';
  }
  if (input.cancelled) return 'cancelled';
  // Spent inputs alone say nothing while the transaction itself may be what spent them: its own
  // output at the vault, or a spend this device just watched happen, waits for the lookup.
  if (input.chain?.inputsUnspent === false && input.chain.confirmed === false) {
    const justSpent = input.chain.spentForMs !== undefined && input.chain.spentForMs < SUBMITTED_GRACE_MS;
    if ((input.chain.outputSeen === true || justSpent) && !expired) return 'submitted';
    return 'stale';
  }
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
