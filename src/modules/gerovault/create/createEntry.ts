/**
 * The Create route sits inside the router's `<keep-alive>`, so its page (and the flow it builds
 * once, in setup) outlives a visit. Entering it again keeps a draft nobody was invited to yet,
 * and starts a fresh page otherwise: after the vault was saved, when the setup was handed off to
 * Vaults (someone was invited or joined) and "Create vault" is pressed, when "Continue setup"
 * names another setup, when "Change owners" names another change (GV-110), or when another wallet
 * is logged in.
 */

/** What the page on screen shows, as `GerovaultCreate` reports it. */
export interface CreateEntryState {
  /** The setup the page is bound to: the one it resumed, or its own once someone was invited. */
  setupId: string | undefined;
  /** Its vault is stored. */
  saved: boolean;
  /** The change of owners the page builds the new vault for (`successorQuery`), if any. */
  successor?: string;
}

/** `?setup=<id>` of "Continue setup", or undefined when absent or malformed. */
export function setupQuery(value: unknown): string | undefined {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value) ? value : undefined;
}

const HEX32 = /^[0-9a-f]{64}$/;

/**
 * The change of owners of `?successor=<vaultId>&from=<walletId>&change=<plan>` (GV-110) as one key,
 * or undefined when absent or malformed. The page reads each part again before using it.
 */
export function successorQuery(query: Record<string, unknown>): string | undefined {
  const { successor, from, change } = query;
  if (typeof successor !== 'string' || !HEX32.test(successor) || typeof change !== 'string') return undefined;
  if (from !== undefined && (typeof from !== 'string' || !/^[1-9]\d{0,15}$/.test(from))) return undefined;
  return `${successor}|${from ?? ''}|${change}`;
}

/** True when entering the route with `next` must build a new page instead of showing `current`. */
export function restartsCreate(
  current: CreateEntryState & { walletId: number | undefined },
  next: { setupId: string | undefined; walletId: number | undefined; successor?: string },
): boolean {
  if (current.saved) return true;
  if (current.walletId !== next.walletId) return true;
  // Another change of owners (or none after one): never the old draft with the other vault's terms.
  if ((current.successor ?? null) !== (next.successor ?? null)) return true;
  return (current.setupId ?? null) !== (next.setupId ?? null);
}
