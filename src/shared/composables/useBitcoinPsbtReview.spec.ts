import { describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import * as bitcoin from 'bitcoinjs-lib';
import { deriveBitcoinAccountXpub, deriveBitcoinAddress } from '@/chains/bitcoin/bitcoinKeyManager';
import { useBitcoinPsbtReview } from './useBitcoinPsbtReview';

vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire: requireFrom } = await import('node:module');
  const { Buffer } = requireFrom(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});

// BIP-39 test phrase, never used to hold funds.
const xpub = deriveBitcoinAccountXpub(`${'abandon '.repeat(11)}about`, 'Testnet', 'segwit');
const at = (chain: 0 | 1, index: number) => deriveBitcoinAddress(xpub, 'Testnet', 'segwit', chain, index);
const network = bitcoin.networks.testnet;

describe('useBitcoinPsbtReview', () => {
  it('knows a fresh change address that comes after used ones, past every coin', async () => {
    const psbtHex = new bitcoin.Psbt({ network })
      .addInput({ hash: Buffer.alloc(32, 1), index: 0, witnessUtxo: { script: bitcoin.address.toOutputScript(at(0, 0), network), value: 10_000 } })
      .addOutput({ address: at(1, 24), value: 9_000 })
      .toHex();
    const transactions = Array.from({ length: 24 }, (_, i) => ({ id: String(i), inputs: [], outputs: [{ address: at(1, i), value: 1 }] }));
    const utxos = [{ txHash: '01'.repeat(32), index: 0, value: 10_000, address: at(0, 0), derivationIndex: 0 }];
    const { review } = effectScope().run(() => useBitcoinPsbtReview(() => ({
      psbtHex, utxos, transactions, wallet: { publicKey: xpub, addressType: 'segwit', network: 'Testnet' },
    })))!;
    await vi.waitFor(() => expect(review.value).not.toBeNull());
    expect(review.value!.outputs).toMatchObject([{ address: at(1, 24), own: true, change: true }]);
  });
});
