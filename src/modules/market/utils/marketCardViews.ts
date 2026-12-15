/**
 * The dashboard card's market views that are not token tables (Liquidity, Orders, Pools, Large
 * trades), and the rule for leaving one that is not offered here. Pure: PortfolioPage supplies
 * the state.
 */
import type { MarketViewState } from '@/modules/market/composables/useMarketViewAvailability';

export type MarketCardView = 'liquidity' | 'orders' | 'pools' | 'largeTrades';

export const MARKET_CARD_VIEWS: readonly MarketCardView[] = ['liquidity', 'orders', 'pools', 'largeTrades'];

export function isMarketCardView(view: string | null | undefined): view is MarketCardView {
  return MARKET_CARD_VIEWS.includes(view as MarketCardView);
}

/** Every view the dashboard card can show, token tables included. */
export type CardChipView = 'holdings' | 'collectibles' | 'market' | 'watchlist' | MarketCardView;

/**
 * The card's chips, in order: Holdings, Liquidity (right after it), Collectibles, then the
 * mainnet-only Market, Watchlist, Orders, Pools and Large trades. A market card view is listed
 * only on Cardano mainnet and when `offered(view)` says its probe answered.
 */
export function cardChipViews(mainnetCardano: boolean, offered: (view: MarketCardView) => boolean): CardChipView[] {
  const has = (view: MarketCardView) => mainnetCardano && offered(view);
  const views: CardChipView[] = ['holdings'];
  if (has('liquidity')) views.push('liquidity');
  views.push('collectibles');
  if (mainnetCardano) {
    views.push('market', 'watchlist');
    (['orders', 'pools', 'largeTrades'] as const).forEach((view) => {
      if (has(view)) views.push(view);
    });
  }
  return views;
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
