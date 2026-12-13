import type { DexOrder } from '@/api/market-terminal-api';

// Pure helpers over the order index's rows, shared by the token drawer's Orders tab
// (useTokenOrders) and the card's Orders view (useMarketViewOrders).

/** policy id + hex asset name; ADA (an empty policy id) is 'lovelace', the market list's key. */
export function assetUnit(policyId: string, assetName: string | null | undefined): string {
  return policyId ? policyId + (assetName || '') : 'lovelace';
}

/** An order's output reference, its identity across reads: 'txHash#index'. */
export function orderKey(order: Pick<DexOrder, 'txHash' | 'outputIndex'>): string {
  return `${order.txHash}#${order.outputIndex}`;
}

/** Open orders first; inside each group newest first. Returns a copy. */
export function sortOrders(orders: readonly DexOrder[]): DexOrder[] {
  return [...orders].sort((a, b) =>
    Number(b.status === 'OPEN') - Number(a.status === 'OPEN') || (b.blockTime || 0) - (a.blockTime || 0));
}
