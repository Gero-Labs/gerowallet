/**
 * The Create route sits inside the router's `<keep-alive>`, so its page (and the flow it builds
 * once, in setup) outlives a visit. Entering it again keeps a draft nobody was invited to yet,
 * and starts a fresh page otherwise: after the vault was saved, when the setup was handed off to
 * Vaults (someone was invited or joined) and "Create vault" is pressed, when "Continue setup"
 * names another setup, or when another wallet is logged in.
 */

/** What the page on screen shows, as `GerovaultCreate` reports it. */
export interface CreateEntryState {
  /** The setup the page is bound to: the one it resumed, or its own once someone was invited. */
  setupId: string | undefined;
  /** Its vault is stored. */
  saved: boolean;
}

/** `?setup=<id>` of "Continue setup", or undefined when absent or malformed. */
export function setupQuery(value: unknown): string | undefined {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value) ? value : undefined;
}

/** True when entering the route with `next` must build a new page instead of showing `current`. */
export function restartsCreate(
  current: CreateEntryState & { walletId: number | undefined },
  next: { setupId: string | undefined; walletId: number | undefined },
): boolean {
  if (current.saved) return true;
  if (current.walletId !== next.walletId) return true;
  return (current.setupId ?? null) !== (next.setupId ?? null);
}
