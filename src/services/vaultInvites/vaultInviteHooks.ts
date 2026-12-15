// A seam between the push handler (notifyBackground / notifyPush) and the GeroVault invitation
// service, as announcementHooks is for announcements: the push side imports only this file, and
// vaultInviteBackground binds the real lookup. Until then a vault push shows the generic line.
import type { VaultPushLookup } from '@/services/notify/notifyPush';

export const vaultInviteHooks: {
  /** Fetch and open what a vault push points at, or null. */
  forPush: (t: string, setupId: string) => Promise<VaultPushLookup | null>;
  /** Send again whatever a binding exchange still owes (worker start, the daily alarm). */
  resume: () => Promise<void>;
  /** Whether the invitation (or its setup's approval) a bell row names still waits; null when unknown. */
  inboxNeedsYou: (ref: unknown) => Promise<boolean | null>;
} = {
  forPush: async () => null,
  resume: async () => undefined,
  inboxNeedsYou: async () => null,
};
