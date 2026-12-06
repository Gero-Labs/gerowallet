// A seam between the push handler (notifyBackground / notifyPush), the invitation service and the
// vault proposal service, as vaultInviteHooks is for invitations: the push side imports only this
// file, and vaultProposalBackground binds the real service. Until then a `vault_proposal` push
// shows the generic line, and nothing is joined.
import type { ProposalPushLookup, ProposalReminder, WaitingProposal } from './proposalService';

export const vaultProposalHooks: {
  /** Pull the room a `vault_proposal` push names and say what changed, or null. */
  forPush: (roomId: string, seq: number) => Promise<ProposalPushLookup | null>;
  /** Join and pull every room of this device (worker start, the daily alarm, a vault just saved). */
  resume: () => Promise<void>;
  /** The open requests that ask something of this device's owner, or null when that cannot be told (GV-30). */
  waiting: () => Promise<WaitingProposal[] | null>;
  /** The repeat reminders due now, each given once (GV-30). */
  reminders: () => Promise<ProposalReminder[]>;
  /**
   * Bound by the notify side: the bell's vault request rows are held to `waiting` (a request this
   * owner signed, rejected, or that closed leaves "Needs you"). Run after every proposal operation.
   */
  settle: () => Promise<void>;
  /** Whether a bell row still waits for this device's owner; null when unknown (the row stays). */
  inboxNeedsMe: (vaultId: unknown, proposalId: unknown, governance: boolean) => Promise<boolean | null>;
  /** The vault a room belongs to on this device, or null. */
  vaultOfRoom: (roomId: unknown) => Promise<string | null>;
} = {
  forPush: async () => null,
  resume: async () => undefined,
  waiting: async () => null,
  reminders: async () => [],
  settle: async () => undefined,
  inboxNeedsMe: async () => null,
  vaultOfRoom: async () => null,
};

/**
 * A vault store whose writes join the vault's room (PROTOCOL 3: a device joins after saving or
 * storing a vault and after `final`): after a candidate is added, a vault accepted or its record
 * updated (the final manifest among them), `resume` runs. Never awaited and never fatal: the
 * write's own result is what the caller gets.
 */
export function joiningRooms<S extends { addCandidate: (...args: never[]) => Promise<unknown>; accept: (...args: never[]) => Promise<unknown>; update: (...args: never[]) => Promise<unknown> }>(
  store: S,
  resume: () => Promise<void> = () => vaultProposalHooks.resume(),
): S {
  const then = <F extends (...args: never[]) => Promise<unknown>>(write: F): F => (async (...args: Parameters<F>) => {
    const result = await write(...args);
    void resume().catch(() => undefined);
    return result;
  }) as unknown as F;
  return { ...store, addCandidate: then(store.addCandidate), accept: then(store.accept), update: then(store.update) };
}

/**
 * The keyless store (GV-153) with the same effect: a viewer's or proposer's vault kept, or its
 * number confirmed, makes the worker join its room now rather than at the next sync.
 */
export function joiningKeylessRooms<S extends { add: (...args: never[]) => Promise<unknown>; update: (...args: never[]) => Promise<unknown> }>(
  store: S,
  resume: () => Promise<void> = () => vaultProposalHooks.resume(),
): S {
  const then = <F extends (...args: never[]) => Promise<unknown>>(write: F): F => (async (...args: Parameters<F>) => {
    const result = await write(...args);
    void resume().catch(() => undefined);
    return result;
  }) as unknown as F;
  return { ...store, add: then(store.add), update: then(store.update) };
}
