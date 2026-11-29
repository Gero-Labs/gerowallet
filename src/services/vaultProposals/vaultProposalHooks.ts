// A seam between the push handler (notifyBackground / notifyPush), the invitation service and the
// vault proposal service, as vaultInviteHooks is for invitations: the push side imports only this
// file, and vaultProposalBackground binds the real service. Until then a `vault_proposal` push
// shows the generic line, and nothing is joined.
import type { ProposalPushLookup } from './proposalService';

export const vaultProposalHooks: {
  /** Pull the room a `vault_proposal` push names and say what changed, or null. */
  forPush: (roomId: string, seq: number) => Promise<ProposalPushLookup | null>;
  /** Join and pull every room of this device (worker start, the daily alarm, a vault just saved). */
  resume: () => Promise<void>;
} = {
  forPush: async () => null,
  resume: async () => undefined,
};
