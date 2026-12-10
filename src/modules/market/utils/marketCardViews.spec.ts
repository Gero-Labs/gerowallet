import { describe, expect, it } from 'vitest';
import { isMarketCardView, shouldLeaveMarketCardView } from './marketCardViews';

const mainnet = { walletKnown: true, mainnetCardano: true };

describe('market card views', () => {
  it('names the three card views and nothing else', () => {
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
});
