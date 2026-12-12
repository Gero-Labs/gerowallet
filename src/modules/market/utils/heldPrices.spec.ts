import { beforeEach, describe, expect, it } from 'vitest';
import type { MarketToken } from '@/modules/market/composables/useMarketData';
import { HELD_PRICES_WRITE_MS, heldPricesWhileLoading, keepHeldPrices, resetHeldPrices } from './heldPrices';

// The wallet's own market rows are kept from each loaded list (at most once a minute) and stand
// in for the list, in valuation only, until the next one loads.

const STAKE = 'stake1uxheld';
const NOW = 1_800_000_000_000;
const row = (unit: string, price: number, isNative = false) => ({ unit, price, isNative } as MarketToken);
const list = [row('lovelace', 0.5, true), row('held', 2), row('other', 9)];

beforeEach(() => {
  localStorage.clear();
  resetHeldPrices();
});

describe('heldPrices', () => {
  it('keeps only the held units, and gives them back while no list is loaded', () => {
    keepHeldPrices(list, STAKE, new Set(['lovelace', 'held']), NOW);
    const rows = heldPricesWhileLoading([], STAKE, NOW);
    expect([...rows!.keys()]).toEqual(['lovelace', 'held']);
    expect(rows!.get('held')!.price).toBe(2);
    // The ADA row alone is not a loaded list.
    expect(heldPricesWhileLoading([row('lovelace', 0.6, true)], STAKE, NOW)).not.toBeNull();
  });

  it('gives nothing once the list has token rows, or for another wallet', () => {
    keepHeldPrices(list, STAKE, new Set(['held']), NOW);
    expect(heldPricesWhileLoading(list, STAKE, NOW)).toBeNull();
    expect(heldPricesWhileLoading([], 'stake1uxother', NOW)).toBeNull();
    expect(heldPricesWhileLoading([], undefined, NOW)).toBeNull();
  });

  it('saves the next wallet immediately and keeps the first wallet throttled on return', () => {
    const other = 'stake1uxother';
    const units = new Set(['held']);
    keepHeldPrices(list, STAKE, units, NOW);
    keepHeldPrices([row('held', 5)], other, units, NOW + 1);
    keepHeldPrices([row('held', 7)], STAKE, units, NOW + 2);
    expect(heldPricesWhileLoading([], other, NOW + 2)?.get('held')?.price).toBe(5);
    expect(heldPricesWhileLoading([], STAKE, NOW + 2)?.get('held')?.price).toBe(2);
  });

  it('writes at most once a minute', () => {
    keepHeldPrices(list, STAKE, new Set(['held']), NOW);
    keepHeldPrices([row('held', 5)], STAKE, new Set(['held']), NOW + HELD_PRICES_WRITE_MS - 1);
    expect(heldPricesWhileLoading([], STAKE, NOW)!.get('held')!.price).toBe(2);
    keepHeldPrices([row('held', 5)], STAKE, new Set(['held']), NOW + HELD_PRICES_WRITE_MS);
    expect(heldPricesWhileLoading([], STAKE, NOW + HELD_PRICES_WRITE_MS)!.get('held')!.price).toBe(5);
  });
});
