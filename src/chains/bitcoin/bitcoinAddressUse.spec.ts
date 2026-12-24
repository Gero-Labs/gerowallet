// Which addresses of an account are used, which comes next, and how deep to look for one.
import { describe, expect, it, vi } from 'vitest';

vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire: requireFrom } = await import('node:module');
  const { Buffer } = requireFrom(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});

import * as bitcoin from 'bitcoinjs-lib';
import { deriveBitcoinAccountXpub, deriveBitcoinAddress } from './bitcoinKeyManager';
import { bitcoinAddressUse, surelyWatchedDepth, findBitcoinDerivation, nextUnusedBitcoinIndex, psbtDerivationDepth } from './bitcoinAddressUse';
import { requiredBitcoinWatchDepth } from './bitcoinWatchDepth';
import { coinDerivationDepth } from './coinDerivationDepth';

// BIP-39 test phrase, never used to hold funds.
const PHRASE = `${'abandon '.repeat(11)}about`;
const account = { xpub: deriveBitcoinAccountXpub(PHRASE, 'Testnet', 'segwit'), network: 'Testnet', addressType: 'segwit' as const };
const at = (chain: 0 | 1, index: number) => deriveBitcoinAddress(account.xpub, 'Testnet', 'segwit', chain, index);
const paying = (...addresses: string[]) => ({ inputs: [], outputs: addresses.map((address) => ({ address })) });
const used = (chain: 0 | 1, ...indices: number[]) => indices.map((index) => ({ addressType: 'segwit' as const, chain, index }));

describe('nextUnusedBitcoinIndex', () => {
  it('is the first address of a new wallet', () => {
    expect(nextUnusedBitcoinIndex(0, [], 20)).toBe(0);
  });

  it('is the one after the last used, not the first gap, on its own chain', () => {
    expect(nextUnusedBitcoinIndex(0, [...used(0, 0, 4), ...used(1, 9)], 20)).toBe(5);
    expect(nextUnusedBitcoinIndex(1, [...used(0, 0, 4), ...used(1, 9)], 20)).toBe(10);
  });

  it('is never before the saved floor', () => {
    expect(nextUnusedBitcoinIndex(1, used(1, 2), 20, 7)).toBe(7);
    expect(nextUnusedBitcoinIndex(1, used(1, 8), 20, 7)).toBe(9);
  });

  it('stays on the last watched address rather than leaving the watched set', () => {
    expect(nextUnusedBitcoinIndex(1, used(1, 19), 20)).toBe(19);
    expect(nextUnusedBitcoinIndex(1, [], 20, 300)).toBe(19);
  });
});

describe('bitcoinAddressUse', () => {
  it('finds what history and coins touch, and leaves others out', () => {
    const use = bitcoinAddressUse(account, [paying(at(0, 0), 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')], [at(1, 3)]);
    expect(use.used.map(({ chain, index }) => [chain, index])).toEqual([[0, 0], [1, 3]]);
    expect(use.depth).toEqual({ 0: 20, 1: 20 });
    expect(use.derivationMap[at(0, 19)]).toEqual({ addressType: 'segwit', chain: 0, index: 19 });
  });

  it('follows use past the first 20 addresses, as the watched set does', () => {
    const use = bitcoinAddressUse(account, [paying(at(1, 12)), paying(at(1, 30)), paying(at(1, 45))]);
    expect(use.depth).toEqual({ 0: 20, 1: 66 });
    expect(nextUnusedBitcoinIndex(1, use.used, use.depth[1])).toBe(46);
  });
});

describe('surelyWatchedDepth', () => {
  it('is never past what the worker watches, in whatever order the addresses were used', () => {
    for (const order of [[...Array(16).keys()], [15], [15, 3], [9, 10, 28], [40, 2]]) {
      let worker: { 0: number; 1: number } = { 0: 20, 1: 20 };
      order.forEach((_, i) => { worker = requiredBitcoinWatchDepth(worker, used(0, ...order.slice(0, i + 1)), 1); });
      const page = surelyWatchedDepth(used(0, ...order));
      expect(page[0]).toBeLessThanOrEqual(worker[0]);
      expect(page[0]).toBeGreaterThan(Math.max(...order) + 1);
      expect(page[1]).toBe(20);
    }
  });

  it('stops at the end of the watched set', () => {
    expect(surelyWatchedDepth(used(1, 498))).toEqual({ 0: 20, 1: 500 });
  });
});

describe('findBitcoinDerivation', () => {
  it('finds a late address of either chain, and none for someone else\'s', () => {
    expect(findBitcoinDerivation(account, at(1, 120))).toEqual({ addressType: 'segwit', chain: 1, index: 120 });
    expect(findBitcoinDerivation(account, at(0, 33))).toEqual({ addressType: 'segwit', chain: 0, index: 33 });
    expect(findBitcoinDerivation(account, 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')).toBeUndefined();
  });
});

describe('how deep to derive for what is signed', () => {
  const derivation = (index: number) => [{ masterFingerprint: Buffer.alloc(4), pubkey: Buffer.from(`02${'11'.repeat(32)}`, 'hex'), path: `m/84'/1'/0'/1/${index}` }];
  const psbt = (input: number, output?: number) => new bitcoin.Psbt({ network: bitcoin.networks.testnet })
    .addInput({ hash: '11'.repeat(32), index: 0, witnessUtxo: { script: bitcoin.address.toOutputScript(at(1, 1), bitcoin.networks.testnet), value: 5000 }, bip32Derivation: derivation(input) })
    .addOutput({ address: at(1, 2), value: 4000, ...(output !== undefined && { bip32Derivation: derivation(output) }) });

  it('covers the paths of the inputs and of the change', () => {
    expect(psbtDerivationDepth(psbt(3))).toBe(20);
    expect(psbtDerivationDepth(psbt(40))).toBe(41);
    expect(psbtDerivationDepth(psbt(3, 52))).toBe(53);
    expect(psbtDerivationDepth(psbt(3, 5_000_000))).toBe(500);
  });

  it('covers every coin the wallet holds', () => {
    expect(coinDerivationDepth([])).toBe(20);
    expect(coinDerivationDepth([{ derivationIndex: 4 }, { derivationIndex: 61 }, {}])).toBe(62);
    expect(coinDerivationDepth(null)).toBe(20);
  });
});
