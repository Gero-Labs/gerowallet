import { describe, expect, it } from 'vitest';
import type { AssetFlow, DexSwap } from '@/api/market-terminal-api';
import {
  changeFromPastPrice,
  firstKnown,
  indexFlows,
  indexRsi,
  largestTrades,
  nativeChangesFromRate,
  organicShareOf,
  rsiZone,
  signedAdaText,
  topInflows,
} from './marketTableMetrics';

const flow = (assetId: string | null, netFlowAda: number, over: Partial<AssetFlow> = {}): AssetFlow => ({
  assetId, netFlowAda, buyVolumeAda: 0, sellVolumeAda: 0, buys: 0, sells: 0, buyers: 3, sellers: 2, bySize: [], ...over,
});

const swap = (assetId: string, volumeAda: number | null): DexSwap => ({ assetId, volumeAda } as DexSwap);

describe('organicShareOf', () => {
  it('is organic volume over total volume, as a fraction', () => {
    expect(organicShareOf(250, 1000)).toBe(0.25);
    expect(organicShareOf(0, 1000)).toBe(0);
  });

  it('is unknown (null) on zero volume, missing figures and non-finite values', () => {
    expect(organicShareOf(0, 0)).toBeNull();
    expect(organicShareOf(10, 0)).toBeNull();
    expect(organicShareOf(undefined, 100)).toBeNull();
    expect(organicShareOf(10, null)).toBeNull();
    expect(organicShareOf(Number.NaN, 100)).toBeNull();
    expect(organicShareOf(-1, 100)).toBeNull();
  });

  it('never goes above 100 %', () => {
    expect(organicShareOf(1010, 1000)).toBe(1);
  });
});

describe('ADA changes from past prices', () => {
  it('reads the currency-rate figures as prices, not percentages', () => {
    expect(changeFromPastPrice(1.1, 1)).toBeCloseTo(10);
    expect(changeFromPastPrice(0.5, 1)).toBeCloseTo(-50);
    expect(nativeChangesFromRate({ adaUsd: 0.6, adaUsd24H: 0.59, adaUsd7D: 0.5, adaUsd30D: 0.75, rates: {} }))
      .toEqual({ change7d: expect.closeTo(20, 6), change30d: expect.closeTo(-20, 6) });
  });

  it('leaves a change unknown when a price is missing or zero', () => {
    expect(changeFromPastPrice(1, 0)).toBeNull();
    expect(changeFromPastPrice(null, 1)).toBeNull();
    expect(nativeChangesFromRate({ adaUsd: 0.6, adaUsd24H: null, adaUsd7D: null, adaUsd30D: 0.5, rates: {} }))
      .toEqual({ change7d: null, change30d: expect.closeTo(20, 6) });
    expect(nativeChangesFromRate(null)).toEqual({ change7d: null, change30d: null });
  });
});

describe('rsiZone', () => {
  it('marks 30 and below as oversold, 70 and above as overbought', () => {
    expect(rsiZone(30)).toBe('oversold');
    expect(rsiZone(12)).toBe('oversold');
    expect(rsiZone(30.01)).toBeNull();
    expect(rsiZone(69.99)).toBeNull();
    expect(rsiZone(70)).toBe('overbought');
    expect(rsiZone(undefined)).toBeNull();
  });
});

describe('indexing', () => {
  it('keeps only well-formed RSI entries', () => {
    const map = indexRsi([
      { assetId: 'a', rsi: 55 },
      { assetId: '', rsi: 40 },
      { assetId: 'b', rsi: 140 },
      { assetId: 'c', rsi: Number.NaN },
    ]);
    expect([...map.entries()]).toEqual([['a', 55]]);
  });

  it('drops the total row and rows without a net flow', () => {
    const map = indexFlows([flow(null, 5), flow('a', 3), flow('b', Number.NaN)]);
    expect([...map.keys()]).toEqual(['a']);
  });
});

describe('stat-bar picks', () => {
  it('lists inflows only, largest first', () => {
    const picks = topInflows([flow('a', 10), flow('b', -50), flow('c', 40), flow('d', 0)]);
    expect(picks.map(p => p.assetId)).toEqual(['c', 'a']);
  });

  it('orders trades by ADA volume and skips rows without one', () => {
    const trades = largestTrades([swap('a', 30_000), swap('b', null), swap('c', 90_000), swap('', 99_000)]);
    expect(trades.map(t => t.assetId)).toEqual(['c', 'a']);
  });

  it('picks the first entry the market list knows', () => {
    const trades = largestTrades([swap('unknown', 99_000), swap('a', 30_000)]);
    expect(firstKnown(trades, new Set(['a']))?.assetId).toBe('a');
    expect(firstKnown(trades, new Set(['z']))).toBeNull();
  });

  it('writes signed ADA amounts compactly', () => {
    expect(signedAdaText(12_345, 'ADA')).toBe('+12.3K ADA');
    expect(signedAdaText(-800, 'ADA')).toBe('-800 ADA');
    expect(signedAdaText(0, 'ADA')).toBe('0 ADA');
  });
});
