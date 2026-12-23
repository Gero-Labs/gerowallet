import { describe, expect, it } from 'vitest';
import type { IUnifiedUtxo } from '@/chains/common/interfaces';
import WalletStore, { walletStore } from './walletStore';

const coin = (value: bigint) => ({ txHash: 'ab'.repeat(32), index: 0, value, address: 'tb1qexample', confirmed: true }) as unknown as IUnifiedUtxo;

describe('the Bitcoin balance follows the coins', () => {
  // A Max send left the old balance on the dashboard until the worker restarted
  it('is zero once the last coin is spent', async () => {
    await WalletStore.setUtxos([coin(1_682n)]);
    expect(walletStore.bitcoinBalance?.total).toBe(1_682n);

    await WalletStore.setUtxos([]);
    expect(walletStore.utxos).toEqual([]);
    expect(walletStore.bitcoinBalance).toEqual({ available: 0n, total: 0n, locked: 0n });
  });
});
