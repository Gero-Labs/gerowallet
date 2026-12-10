/**
 * The dashboard card's market views that are not token tables (Orders, Pools, Large trades), and
 * the rule for leaving one that is not offered here. Pure: PortfolioPage supplies the state.
 */
import type { MarketViewState } from '@/modules/market/composables/useMarketViewAvailability';

export type MarketCardView = 'orders' | 'pools' | 'largeTrades';

export const MARKET_CARD_VIEWS: readonly MarketCardView[] = ['orders', 'pools', 'largeTrades'];

export function isMarketCardView(view: string | null | undefined): view is MarketCardView {
  return MARKET_CARD_VIEWS.includes(view as MarketCardView);
}

export interface MarketCardViewContext {
  /** False until the logged wallet is known: nothing is decided before. */
  walletKnown: boolean;
  mainnetCardano: boolean;
  /** The view's availability probe (useMarketViewAvailability().state), null when not asked yet. */
  state: MarketViewState | null;
}

/**
 * True when the card must leave `view` for its default view: a market card view off Cardano
 * mainnet, or one whose probe answered "unavailable". While the probe is still checking (or not
 * asked yet) the view is kept; a failed probe reads "available" and the view shows its own error.
 */
export function shouldLeaveMarketCardView(view: string, ctx: MarketCardViewContext): boolean {
  if (!isMarketCardView(view) || !ctx.walletKnown) return false;
  if (!ctx.mainnetCardano) return true;
  return ctx.state === 'unavailable';
}
