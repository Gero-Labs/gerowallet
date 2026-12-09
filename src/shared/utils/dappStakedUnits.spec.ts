import { describe, expect, it } from 'vitest';
import { stakedPartsByUnit } from './dappStakedUnits';

const UNIT = 'a'.repeat(56) + '464c4454';

describe('stakedPartsByUnit', () => {
  // One dApp can have two allowlisted deployments: its rows must say it once, with the sum, or
  // every surface keyed by dApp name draws the same chip twice.
  it('merges two deployments of the same dApp into one part', () => {
    const parts = stakedPartsByUnit({
      v1: { dappName: 'FluidTokens', lovelace: '0', units: { [UNIT]: '100' } },
      v2: { dappName: 'FluidTokens', lovelace: '0', units: { [UNIT]: '250' } },
    });
    expect(parts.get(UNIT)).toEqual([{ dappName: 'FluidTokens', quantity: 350 }]);
  });

  it('keeps different dApps apart', () => {
    const parts = stakedPartsByUnit({
      a: { dappName: 'FluidTokens', lovelace: '0', units: { [UNIT]: '100' } },
      b: { dappName: 'Other', lovelace: '0', units: { [UNIT]: '5' } },
    });
    expect(parts.get(UNIT)).toEqual([{ dappName: 'FluidTokens', quantity: 100 }, { dappName: 'Other', quantity: 5 }]);
  });

  it('skips ADA and quantities that are not positive numbers', () => {
    const parts = stakedPartsByUnit({ a: { dappName: 'X', lovelace: '9', units: { lovelace: '9', [UNIT]: 'bad' } } });
    expect(parts.size).toBe(0);
  });
});
