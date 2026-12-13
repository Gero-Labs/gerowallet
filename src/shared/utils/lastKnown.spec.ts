import { beforeEach, describe, expect, it } from 'vitest';
import { isPointSeries, LAST_KNOWN_MAX_AGE_MS, readLastKnown, writeLastKnown } from './lastKnown';

// Last-known values shown while a page waits for the server: per key, never too old, never of the
// wrong shape, at most a dozen keys per kind.

const isNumber = (value: unknown): value is number => typeof value === 'number';
const NOW = 1_800_000_000_000;

beforeEach(() => localStorage.clear());

describe('lastKnown', () => {
  it('reads back what was written, per key', () => {
    writeLastKnown('walletPnl', 'a', 1, NOW);
    writeLastKnown('walletPnl', 'b', 2, NOW);
    expect(readLastKnown('walletPnl', 'a', isNumber, NOW)).toBe(1);
    expect(readLastKnown('walletPnl', 'b', isNumber, NOW)).toBe(2);
    expect(readLastKnown('walletPnl', 'c', isNumber, NOW)).toBeNull();
    expect(readLastKnown('walletHistory', 'a', isNumber, NOW)).toBeNull();
  });

  it('never shows a value older than the limit', () => {
    writeLastKnown('walletPnl', 'a', 1, NOW);
    expect(readLastKnown('walletPnl', 'a', isNumber, NOW + LAST_KNOWN_MAX_AGE_MS)).toBe(1);
    expect(readLastKnown('walletPnl', 'a', isNumber, NOW + LAST_KNOWN_MAX_AGE_MS + 1)).toBeNull();
  });

  it('reads a value of the wrong shape, or unreadable storage, as absent', () => {
    writeLastKnown('walletPnl', 'a', 'not a number', NOW);
    expect(readLastKnown('walletPnl', 'a', isNumber, NOW)).toBeNull();
    localStorage.setItem('gero.lastKnown.walletPnl.v1', '{broken');
    expect(readLastKnown('walletPnl', 'a', isNumber, NOW)).toBeNull();
    writeLastKnown('walletPnl', 'a', 3, NOW);
    expect(readLastKnown('walletPnl', 'a', isNumber, NOW)).toBe(3);
  });

  it('keeps the newest dozen keys of a kind', () => {
    for (let i = 0; i < 14; i++) writeLastKnown('walletHistory', `k${i}`, i, NOW + i);
    expect(readLastKnown('walletHistory', 'k0', isNumber, NOW + 20)).toBeNull();
    expect(readLastKnown('walletHistory', 'k1', isNumber, NOW + 20)).toBeNull();
    expect(readLastKnown('walletHistory', 'k2', isNumber, NOW + 20)).toBe(2);
    expect(readLastKnown('walletHistory', 'k13', isNumber, NOW + 20)).toBe(13);
  });

  it('checks a point series', () => {
    expect(isPointSeries([[1, 2], [3, 4]])).toBe(true);
    expect(isPointSeries([])).toBe(true);
    expect(isPointSeries([[1, Number.NaN]])).toBe(false);
    expect(isPointSeries([[1]])).toBe(false);
    expect(isPointSeries('x')).toBe(false);
  });
});
