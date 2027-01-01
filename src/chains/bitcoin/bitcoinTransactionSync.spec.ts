// A read that failed is not an unused address: the sync stops and the wallet keeps the history it has.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('./bitcoinKeyManager', () => ({ deriveBitcoinAddress: (_x: string, _n: string, _t: string, chain: number, index: number) => `${chain}/${index}` }));

import { BitcoinTransactionSync } from './bitcoinTransactionSync';

const getTransactions = vi.fn();
const sync = () => new BitcoinTransactionSync({ getTransactions } as never, 'Mainnet', 'segwit', 'xpub', { maxAddressGap: 2 }).syncTransactionHistory(1);
beforeEach(() => {
  getTransactions.mockReset().mockResolvedValue([]);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

it('stops at the first address it could not read', async () => {
  getTransactions.mockRejectedValue(new Error('timeout'));
  await expect(sync()).rejects.toThrow('timeout');
  expect(getTransactions).toHaveBeenCalledTimes(1);
});

it('does not return a history missing an address it could not read', async () => {
  let reads = 0;
  getTransactions.mockImplementation(async (address: string) => {
    if (address !== '0/0') return [];
    if (++reads > 1) throw new Error('timeout');
    return [{ txid: 'a' }];
  });
  await expect(sync()).rejects.toThrow('timeout');
});
