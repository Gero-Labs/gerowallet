import { START_LOCATION, type Router } from 'vue-router';
import type { UsageSource } from './usageCatalogue';

/**
 * How the screen now shown was reached, for the anonymous usage counters (`USAGE_SOURCES`). One word, worked
 * out from the page's own navigation and nothing else: no address, no route name and no query leaves here.
 *
 * - `direct`: the page was opened at this address: a new tab, a reload, a restored tab, a link from outside.
 * - `menu`, `search`: the menu or the search said so right before navigating (`markUsageSource`).
 * - `history`: the browser's back or forward, or the address changed under the page.
 * - `link`: any other navigation inside the wallet.
 *
 * A navigation that only changes the query keeps the source, and so does one that leaves a pass-through path
 * (the unlock screen): being sent there and back is not how the screen was reached.
 */

/** A mark older than this did not lead to the navigation now finishing. */
export const SOURCE_MARK_MS = 2000;

let current: UsageSource = 'direct';
let mark: { source: 'menu' | 'search'; at: number } | null = null;
let popped = false;

/** The menu and the search call this right before they navigate. */
export function markUsageSource(source: 'menu' | 'search'): void {
  mark = { source, at: Date.now() };
}

export function usageSource(): UsageSource {
  return current;
}

/** Follows `router`. Install it before any hook that counts on arrival, so the count carries the new source. */
export function installUsageSource(router: Router, opts: { passThrough?: readonly string[] } = {}): void {
  const passThrough = new Set(opts.passThrough ?? []);
  current = 'direct';
  mark = null;
  popped = false;
  // The history tells its listeners only of moves it did not start itself: back, forward, an address change.
  router.options.history.listen(() => { popped = true; });
  router.afterEach((to, from, failure) => {
    const marked = mark && Date.now() - mark.at <= SOURCE_MARK_MS ? mark.source : null;
    const pop = popped;
    mark = null;
    popped = false;
    if (failure) return;
    if (from === START_LOCATION) { current = 'direct'; return; }
    if (to.path === from.path || passThrough.has(from.path)) return;
    current = marked ?? (pop ? 'history' : 'link');
  });
}
