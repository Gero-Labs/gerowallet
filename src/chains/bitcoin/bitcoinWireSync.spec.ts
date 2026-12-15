import { describe, expect, it } from 'vitest';
import { mergeBtcTransactions } from './bitcoinWireSync';
import type { UnifiedTransaction } from './bitcoinTransactionParser';

const tx = (id: string, pending: boolean, ts = 1): UnifiedTransaction =>
  ({ id, pending, tx_timestamp: ts, block_height: pending ? undefined : 100 }) as unknown as UnifiedTransaction;

describe('mergeBtcTransactions (gero-sync bitcoin-wire v1)', () => {
  it('upgrades a pending tx to confirmed', () => {
    const merged = mergeBtcTransactions([tx('a', true)], [tx('a', false)]);
    expect(merged).toEqual([tx('a', false)]);
  });

  it('never lets a pending copy replace a confirmed tx', () => {
    const merged = mergeBtcTransactions([tx('a', false)], [tx('a', true)], { mempoolComplete: true });
    expect(merged).toEqual([tx('a', false)]);
  });

  it('drops a pending tx missing from a list that holds the whole mempool (replaced or dropped)', () => {
    const merged = mergeBtcTransactions([tx('gone', true), tx('old', false)], [tx('new', true, 2)], { mempoolComplete: true });
    expect(merged.map((t) => t.id)).toEqual(['new', 'old']);
  });

  it('keeps pending txs a catch-up batch does not mention', () => {
    const merged = mergeBtcTransactions([tx('held', true)], [tx('batch', false, 2)]);
    expect(merged.map((t) => t.id)).toEqual(['batch', 'held']);
  });
});
