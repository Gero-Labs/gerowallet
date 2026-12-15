import { describe, expect, it } from 'vitest';
import type { DexOrder } from '@/api/market-terminal-api';
import { assetUnit, orderKey, sortOrders } from './dexOrders';

const POLICY = 'a'.repeat(56);

function order(txHash: string, status: DexOrder['status'], blockTime: number): DexOrder {
  return { txHash, outputIndex: 0, status, blockTime } as DexOrder;
}

describe('dex order helpers', () => {
  it('names ADA lovelace and a token by policy id + hex name', () => {
    expect(assetUnit('', '')).toBe('lovelace');
    expect(assetUnit(POLICY, '4869')).toBe(POLICY + '4869');
    expect(assetUnit(POLICY, null)).toBe(POLICY);
  });

  it('keys an order by its output reference', () => {
    expect(orderKey({ txHash: 'ab', outputIndex: 2 })).toBe('ab#2');
  });

  it('sorts open orders first, then newest first, without mutating', () => {
    const input = [order('old-filled', 'FILLED', 10), order('old-open', 'OPEN', 5), order('new-cancelled', 'CANCELLED', 30), order('new-open', 'OPEN', 20)];
    const sorted = sortOrders(input);
    expect(sorted.map(o => o.txHash)).toEqual(['new-open', 'old-open', 'new-cancelled', 'old-filled']);
    expect(input[0].txHash).toBe('old-filled');
  });

  it('puts an order without a block time last in its group', () => {
    expect(sortOrders([order('none', 'FILLED', 0), order('dated', 'FILLED', 1)]).map(o => o.txHash)).toEqual(['dated', 'none']);
  });
});
