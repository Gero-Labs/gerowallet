import { describe, expect, it } from 'vitest';
import { Blockchain, Network } from '@/models/types';
import { isWalletBinding, walletBindingOf } from './walletBinding';

const record = { chain: Blockchain.CARDANO, network: Network.MAINNET, publicKey: 'ab'.repeat(64) };

describe('the wallet identity a pairing is bound to', () => {
  it('is one digest per wallet, and never the account key', () => {
    const digest = walletBindingOf(record)!;
    expect(isWalletBinding(digest)).toBe(true);
    expect(walletBindingOf({ ...record })).toBe(digest);
    expect(digest).not.toContain(record.publicKey.slice(0, 16));
  });

  it('differs for another account key, another network and another chain', () => {
    const digest = walletBindingOf(record);
    expect(walletBindingOf({ ...record, publicKey: 'cd'.repeat(64) })).not.toBe(digest);
    expect(walletBindingOf({ ...record, network: Network.PREPROD })).not.toBe(digest);
    expect(walletBindingOf({ ...record, chain: Blockchain.BITCOIN })).not.toBe(digest);
  });

  it('is none for a record with no account key, chain or network', () => {
    expect(walletBindingOf({ ...record, publicKey: undefined })).toBeNull();
    expect(walletBindingOf({ ...record, publicKey: '  ' })).toBeNull();
    expect(walletBindingOf({ ...record, chain: '' })).toBeNull();
    expect(walletBindingOf({ ...record, network: '' })).toBeNull();
    expect(isWalletBinding('07'.repeat(31))).toBe(false);
    expect(isWalletBinding(null)).toBe(false);
  });
});
