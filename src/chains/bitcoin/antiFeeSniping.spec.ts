import { describe, expect, it } from 'vitest';
import { antiFeeSniping, antiFeeSnipingLocktime, MAX_TIP_AGE_MS } from './antiFeeSniping';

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

describe('antiFeeSniping (BIP-326)', () => {
  const taproot = (height: number | null) => ({ taproot: true, height });
  // Inputs confirmed 10 and 20 blocks deep at the tip of 930_000
  const deep = [taproot(929_991), taproot(929_981)];

  it('uses a locktime when the coin flip says so', () => {
    expect(antiFeeSniping(tip, deep, NOW, true, sequence(0.2, 0.5))).toEqual({ locktime: 929_999 });
  });

  it('otherwise locks one random input relatively, one block below its confirmations, with no locktime', () => {
    // flip 0.7 = nSequence; input pick 0.6 of 2 = input 1 (20 confirmations); 0.5 = no extra delay
    expect(antiFeeSniping(tip, deep, NOW, true, sequence(0.7, 0.6, 0.5)))
      .toEqual({ locktime: 0, relative: { input: 1, sequence: 19 } });
    expect(antiFeeSniping(tip, deep, NOW, true, sequence(0.7, 0.1, 0.5)))
      .toEqual({ locktime: 0, relative: { input: 0, sequence: 9 } });
  });

  it('goes up to 99 blocks lower one time in ten, never below 1', () => {
    expect(antiFeeSniping(tip, deep, NOW, true, sequence(0.7, 0.6, 0.05, 0.999)))
      .toEqual({ locktime: 0, relative: { input: 1, sequence: 1 } });
    expect(antiFeeSniping(tip, deep, NOW, true, sequence(0.7, 0.6, 0.05, 0.05)))
      .toEqual({ locktime: 0, relative: { input: 1, sequence: 14 } });
  });

  it('keeps one block of margin but never a sequence of 0 for a coin one block deep', () => {
    expect(antiFeeSniping(tip, [taproot(930_000)], NOW, true, sequence(0.7, 0, 0.5)))
      .toEqual({ locktime: 0, relative: { input: 0, sequence: 1 } });
  });

  it('always uses a locktime for a non-Taproot, unconfirmed, too deep or unknown-height input, or without RBF', () => {
    const relativeFlip = sequence(0.7, 0.5, 0.5);
    expect(antiFeeSniping(tip, [taproot(929_991), { taproot: false, height: 929_991 }], NOW, true, relativeFlip)).toEqual({ locktime: 929_999 });
    expect(antiFeeSniping(tip, [taproot(null)], NOW, true, sequence(0.7, 0.5))).toEqual({ locktime: 929_999 });
    expect(antiFeeSniping(tip, [taproot(930_000 - 65_535)], NOW, true, sequence(0.7, 0.5))).toEqual({ locktime: 929_999 });
    expect(antiFeeSniping(tip, [taproot(930_001)], NOW, true, sequence(0.7, 0.5))).toEqual({ locktime: 929_999 });
    expect(antiFeeSniping(tip, [taproot(0)], NOW, true, sequence(0.7, 0.5))).toEqual({ locktime: 929_999 });
    expect(antiFeeSniping(tip, deep, NOW, false, sequence(0.7, 0.5))).toEqual({ locktime: 929_999 });
    expect(antiFeeSniping(tip, [], NOW, true, sequence(0.7, 0.5))).toEqual({ locktime: 929_999 });
  });

  it('still takes a coin 65_535 blocks deep relatively (the most nSequence holds)', () => {
    expect(antiFeeSniping(tip, [taproot(930_000 - 65_534)], NOW, true, sequence(0.7, 0, 0.5)))
      .toEqual({ locktime: 0, relative: { input: 0, sequence: 65_534 } });
  });

  it('sets neither without a current tip', () => {
    expect(antiFeeSniping(null, deep, NOW, true, sequence(0.7, 0.5, 0.5))).toEqual({ locktime: 0 });
    expect(antiFeeSniping({ height: 930_000, time: NOW - MAX_TIP_AGE_MS - 1 }, deep, NOW, true, sequence(0.7, 0.5, 0.5)))
      .toEqual({ locktime: 0 });
  });

  it('picks each way about half the time, and every relative lock is within its input’s depth', () => {
    let relative = 0;
    for (let i = 0; i < 4000; i++) {
      const fields = antiFeeSniping(tip, deep, NOW, true);
      if (fields.relative) {
        relative++;
        expect(fields.locktime).toBe(0);
        const depth = fields.relative.input === 0 ? 10 : 20;
        expect(fields.relative.sequence).toBeGreaterThanOrEqual(1);
        expect(fields.relative.sequence).toBeLessThan(depth);
      }
    }
    expect(relative).toBeGreaterThan(1700);
    expect(relative).toBeLessThan(2300);
  });
});
