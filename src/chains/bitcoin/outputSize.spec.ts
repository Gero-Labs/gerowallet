import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { Buffer } = createRequire(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});

import type { IUnifiedUtxo } from '@/chains/common/interfaces';
import { outputExtraVbytes } from './bitcoinCoinSelection';
import { deriveBitcoinAccountXpubs, deriveBitcoinAddress } from './bitcoinKeyManager';
import { bitcoinAccountPath } from './bitcoinPaths';
import { buildSimpleSendPsbt } from './bitcoinPsbtBuilder';
import { signAndFinalizePsbt } from './bitcoinSigner';

// BIP-39 test phrase, never used to hold funds.
const PHRASE = `${'abandon '.repeat(11)}about`;
const NET = 'Testnet';
const RECIPIENTS = {
  p2wpkh: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx',
  p2wsh: 'tb1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3q0sl5k7',
  p2tr: 'tb1p3ja204fvfp2x2ayl9320sjnngv4hwash6kev8zqxlvn6x995pukqad48nm',
  p2pkh: 'mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn',
};

describe('the fee covers the outputs that are really paid', () => {
  for (const type of ['segwit', 'taproot'] as const) {
    const xpub = deriveBitcoinAccountXpubs(PHRASE, NET, type, [0])[0];
    const own = deriveBitcoinAddress(xpub, NET, type, 0, 0);
    const account = { xpub, path: bitcoinAccountPath(NET, type, 0) };
    const coin = (n: number): IUnifiedUtxo => ({
      txHash: n.toString(16).padStart(2, '0').repeat(32), index: 0, address: own, value: BigInt(30_000), confirmed: true, raw: {},
      derivationChain: 0, derivationIndex: 0,
    });
    for (const [kind, recipient] of Object.entries(RECIPIENTS)) {
      it.each([[1, 10_000], [2, 45_000]])(`${type} to ${kind}, %i coin(s)`, (inputs, amount) => {
        const unsigned = buildSimpleSendPsbt([coin(1), coin(2)], recipient, BigInt(amount), own, 1, NET, account);
        expect(unsigned.inputs).toHaveLength(inputs);
        const vsize = signAndFinalizePsbt(unsigned.raw.hex, PHRASE, NET, type).raw.tx.virtualSize();
        const fee = Number(unsigned.fee);
        expect(fee).toBeGreaterThanOrEqual(vsize);
        // And not much over: at most the size difference of the wallet's inputs, and rounding
        expect(fee - vsize).toBeLessThanOrEqual(11 * inputs + 2);
      });
    }
  }

  it('counts a silent payment address as the Taproot output it pays', () => {
    expect(outputExtraVbytes('sp1qqexample')).toBe(outputExtraVbytes(RECIPIENTS.p2tr));
    expect(outputExtraVbytes('tsp1qqexample')).toBe(12);
    expect(outputExtraVbytes('TB1P3JA204')).toBe(12);
    expect(outputExtraVbytes('')).toBe(0);
  });
});
