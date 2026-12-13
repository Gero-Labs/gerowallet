import { describe, expect, it } from 'vitest';
import { LARGE_TRADE_ADA, formatDexLabel, isLargeTrade, organicShareOf, shortenAddress } from './useTokenInsightFormat';

describe('token insight display helpers', () => {
  it('marks a trade large from 10,000 ADA', () => {
    expect(LARGE_TRADE_ADA).toBe(10_000);
    expect(isLargeTrade(10_000)).toBe(true);
    expect(isLargeTrade(9_999.99)).toBe(false);
    expect(isLargeTrade(null)).toBe(false);
    expect(isLargeTrade(Number.NaN)).toBe(false);
  });

  it('gives the organic share of the volume, or null without a volume', () => {
    expect(organicShareOf(50, 200)).toBe(0.25);
    expect(organicShareOf(300, 200)).toBe(1);
    expect(organicShareOf(50, 0)).toBeNull();
    expect(organicShareOf(undefined, 200)).toBeNull();
  });

  it('names DEXs and cuts long addresses', () => {
    expect(formatDexLabel('MINSWAP_V2')).toBe('MINSWAP  V2');
    expect(formatDexLabel(null)).toBe('—');
    expect(shortenAddress('stake1' + 'x'.repeat(40) + 'abcdef')).toBe('stake1xxxx…abcdef');
    expect(shortenAddress('$short')).toBe('$short');
  });
});
