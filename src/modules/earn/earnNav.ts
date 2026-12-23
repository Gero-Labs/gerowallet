/** The Earn page. It keeps the `/realfi` path it started with, so saved links and the usage counters stay valid. */
export const EARN_HOME = '/realfi';

/** Pages opened from Earn's cards: the menu shows Earn as the current page on each of them. */
const EARN_ROUTES: readonly string[] = [EARN_HOME, '/staking', '/cashback'];

export function isEarnRoute(path: string): boolean {
  return EARN_ROUTES.includes(path);
}
