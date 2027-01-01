import type { Router } from 'vue-router';
import { trackUsage } from '@/services/usageCounters/trackUsage';

/** A Help Center address: the home, a topic, an article, the search or the updates. */
export function isHelpPath(path: string): boolean {
  return path === '/help' || path.startsWith('/help/');
}

/**
 * Counts a Help Center open once per visit: on arriving at a Help address from anywhere else, a page opened
 * on one included. Moving between Help pages is the same visit, and so is being sent to a pass-through
 * screen and back: a locked wallet's Help pages link to the unlock screen, which returns to the same page.
 *
 * Counted on the route, not when the page component is set up: HelpLayout swaps between the wallet's chrome
 * and the public page whenever the wallet locks, unlocks, logs in or finishes its first sync, and each swap
 * sets the page up again. A tab left on a Help page counted an open at every one of those.
 */
export function countHelpVisits(router: Router, opts: { passThrough?: readonly string[] } = {}): void {
  const passThrough = new Set(opts.passThrough ?? []);
  // Whether the last screen shown, pass-through screens aside, was a Help page.
  let inHelp = false;
  router.afterEach((to, _from, failure) => {
    if (failure || passThrough.has(to.path)) return;
    const help = isHelpPath(to.path);
    if (help && !inHelp) trackUsage({ type: 'feature_open', subject: 'help_open' });
    inHelp = help;
  });
}
