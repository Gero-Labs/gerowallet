import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assertFeeRateWithinLimits,
  assertFeeWithinLimits,
  isProtectedUtxo,
  MAX_FEE_RATE_SAT_VB,
  MAX_FEE_SATS,
  PROTECTED_UTXOS_ONLY_ERROR,
  spendableUtxos,
} from './bitcoinSendGuards';
import { estimateMaxSendable } from './bitcoinCoinSelection';
import networks from '@/utils/networks';
import { Blockchain, Network } from '@/models/types';

const coin = (value: number) => ({ value: BigInt(value), confirmed: true });

describe('small-coin protection', () => {
  it('keeps postage-sized coins out on mainnet only', () => {
    for (const postage of [330, 546, 600, 10_000]) {
      expect(isProtectedUtxo(coin(postage), 'Mainnet')).toBe(true);
      expect(isProtectedUtxo(coin(postage), 'Testnet')).toBe(false);
    }
    expect(isProtectedUtxo(coin(10_001), 'Mainnet')).toBe(false);
  });

  it('spends only the larger coins, and says why when nothing is left', () => {
    expect(spendableUtxos([coin(546), coin(50_000)], 'Mainnet')).toEqual([coin(50_000)]);
    expect(() => spendableUtxos([coin(546), coin(10_000)], 'Mainnet')).toThrow(PROTECTED_UTXOS_ONLY_ERROR);
    expect(spendableUtxos([], 'Mainnet')).toEqual([]);
  });

  it('Max on mainnet leaves the protected coins out', () => {
    const utxos = [coin(546), coin(100_000)] as never[];
    const withProtection = estimateMaxSendable(utxos, 1, 1, 'Mainnet');
    const without = estimateMaxSendable(utxos, 1, 1, 'Testnet');
    expect(without - withProtection).toBeGreaterThanOrEqual(546n - 100n);
    expect(withProtection).toBeLessThan(100_000n);
  });
});

describe('fee limits', () => {
  it('accepts normal rates and refuses zero, NaN, infinity and rates above the cap', () => {
    expect(() => assertFeeRateWithinLimits(5)).not.toThrow();
    expect(() => assertFeeRateWithinLimits(MAX_FEE_RATE_SAT_VB)).not.toThrow();
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, MAX_FEE_RATE_SAT_VB + 1, 50_000]) {
      expect(() => assertFeeRateWithinLimits(bad)).toThrow();
    }
  });

  it('refuses an absolute fee above 0.01 BTC', () => {
    expect(() => assertFeeWithinLimits(MAX_FEE_SATS)).not.toThrow();
    expect(() => assertFeeWithinLimits(MAX_FEE_SATS + 1n)).toThrow(/Fee too high/);
  });
});

describe('Bitcoin mainnet features', () => {
  it('Babylon staking and the Ordinals page are closed on mainnet, open where they were on testnet', () => {
    expect(networks.resolveBabylonSupport(Blockchain.BITCOIN, Network.MAINNET)).toBe(false);
    expect(networks.resolveOrdinalsSupport(Blockchain.BITCOIN, Network.MAINNET)).toBe(false);
    expect(networks.resolveBabylonSupport(Blockchain.BITCOIN, Network.TESTNET)).toBe(true);
  });

  it('the worker refuses BABYLON_STAKE where the network table closes it', () => {
    const bg = readFileSync(join(__dirname, '../../chrome/background.ts'), 'utf8');
    const start = bg.indexOf('app.addToOptions(MessageTypes.BABYLON_STAKE,');
    const body = bg.slice(start, bg.indexOf('\napp.', start + 10));
    const gate = body.indexOf('networks.resolveBabylonSupport(walletBg.chain, walletBg.network)');
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(body.indexOf('signBitcoinTransaction('));
  });
});
