import { describe, expect, it } from 'vitest';
import { stakedOnlyToken, stakedPartsByUnit } from './dappStakedUnits';
import NetworkStore from '@/stores/networkStore';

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

describe('stakedOnlyToken', () => {
  const none = { asset: () => undefined, registry: () => undefined, market: () => undefined };

  it('takes name, ticker, decimals and logo from the asset row syncAssets fetched', () => {
    const token = stakedOnlyToken(UNIT, {
      ...none,
      asset: (unit) => (unit === UNIT
        ? { asset: UNIT, metadata: { name: 'FluidTokens', ticker: 'FLDT', decimals: 6, logo: 'https://x/fldt.png' } }
        : undefined),
    });
    expect(token).toMatchObject({
      quantity: 0,
      unit: UNIT,
      policy_id: 'a'.repeat(56),
      name: 'FLDT',
      metadata: { name: 'FluidTokens', ticker: 'FLDT', decimals: 6, logo: 'https://x/fldt.png' },
    });
  });

  it('falls back to market, then registry decimals, as the dashboard row does', () => {
    expect(stakedOnlyToken(UNIT, { ...none, market: () => ({ decimals: 6, ticker: 'FLDT', img: 'm.png' }), registry: () => ({ decimals: 4 }) }))
      .toMatchObject({ name: 'FLDT', img: 'm.png', metadata: { decimals: 6, ticker: 'FLDT' } });
    expect(stakedOnlyToken(UNIT, { ...none, registry: () => ({ decimals: 4 }) }).metadata?.decimals).toBe(4);
  });

  it('states no decimals when no source knows them, and decodes the name', () => {
    const token = stakedOnlyToken(UNIT, none);
    expect(token.metadata?.decimals).toBeUndefined();
    expect(token.name).toBe('FLDT');
  });

  it('reads the network store by default', () => {
    const previous = NetworkStore.state.assets;
    NetworkStore.state.assets = { [UNIT]: { asset: UNIT, metadata: { ticker: 'FLDT', decimals: 6 } } };
    try {
      expect(stakedOnlyToken(UNIT).metadata?.decimals).toBe(6);
    } finally {
      NetworkStore.state.assets = previous;
    }
  });
});
