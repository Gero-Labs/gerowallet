import { describe, it, expect } from 'vitest';
import { listedTokens, rowTotalQuantity, withStakedLovelace, tokenRowDecimals, wholeUnits, type DecimalsRow, type ListableToken } from './listedTokens';
import { formatTokenQuantity } from '@/shared/utils/format';
import { stakedPartsByUnit } from '@/shared/utils/dappStakedUnits';

const token = (fields: ListableToken & { unit: string }) => fields;

describe('listedTokens', () => {
  const spendable = {
    ada: token({ unit: 'lovelace', policy_id: '', verified: true }),
    snek: token({ unit: 'snek', policy_id: 'p1', verified: true }),
    scam: token({ unit: 'scam', policy_id: 'p2', verified: true, isScam: true }),
    stranger: token({ unit: 'stranger', policy_id: 'p3', verified: false }),
  };
  const programmable = {
    micky: token({ unit: 'micky', policy_id: 'p4', isProgrammable: true, cip113Registered: true, verified: false }),
    dum: token({ unit: 'dum', policy_id: 'p5', isProgrammable: true, cip113Registered: true }),
    unregistered: token({ unit: 'unregistered', policy_id: 'p6', isProgrammable: true, cip113Registered: false, verified: false }),
  };

  it('lists verified spendable tokens and registered CIP-113 holdings', () => {
    expect(listedTokens(spendable, programmable).map((t) => t.unit)).toEqual(['snek', 'micky', 'dum']);
  });

  // The header used to count only verified spendable tokens, so a wallet holding three
  // CIP-113 tokens showed "Tokens 1" above four rows.
  it('counts CIP-113 holdings, which have no row of their own in walletStore.tokens', () => {
    expect(listedTokens({ ada: spendable.ada }, programmable)).toHaveLength(2);
  });

  it('lists nothing before the wallet has tokens', () => {
    expect(listedTokens(null, programmable)).toEqual([]);
    expect(listedTokens(spendable, null).map((t) => t.unit)).toEqual(['snek']);
  });
});

describe('tokenRowDecimals', () => {
  // Issue 1441: the token sheet read the top level alone, where a wallet token has nothing.
  it('reads a wallet token\'s decimals from its metadata', () => {
    expect(tokenRowDecimals({ metadata: { decimals: 2 } })).toBe(2);
    expect(tokenRowDecimals({ metadata: { decimals: 0 } })).toBe(0);
  });

  it('reads the pinned ADA row\'s top-level decimals', () => {
    expect(tokenRowDecimals({ decimals: 6 })).toBe(6);
  });

  it('states nothing when the row does, so each caller picks its own default', () => {
    expect(tokenRowDecimals({ metadata: {} })).toBeUndefined();
    expect(tokenRowDecimals({ metadata: null })).toBeUndefined();
    expect(tokenRowDecimals(null)).toBeUndefined();
  });

  it('takes a whole number written as text, and nothing else', () => {
    expect(tokenRowDecimals({ metadata: { decimals: '2' } })).toBe(2);
    for (const decimals of [-1, 1.5, Number.NaN, '2.5', '', true]) {
      expect(tokenRowDecimals({ metadata: { decimals } })).toBeUndefined();
    }
  });
});

describe('listedTokens with dApp-staked holdings', () => {
  const tokens = {
    fldt: token({ unit: 'fldt', policy_id: 'p7', verified: false, quantity: 100 } as ListableToken & { unit: string }),
    snek: token({ unit: 'snek', policy_id: 'p1', verified: true }),
  };
  const staked = new Map([
    ['fldt', [{ dappName: 'FluidTokens', quantity: 900 }]],
    ['only', [{ dappName: 'FluidTokens', quantity: 5 }]],
  ]);

  // The allowlist is reviewed: a token it proves staked is listed even when unverified.
  it('lists an unverified token with a staked part, carrying the parts, without touching the record', () => {
    const rows = listedTokens(tokens, null, staked);
    const fldt = rows.find((t) => t.unit === 'fldt');
    expect(fldt?.stakedInDapps).toEqual([{ dappName: 'FluidTokens', quantity: 900 }]);
    expect((fldt as { quantity?: number }).quantity).toBe(100);
    expect((tokens.fldt as { stakedInDapps?: unknown }).stakedInDapps).toBeUndefined();
  });

  it('gives a unit held only staked a row of its own with nothing available', () => {
    const only = listedTokens(tokens, null, staked).find((t) => t.unit === 'only');
    expect(only).toMatchObject({ unit: 'only', quantity: 0, stakedInDapps: [{ dappName: 'FluidTokens', quantity: 5 }] });
  });

  it('names a dApp with two deployments once, with the sum', () => {
    const merged = stakedPartsByUnit({
      v1: { dappName: 'FluidTokens', lovelace: '0', units: { fldt: '900' } },
      v2: { dappName: 'FluidTokens', lovelace: '0', units: { fldt: '100' } },
    });
    const fldt = listedTokens(tokens, null, merged).find((t) => t.unit === 'fldt');
    expect(fldt?.stakedInDapps).toEqual([{ dappName: 'FluidTokens', quantity: 1000 }]);
    expect(rowTotalQuantity(fldt!)).toBe(1100);
  });

  it('is unchanged without staked holdings', () => {
    expect(listedTokens(tokens, null).map((t) => t.unit)).toEqual(['snek']);
  });

  // A token held only staked has no wallet record: without the unit's decimals the list showed
  // 2,083,786,213 FLDT valued at raw x price, and sorted it to the top.
  it('gives a staked-only row the unit\'s decimals, so it shows whole units', () => {
    const FLDT = `${'57'.repeat(28)}464c4454`;
    const rows = listedTokens<ListableToken & DecimalsRow>({}, null, new Map([[FLDT, [{ dappName: 'FluidTokens', quantity: 2083786213 }]]]), {
      asset: () => undefined,
      registry: () => undefined,
      market: (unit) => (unit === FLDT ? { decimals: 6, ticker: 'FLDT', img: 'fldt.png' } : undefined),
    });
    const row = rows.find((t) => t.unit === FLDT)!;
    expect(tokenRowDecimals(row)).toBe(6);
    expect(wholeUnits(row, rowTotalQuantity(row))).toBeCloseTo(2083.786213, 6);
    expect(formatTokenQuantity(wholeUnits(row, rowTotalQuantity(row)), tokenRowDecimals(row) ?? 0)).toBe('2,083.79');
  });
});

describe('wholeUnits', () => {
  it('divides by the row\'s decimals, top level or metadata', () => {
    expect(wholeUnits({ metadata: { decimals: 6 } }, 2083786213)).toBeCloseTo(2083.786213, 6);
    expect(wholeUnits({ decimals: 2 }, 150)).toBe(1.5);
  });

  it('is the raw quantity when the row states no decimals', () => {
    expect(wholeUnits({}, 42)).toBe(42);
  });
});

describe('rowTotalQuantity', () => {
  it('adds the staked parts to the available quantity', () => {
    expect(rowTotalQuantity({ quantity: '100', stakedInDapps: [{ dappName: 'A', quantity: 900 }, { dappName: 'B', quantity: 5 }] })).toBe(1005);
  });

  it('is the record\'s quantity when nothing is staked', () => {
    expect(rowTotalQuantity({ quantity: 42 })).toBe(42);
    expect(rowTotalQuantity({})).toBe(0);
  });
});

// The side panel's pinned ADA row, as the dashboard's (useHoldingsValuation): ADA staked in a dApp
// folds into it, the row's own quantity stays the spendable part a Send can use.
describe('withStakedLovelace', () => {
  const ada = { unit: 'lovelace', policy_id: '', quantity: 12_697_990_000, decimals: 6 };

  it('carries the staked lovelace as parts and counts it in the row total, the quantity untouched', () => {
    const row = withStakedLovelace(ada, {
      v1: { dappName: 'FluidTokens', lovelace: '2000000', units: { fldt: '900' } },
      v2: { dappName: 'FluidTokens', lovelace: '610000', units: {} },
    });
    expect(row.stakedInDapps).toEqual([{ dappName: 'FluidTokens', quantity: 2_610_000 }]);
    expect(row.quantity).toBe(12_697_990_000);
    expect(wholeUnits(row, rowTotalQuantity(row))).toBeCloseTo(12_700.6, 6);
    expect(formatTokenQuantity(wholeUnits(row, row.stakedInDapps![0].quantity), 6)).toBe('2.61');
    expect((ada as { stakedInDapps?: unknown }).stakedInDapps).toBeUndefined();
  });

  it('is the row itself when no lovelace is staked', () => {
    expect(withStakedLovelace(ada, null)).toBe(ada);
    expect(withStakedLovelace(ada, { v1: { dappName: 'FluidTokens', lovelace: '0', units: { fldt: '1' } } })).toBe(ada);
  });
});
