/**
 * The vault's governance proposals still waiting for signatures (the design canvas's "Waiting for
 * signatures" card and the "Proposed: Abstain · 1 of 2" pill on an open action): read from the
 * bundles this device holds, never from a memo, which is only the proposer's claim.
 *
 * A bundle names what it does in its own body: a vote (body key 19), a vote delegation, or a DRep
 * certificate of the vault. Anything else is not a governance proposal and is left out.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { parseUnsignedBundle } from '@/modules/gerovault/spend/bundle';
import type { ProposalDetail, ProposalView } from '@/modules/gerovault/proposals/proposalClient';
import type { VaultVote } from './drepModel';

export type GovIntent =
  | { readonly kind: 'vote'; readonly actionId: string; readonly vote: VaultVote }
  | { readonly kind: 'vote_delegate' }
  | { readonly kind: 'drep_register' }
  | { readonly kind: 'drep_update' }
  | { readonly kind: 'drep_retire' };

export interface PendingGovProposal {
  readonly proposalId: string;
  readonly intents: readonly GovIntent[];
  /** Owners whose signature this device holds. */
  readonly signed: number;
  readonly memo: string;
}

const VOTE_NAMES: Readonly<Record<number, VaultVote>> = { [Cardano.Vote.no]: 'no', [Cardano.Vote.yes]: 'yes', [Cardano.Vote.abstain]: 'abstain' };

/** What a transaction body does for the vault's governance; empty for any other body. Never throws. */
export function govIntentsOf(bodyCbor: string): GovIntent[] {
  let body: Cardano.TxBody;
  try {
    body = Serialization.TransactionBody.fromCbor(HexBlob(bodyCbor)).toCore();
  } catch {
    return [];
  }
  const intents: GovIntent[] = [];
  for (const procedure of body.votingProcedures ?? []) {
    for (const vote of procedure.votes) {
      const name = VOTE_NAMES[vote.votingProcedure.vote];
      if (name) intents.push({ kind: 'vote', actionId: `${String(vote.actionId.id)}#${vote.actionId.actionIndex}`, vote: name });
    }
  }
  for (const certificate of body.certificates ?? []) {
    switch (certificate.__typename) {
      case Cardano.CertificateType.VoteDelegation:
      case Cardano.CertificateType.VoteRegistrationDelegation:
        intents.push({ kind: 'vote_delegate' });
        break;
      case Cardano.CertificateType.RegisterDelegateRepresentative:
        intents.push({ kind: 'drep_register' });
        break;
      case Cardano.CertificateType.UpdateDelegateRepresentative:
        intents.push({ kind: 'drep_update' });
        break;
      case Cardano.CertificateType.UnregisterDelegateRepresentative:
        intents.push({ kind: 'drep_retire' });
        break;
      default:
        break;
    }
  }
  return intents;
}

/** A proposal that still waits: whole, not cancelled, not sent, not in conflict. */
export const isWaiting = (view: ProposalView): boolean => view.status === 'open' && !view.cancelled && !view.submitted;

/**
 * The waiting governance proposals of a vault, from its listing. `detail` reads one proposal (with
 * its bundle text); one that fails to read or does not parse is left out, never guessed at.
 */
export async function pendingGovProposals(
  views: readonly ProposalView[],
  owners: readonly string[],
  detail: (proposalId: string) => Promise<ProposalDetail>,
): Promise<PendingGovProposal[]> {
  const pending: PendingGovProposal[] = [];
  for (const view of views.filter(isWaiting)) {
    try {
      const text = (await detail(view.proposalId)).bundleText;
      if (!text) continue;
      const intents = govIntentsOf(parseUnsignedBundle(text).bodyCbor);
      if (intents.length === 0) continue;
      pending.push({ proposalId: view.proposalId, intents, signed: view.signed.filter(c => owners.includes(c)).length, memo: view.memo });
    } catch {
      // Not readable here: not shown.
    }
  }
  return pending;
}

/** The waiting proposal that votes on `actionId` (`<txHash>#<index>`), with its vote, or null. */
export function pendingVoteOn(pending: readonly PendingGovProposal[], actionId: string): { readonly proposal: PendingGovProposal; readonly vote: VaultVote } | null {
  for (const proposal of pending) {
    const intent = proposal.intents.find((i): i is Extract<GovIntent, { kind: 'vote' }> => i.kind === 'vote' && i.actionId === actionId.toLowerCase());
    if (intent) return { proposal, vote: intent.vote };
  }
  return null;
}
