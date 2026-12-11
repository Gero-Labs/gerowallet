/**
 * Which of the card's market views to offer: `orders`, `pools`, `largeTrades` and `liquidity`.
 *
 * Each is found out lazily, with the cheapest request its route takes (one row), once per page
 * session and per scope (the owner key hash for orders, the stake address for liquidity, the
 * network for the market-wide views), and never on a wallet other than Cardano mainnet.
 *
 *   ready        → show
 *   unavailable  → hide (the route is not deployed or not granted here; not asked again)
 *   rejected     → show: the view renders its own error state and its own retry
 *
 * Liquidity reads as available only when the wallet has at least one position worth listing
 * (LIQUIDITY_DUST_MIN_ADA or more). A failed read hides it too: the chip is offered only for
 * positions the view can show.
 * Until a probe answers, its view reads false (hidden).
 */
import { computed, reactive, watch, type ComputedRef } from 'vue';
import terminalApi, { type MarketReadResult } from '@/api/market-terminal-api';
import { walletStore } from '@/stores/walletStore';
import { isMarketViewWallet } from './useMarketViewTokens';
import { ownerKeyHash } from './useMarketViewOrders';
import { hasListedPosition, loadWalletLiquidity } from './useMarketViewLiquidity';
import { LARGE_TRADE_THRESHOLDS } from './useMarketViewLargeTrades';

export type MarketViewKey = 'orders' | 'pools' | 'largeTrades' | 'liquidity';
export type MarketViewState = 'checking' | 'available' | 'unavailable';

const states = reactive<Record<string, MarketViewState>>({});
const MARKET_SCOPE = 'mainnet';

/** Test hook: forget every probe of this page session. */
export function resetMarketViewAvailability(): void {
  for (const key of Object.keys(states)) delete states[key];
}

function stateOf(result: MarketReadResult<unknown>): MarketViewState {
  return result.state === 'unavailable' ? 'unavailable' : 'available';
}

const probes: Record<MarketViewKey, (scope: string) => Promise<MarketViewState>> = {
  orders: async scope => stateOf(await terminalApi.getOwnerOrders(scope, { page: 0, size: 1 })),
  pools: async () => stateOf(await terminalApi.getPoolStats({ window: '24h', limit: 1 })),
  largeTrades: async () => stateOf(await terminalApi.getRecentSwaps({ minAda: LARGE_TRADE_THRESHOLDS[0], limit: 1 })),
  liquidity: async (scope) => {
    const result = await loadWalletLiquidity(scope);
    return result.state === 'ready' && hasListedPosition(result.positions) ? 'available' : 'unavailable';
  },
};

/**
 * Probes wait this long after the card mounts. gero-backend's Nexus proxy allows each IP 10 reads
 * a second, and the dashboard's own first reads (ADA price, the token price list, the wallet's
 * history) fill most of that second; four probes on top pushed the price list past the limit.
 */
export const MARKET_VIEW_PROBE_DELAY_MS = 2_000;

function probe(view: MarketViewKey, scope: string): void {
  const key = `${view}:${scope}`;
  if (states[key]) return;
  states[key] = 'checking';
  setTimeout(() => {
    probes[view](scope).then(
      (state) => { states[key] = state; },
      // A real failure (network, 5xx): show the view, which renders its own error state. Not
      // liquidity: its view has no error state, so a failed read offers no chip.
      () => { states[key] = view === 'liquidity' ? 'unavailable' : 'available'; },
    );
  }, MARKET_VIEW_PROBE_DELAY_MS);
}

export function useMarketViewAvailability(): Record<MarketViewKey, ComputedRef<boolean>> & {
  state: (view: MarketViewKey) => MarketViewState | null;
} {
  const eligible = computed(() => isMarketViewWallet());
  const scopes = computed<Record<MarketViewKey, string>>(() => ({
    orders: eligible.value ? ownerKeyHash() : '',
    liquidity: eligible.value ? walletStore.loggedWallet?.stakeAddress || '' : '',
    pools: eligible.value ? MARKET_SCOPE : '',
    largeTrades: eligible.value ? MARKET_SCOPE : '',
  }));

  watch(scopes, (next) => {
    (Object.keys(next) as MarketViewKey[]).forEach((view) => {
      if (next[view]) probe(view, next[view]);
    });
  }, { immediate: true });

  const state = (view: MarketViewKey): MarketViewState | null => {
    const scope = scopes.value[view];
    return scope ? states[`${view}:${scope}`] ?? null : null;
  };
  const shown = (view: MarketViewKey) => computed(() => state(view) === 'available');

  return {
    orders: shown('orders'),
    pools: shown('pools'),
    largeTrades: shown('largeTrades'),
    liquidity: shown('liquidity'),
    state,
  };
}
