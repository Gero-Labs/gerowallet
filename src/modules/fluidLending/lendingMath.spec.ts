import { describe, expect, it } from 'vitest';
import {
  borrowPreview,
  debtForecast,
  healthTone,
  lendingTotals,
  liquidationPrice,
  loanHealth,
  maxBorrow,
  priceDropToLiquidation,
  supplyPreview,
} from './lendingMath';
import { SAMPLE_SNAPSHOT } from './sampleData';

const fldt = SAMPLE_SNAPSHOT.markets.find((m) => m.id === 'ada-fldt')!;

describe('lendingMath', () => {
  it('matches the design: 1,000 FLDT at 0.1797 against 50 ADA', () => {
    expect(loanHealth(1000, 0.1797, 50)).toBeCloseTo(3.594, 3);
    const liq = liquidationPrice(50, 1000, 1.25);
    expect(liq).toBeCloseTo(0.0625, 6);
    expect(priceDropToLiquidation(0.1797, liq)).toBeCloseTo(0.652, 3);
  });

  it('treats no debt as infinite health and no collateral as an unreachable price', () => {
    expect(loanHealth(1000, 0.18, 0)).toBe(Number.POSITIVE_INFINITY);
    expect(liquidationPrice(50, 0, 1.25)).toBe(Number.POSITIVE_INFINITY);
    expect(priceDropToLiquidation(0.1, 0.2)).toBe(0);
  });

  it('caps the maximum borrow by the pool', () => {
    expect(maxBorrow(fldt, 1000)).toBeCloseTo(143.76, 2);
    expect(maxBorrow(fldt, 10_000_000)).toBe(fldt.borrowable);
  });

  it('takes the fee, deposit and network fee off what the borrower receives', () => {
    const p = borrowPreview(fldt, 1000, 50);
    expect(p.protocolFee).toBeCloseTo(5, 6);
    expect(p.receive).toBeCloseTo(41.2, 6);
    expect(p.health).toBeCloseTo(3.594, 3);
  });

  it('adds the deposit and network fee to a supply', () => {
    expect(supplyPreview(fldt, 500).walletDebit).toBeCloseTo(506.21, 6);
  });

  it('forecasts simple interest at today\'s rate', () => {
    const rows = debtForecast(50, 0.0684, new Date('2026-12-18T00:00:00Z'), [12]);
    expect(rows[0]!.date).toBe('2027-12-18');
    expect(rows[0]!.interest).toBeCloseTo(3.42, 2);
  });

  it('sums open positions and ignores submitted and closed loans', () => {
    const t = lendingTotals(SAMPLE_SNAPSHOT.lending, SAMPLE_SNAPSHOT.loans, SAMPLE_SNAPSHOT.markets);
    expect(t.supplied['ADA']).toBe(500);
    expect(t.available['ADA']).toBe(120);
    expect(t.available['USDM']).toBe(0);
    expect(t.debt['ADA']).toBeCloseTo(50.09, 6);
    expect(t.lowestHealth).toBeCloseTo(3.5875, 3);
  });

  it('reads a loan near its liquidation ratio as at risk', () => {
    expect(healthTone(3.5, 1.25)).toBe('good');
    expect(healthTone(1.6, 1.25)).toBe('warning');
    expect(healthTone(1.2, 1.25)).toBe('critical');
  });
});
