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
