import { describe, expect, it } from 'vitest';
import { cardChipViews, isMarketCardView, shouldLeaveMarketCardView } from './marketCardViews';

const mainnet = { walletKnown: true, mainnetCardano: true };

describe('market card views', () => {
  it('names the four card views and nothing else', () => {
    expect(isMarketCardView('liquidity')).toBe(true);
    expect(isMarketCardView('orders')).toBe(true);
    expect(isMarketCardView('pools')).toBe(true);
    expect(isMarketCardView('largeTrades')).toBe(true);
    expect(isMarketCardView('market')).toBe(false);
    expect(isMarketCardView('holdings')).toBe(false);
    expect(isMarketCardView(undefined)).toBe(false);
  });

  it('never leaves a token-table view', () => {
    expect(shouldLeaveMarketCardView('market', { walletKnown: true, mainnetCardano: false, state: 'unavailable' })).toBe(false);
    expect(shouldLeaveMarketCardView('holdings', { ...mainnet, state: 'unavailable' })).toBe(false);
  });

  it('decides nothing before the wallet is known', () => {
    expect(shouldLeaveMarketCardView('orders', { walletKnown: false, mainnetCardano: false, state: null })).toBe(false);
  });

  it('leaves a card view off Cardano mainnet at once', () => {
    expect(shouldLeaveMarketCardView('pools', { walletKnown: true, mainnetCardano: false, state: null })).toBe(true);
  });

  it('on mainnet, leaves only once the probe answered unavailable', () => {
    expect(shouldLeaveMarketCardView('largeTrades', { ...mainnet, state: null })).toBe(false);
    expect(shouldLeaveMarketCardView('largeTrades', { ...mainnet, state: 'checking' })).toBe(false);
    expect(shouldLeaveMarketCardView('largeTrades', { ...mainnet, state: 'available' })).toBe(false);
    expect(shouldLeaveMarketCardView('largeTrades', { ...mainnet, state: 'unavailable' })).toBe(true);
  });

  it('?view=liquidity: kept while checking or available, left when unavailable (no or only dust positions) or off mainnet', () => {
    expect(shouldLeaveMarketCardView('liquidity', { ...mainnet, state: 'checking' })).toBe(false);
    expect(shouldLeaveMarketCardView('liquidity', { ...mainnet, state: 'available' })).toBe(false);
    expect(shouldLeaveMarketCardView('liquidity', { ...mainnet, state: 'unavailable' })).toBe(true);
    expect(shouldLeaveMarketCardView('liquidity', { walletKnown: true, mainnetCardano: false, state: null })).toBe(true);
  });
});

describe('cardChipViews', () => {
  const offeredOnly = (...views: string[]) => (view: string) => views.includes(view);

  it('puts Liquidity right after Holdings when it is offered', () => {
    expect(cardChipViews(true, offeredOnly('liquidity', 'orders'))).toEqual(
      ['holdings', 'liquidity', 'collectibles', 'market', 'watchlist', 'orders'],
    );
  });

  it('has no Liquidity chip when it is not offered (no positions, or only dust)', () => {
    expect(cardChipViews(true, offeredOnly('pools'))).toEqual(['holdings', 'collectibles', 'market', 'watchlist', 'pools']);
  });

  it('offers no market view off Cardano mainnet, whatever the probes say', () => {
    expect(cardChipViews(false, () => true)).toEqual(['holdings', 'collectibles']);
  });
});
