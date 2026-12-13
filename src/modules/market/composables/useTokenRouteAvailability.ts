/**
 * Terminal routes the token drawer reads that answered "unavailable" (403/404/405/501: not
 * deployed here, or not granted). The contract in market-terminal-api.ts says hide and do not
 * retry, so once a route says so it is not asked again for this page's life, whichever token
 * the drawer opens next. A reload asks again.
 */
export type TokenInsightRoute = 'flows' | 'topTraders' | 'holders' | 'ownerOrders';

const unavailableRoutes = new Set<TokenInsightRoute>();

export function isTokenRouteUnavailable(route: TokenInsightRoute): boolean {
  return unavailableRoutes.has(route);
}

export function markTokenRouteUnavailable(route: TokenInsightRoute): void {
  unavailableRoutes.add(route);
}

/** Tests only. */
export function resetTokenRouteAvailability(): void {
  unavailableRoutes.clear();
}
