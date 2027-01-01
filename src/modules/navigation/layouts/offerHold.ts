/**
 * Pages on which the layout's self-opening offers wait (the wallet alerts offer, "Enjoying
 * Gero?"). They open a few seconds after a wallet is unlocked, whatever page is up by then, and on
 * a page where a transaction is reviewed and signed they covered the review and its tick box
 * (the developer tools' import review, preprod, 2026-12-22). They open once the user leaves the page.
 */
const HELD_ON: ReadonlySet<string> = new Set(['devTools']);

export function holdsOffers(routeName: unknown): boolean {
  return typeof routeName === 'string' && HELD_ON.has(routeName);
}
