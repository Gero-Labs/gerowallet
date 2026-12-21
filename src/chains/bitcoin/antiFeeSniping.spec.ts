import { describe, expect, it } from 'vitest';
import { antiFeeSnipingLocktime, MAX_TIP_AGE_MS } from './antiFeeSniping';

const NOW = 1_766_000_000_000;
const tip = { height: 930_000, time: NOW - 10 * 60 * 1000 };

/** A random source that returns the given values in turn. */
function sequence(...values: number[]): () => number {
  let i = 0;
  return () => values[i++ % values.length];
}

describe('antiFeeSnipingLocktime', () => {
  it('is one block below the tip nine times in ten', () => {
    expect(antiFeeSnipingLocktime(tip, NOW, sequence(0.5))).toBe(929_999);
    expect(antiFeeSnipingLocktime(tip, NOW, sequence(0.1))).toBe(929_999);
  });

  it('is up to 99 blocks lower one time in ten', () => {
    expect(antiFeeSnipingLocktime(tip, NOW, sequence(0.05, 0))).toBe(929_999);
    expect(antiFeeSnipingLocktime(tip, NOW, sequence(0.05, 0.999))).toBe(929_900);
  });

  it('never goes below zero', () => {
    expect(antiFeeSnipingLocktime({ height: 3, time: NOW }, NOW, sequence(0.05, 0.999))).toBe(0);
  });

  it('stays below the tip and within 100 blocks of it over many draws', () => {
    for (let i = 0; i < 2000; i++) {
      const locktime = antiFeeSnipingLocktime(tip, NOW);
      expect(locktime).toBeLessThanOrEqual(929_999);
      expect(locktime).toBeGreaterThanOrEqual(930_000 - 100);
    }
  });

  it('is 0 without a tip', () => {
    expect(antiFeeSnipingLocktime(null, NOW)).toBe(0);
    expect(antiFeeSnipingLocktime(undefined, NOW)).toBe(0);
  });

  it('is 0 when the tip is older than 8 hours', () => {
    expect(antiFeeSnipingLocktime({ height: 930_000, time: NOW - MAX_TIP_AGE_MS - 1 }, NOW, sequence(0.5))).toBe(0);
    expect(antiFeeSnipingLocktime({ height: 930_000, time: NOW - MAX_TIP_AGE_MS }, NOW, sequence(0.5))).toBe(929_999);
  });

  it('is 0 for a height that is not a block height', () => {
    for (const height of [0, -1, 1.5, Number.NaN, 500_000_000]) {
      expect(antiFeeSnipingLocktime({ height, time: NOW }, NOW, sequence(0.5))).toBe(0);
    }
    expect(antiFeeSnipingLocktime({ height: 930_000, time: Number.NaN }, NOW, sequence(0.5))).toBe(0);
  });
});
