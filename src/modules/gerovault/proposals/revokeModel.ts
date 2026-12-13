/**
 * Proposals that spend the same funds (GV-27). A vault transaction is valid only while every input
 * it names is unspent, so two proposals sharing an input exclude each other: whichever confirms
 * first, the other can never go through. A revoke is the deliberate case: a proposal that moves
 * nothing out of the vault but the fee, built to spend an input of the proposal it ends.
 *
 * All of it is read on this device, from the proposals' own inputs, the approval sheet and the
 * chain reader: nothing here takes a proposer's word for what a proposal does.
 */
import { displayLabel } from '@/shared/gerovault';
import type { SpendReview } from '@/modules/gerovault/spend/review';
import type { ProposalView } from './proposalClient';
import { chainFactsOf, type ProposalDisplayState, type ProposalRow, type VaultChainFacts } from './proposalModel';
import { shortTxId } from './proposalDisplay';

const refKey = (ref: { readonly txId: string; readonly index: number }): string => `${ref.txId}#${ref.index}`;

/**
 * States in which enough signatures could still put a proposal on chain, which is what a revoke
 * is for. A cancelled proposal is among them: cancelling only asks devices to stop. A submitted one
 * is not: a revoke would race a transaction that may already be in a block.
 */
const REVOCABLE: ReadonlySet<ProposalDisplayState> = new Set<ProposalDisplayState>(['collecting', 'ready', 'cancelled']);

/** States in which a proposal is still a live claim on its inputs. */
const LIVE: ReadonlySet<ProposalDisplayState> = new Set<ProposalDisplayState>(['receiving', 'collecting', 'ready', 'submitted', 'cancelled']);

/** An owner may revoke it: it could still confirm, and the chain reader says its inputs are all still in the vault. */
export function canRevoke(row: ProposalRow, chain: VaultChainFacts): boolean {
  // A record (GV-112) is past its validity or no longer followed here: there is nothing left to revoke.
  return row.view.archived !== true && REVOCABLE.has(row.state) && row.view.status === 'open' && (row.view.inputs?.length ?? 0) > 0
    && chainFactsOf(row.view, chain).inputsUnspent === true;
}

type InputRefs = NonNullable<ProposalView['inputs']>;

const sharesWith = (mine: ReadonlySet<string>, inputs: ProposalView['inputs']): boolean => (inputs ?? []).some(ref => mine.has(refKey(ref)));

/** The other proposals still live that share an input with `view`: if `view` confirms, none of them can go through. */
export function liveSharing(view: Pick<ProposalView, 'proposalId' | 'inputs'>, rows: readonly ProposalRow[]): ProposalRow[] {
  const mine = new Set((view.inputs ?? []).map(refKey));
  if (mine.size === 0) return [];
  return rows.filter(row => row.view.proposalId !== view.proposalId && LIVE.has(row.state) && sharesWith(mine, row.view.inputs));
}

/** The inputs of every live proposal but `except`, for the revoke builder to avoid. */
export function liveInputs(rows: readonly ProposalRow[], except: string): InputRefs[] {
  return rows
    .filter(row => row.view.proposalId !== except && LIVE.has(row.state))
    .map(row => row.view.inputs)
    .filter((inputs): inputs is InputRefs => Array.isArray(inputs) && inputs.length > 0);
}

/** The other proposals that spend one of the same inputs as `view`, in the order given. */
export function sharingInputs(view: Pick<ProposalView, 'proposalId' | 'inputs'>, others: readonly ProposalView[]): ProposalView[] {
  const mine = new Set((view.inputs ?? []).map(refKey));
  if (mine.size === 0) return [];
  return others.filter(other => other.proposalId !== view.proposalId && sharesWith(mine, other.inputs));
}

/** A proposal as a note names it: the proposer's note (a claim, isolated), else its short transaction id. */
export function proposalLabel(view: Pick<ProposalView, 'memo' | 'txId' | 'proposalId'>): string {
  return view.memo ? displayLabel(view.memo) : shortTxId(view.txId ?? view.proposalId);
}

/**
 * The sheet's own reading: every output returns to the vault and the body does nothing with its
 * stake, so only the fee leaves it. A staking proposal also sends everything back as change, and is
 * not a revoke (GV-31).
 */
export function movesNothing(review: SpendReview | null | undefined): boolean {
  if (review?.status !== 'ready' || review.outputs.length === 0 || !review.outputs.every(output => output.kind === 'change')) return false;
  // A review read before staking existed has no `stake`: it stakes nothing.
  const stake = review.stake as typeof review.stake | undefined;
  const votes = review.votes as typeof review.votes | undefined;
  return (!stake || (stake.certificates.length === 0 && stake.withdrawnLovelace === 0n)) && (votes?.length ?? 0) === 0;
}

/**
 * The proposal that spent the funds of a closed one, when this device knows it: one that shares an
 * input and was sent. `undefined` when the funds moved some other way.
 */
export function spentBy(view: Pick<ProposalView, 'proposalId' | 'inputs'>, others: readonly ProposalView[]): ProposalView | undefined {
  return sharingInputs(view, others).find(other => other.submitted);
}
