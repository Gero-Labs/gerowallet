import { describe, expect, it, vi } from 'vitest';

vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire: requireFrom } = await import('node:module');
  const { Buffer } = requireFrom(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});

import * as bitcoin from 'bitcoinjs-lib';
import type { IUnifiedUtxo } from '@/chains/common/interfaces';
import { deriveBitcoinAccountXpubs, deriveBitcoinAddress } from './bitcoinKeyManager';
import { bitcoinAccountPath } from './bitcoinPaths';
import { buildSimpleSendPsbt } from './bitcoinPsbtBuilder';
import { signAndFinalizePsbt } from './bitcoinSigner';
import { decodeSilentPaymentAddress, encodeSilentPaymentAddress, publicKeyOf } from './silentPayments';
import { silentPaymentPlaceholderAddress } from './silentPaymentPsbt';
import { buildReplacement, minimumRate, readOriginal, SpeedUpError, type ReplacementOptions } from './replacementTx';
import { outpointsOf } from './sendRecords';

// BIP-39 test phrase, never used to hold funds.
const PHRASE = `${'abandon '.repeat(11)}about`;
const OTHER = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
const NET = 'Testnet';

function wallet(type: 'segwit' | 'taproot', network = NET) {
  const xpub = deriveBitcoinAccountXpubs(PHRASE, network, type, [0])[0];
  const at = (index: number) => deriveBitcoinAddress(xpub, network, type, 0, index);
  const account = { xpub, path: bitcoinAccountPath(network, type, 0), masterFingerprint: '73c5da0a' };
  const coin = (n: number, value: number, index = 0): IUnifiedUtxo => ({
    txHash: n.toString(16).padStart(2, '0').repeat(32), index: n, address: at(index), value: BigInt(value),
    confirmed: true, raw: {}, derivationChain: 0, derivationIndex: index,
  });
  const sign = (psbtHex: string, recipients?: Parameters<typeof signAndFinalizePsbt>[5]) =>
    signAndFinalizePsbt(psbtHex, PHRASE, network, type, 0, recipients);
  return { type, network, account, at, coin, sign, change: at(0) };
}
type Wallet = ReturnType<typeof wallet>;

function sent(w: Wallet, coins: IUnifiedUtxo[], amount: number, feeRate = 1, to = w.network === NET ? OTHER : 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4') {
  const psbtHex = buildSimpleSendPsbt(coins, to, BigInt(amount), w.change, feeRate, w.network, w.account, 167_000).raw.hex;
  const tx = w.sign(psbtHex);
  return readOriginal({ txid: tx.id, network: w.network, txHex: tx.hex, psbtHex, silentPayment: false, createdAt: 0 }, w.change);
}
const options = (w: Wallet, feeRate: number, more: Partial<ReplacementOptions> = {}): ReplacementOptions =>
  ({ feeRate, network: w.network, changeAddress: w.change, account: w.account, utxos: [], ...more });
const code = (run: () => unknown) => {
  try { run(); } catch (e) { if (e instanceof SpeedUpError) return e.code; throw e; }
  return null;
};

describe.each(['segwit', 'taproot'] as const)('a %s replacement', (type) => {
  const w = wallet(type);

  it('spends the same coins, pays the same people, and takes the fee from the change', () => {
    const original = sent(w, [w.coin(1, 60_000), w.coin(2, 50_000, 3)], 100_000);
    const built = buildReplacement(original, options(w, 7));
    const tx = bitcoin.Transaction.fromHex(w.sign(built.psbtHex).hex);

    expect(outpointsOf(tx)).toEqual(outpointsOf(original.tx));
    expect(tx.ins.map((i) => i.sequence)).toEqual(original.tx.ins.map((i) => i.sequence));
    expect(tx.locktime).toBe(167_000);
    expect(tx.outs[0]).toEqual(original.tx.outs[0]);
    expect(tx.outs[1].script).toEqual(original.tx.outs[1].script);
    expect(BigInt(original.tx.outs[1].value - tx.outs[1].value)).toBe(built.fee - original.fee);
    expect(built.addedCoin).toBe(false);
    // The signed transaction really pays the chosen rate, and not much more
    const rate = Number(built.fee) / tx.virtualSize();
    expect(rate).toBeGreaterThanOrEqual(7);
    expect(rate).toBeLessThan(7.2);
  });

  it('meets both BIP-125 fee rules at the minimum rate, and refuses anything lower', () => {
    const original = sent(w, [w.coin(1, 60_000)], 20_000, 3);
    const min = minimumRate(original);
    const built = buildReplacement(original, options(w, min));
    const tx = bitcoin.Transaction.fromHex(w.sign(built.psbtHex).hex);
    expect(built.fee).toBeGreaterThanOrEqual(original.fee + BigInt(tx.virtualSize()));
    expect(Number(built.fee) / tx.virtualSize()).toBeGreaterThan(Number(original.fee) / original.vsize);
    expect(code(() => buildReplacement(original, options(w, min - 1)))).toBe('RATE_TOO_LOW');
    expect(code(() => buildReplacement(original, options(w, min + 0.5)))).toBe('RATE_TOO_LOW');
  });

  it('adds the smallest coin that covers the fee when the change cannot, and brings change back', () => {
    const original = sent(w, [w.coin(1, 20_000)], 19_000);
    const utxos = [w.coin(1, 20_000), w.coin(5, 90_000), w.coin(6, 30_000, 2), w.coin(7, 700), { ...w.coin(8, 25_000), confirmed: false }];
    const built = buildReplacement(original, options(w, 20, { utxos }));
    const tx = bitcoin.Transaction.fromHex(w.sign(built.psbtHex).hex);
    expect(built.addedCoin).toBe(true);
    expect(outpointsOf(tx)).toEqual([...outpointsOf(original.tx), `${'06'.repeat(32)}:6`]);
    expect(tx.outs[0]).toEqual(original.tx.outs[0]);
    expect(tx.outs).toHaveLength(2);
    expect(BigInt(tx.outs[1].value)).toBe(50_000n - 19_000n - built.fee);
    expect(Number(built.fee) / tx.virtualSize()).toBeGreaterThanOrEqual(20);
  });
});

describe.each(['segwit', 'taproot'] as const)('a %s send whose change went to a fresh address', (type) => {
  const w = wallet(type);
  const xpub = w.account.xpub;
  const fresh = (index: number) => ({ address: deriveBitcoinAddress(xpub, NET, type, 1, index), chain: 1 as const, index });
  const scriptOf = (address: string) => bitcoin.address.toOutputScript(address, bitcoin.networks.testnet);
  function sentWithChange(coins: IUnifiedUtxo[], amount: number, index: number, to = OTHER) {
    const psbtHex = buildSimpleSendPsbt(coins, to, BigInt(amount), fresh(index), 1, NET, w.account, 167_000).raw.hex;
    const tx = w.sign(psbtHex);
    return readOriginal({ txid: tx.id, network: NET, txHex: tx.hex, psbtHex, silentPayment: false, createdAt: 0 }, w.change);
  }

  it('keeps that address in the replacement, not the next fresh one', () => {
    const original = sentWithChange([w.coin(1, 60_000)], 20_000, 4);
    expect(original.changeIndex).toBe(1);
    const built = buildReplacement(original, options(w, 9, { changeAddress: fresh(5) }));
    const psbt = bitcoin.Psbt.fromHex(built.psbtHex);
    expect(psbt.txOutputs.map((o) => o.script)).toEqual([scriptOf(OTHER), scriptOf(fresh(4).address)]);
    // Still named by its path, so a device shows no second payment and it can be sped up again
    const [at] = psbt.data.outputs[1].bip32Derivation ?? psbt.data.outputs[1].tapBip32Derivation!;
    expect(at.path).toBe(`${w.account.path}/1/4`);
    const tx = w.sign(built.psbtHex);
    const again = readOriginal({ txid: tx.id, network: NET, txHex: tx.hex, psbtHex: built.psbtHex, silentPayment: false, createdAt: 0 }, w.change);
    expect(again.changeIndex).toBe(1);
  });

  it('uses the next fresh address when the original had no change and a coin joins', () => {
    const original = sentWithChange([w.coin(1, 20_000)], 19_700, 4);
    expect(original.changeIndex).toBeNull();
    const built = buildReplacement(original, options(w, 5, { changeAddress: fresh(5), utxos: [w.coin(6, 30_000)] }));
    const psbt = bitcoin.Psbt.fromHex(built.psbtHex);
    expect(psbt.txOutputs[1].script).toEqual(scriptOf(fresh(5).address));
    expect((psbt.data.outputs[1].bip32Derivation ?? psbt.data.outputs[1].tapBip32Derivation!)[0].path).toBe(`${w.account.path}/1/5`);
  });

  it('takes nothing from a payment to the wallet itself', () => {
    const original = sentWithChange([w.coin(1, 60_000)], 20_000, 4, w.change);
    const tx = bitcoin.Transaction.fromHex(w.sign(buildReplacement(original, options(w, 9)).psbtHex).hex);
    expect(tx.outs[0]).toEqual(original.tx.outs[0]);
    expect(tx.outs[1].value).toBeLessThan(original.tx.outs[1].value);
  });
});

describe('a replacement', () => {
  const w = wallet('segwit');

  it('combines coins when no single one is enough, and says when there are not enough', () => {
    const original = sent(w, [w.coin(1, 20_000)], 19_000);
    const small = [w.coin(4, 9_000), w.coin(5, 9_000), w.coin(6, 9_000)];
    const built = buildReplacement(original, options(w, 50, { utxos: small }));
    expect(bitcoin.Psbt.fromHex(built.psbtHex).inputCount).toBe(3);
    expect(code(() => buildReplacement(original, options(w, 50, { utxos: small.slice(0, 1) })))).toBe('NOT_ENOUGH');
  });

  it('puts change that would be dust into the fee', () => {
    const original = sent(w, [w.coin(1, 20_000)], 18_600);
    expect(original.changeIndex).toBe(1);
    const built = buildReplacement(original, options(w, 8));
    const tx = bitcoin.Transaction.fromHex(w.sign(built.psbtHex).hex);
    expect(tx.outs).toEqual([original.tx.outs[0]]);
    expect(built.fee).toBe(1_400n);
  });

  it('never uses a coin another pending send holds, nor a protected small coin on mainnet', () => {
    const original = sent(w, [w.coin(1, 20_000)], 19_000);
    const reserved = new Set([`${'05'.repeat(32)}:5`]);
    expect(code(() => buildReplacement(original, options(w, 20, { utxos: [w.coin(5, 90_000)], reserved })))).toBe('NOT_ENOUGH');
    const main = wallet('segwit', 'Mainnet');
    const onMain = sent(main, [main.coin(1, 20_000)], 19_000);
    expect(code(() => buildReplacement(onMain, options(main, 20, { utxos: [main.coin(5, 10_000)] })))).toBe('NOT_ENOUGH');
  });

  it('treats a lone output to the wallet itself as the payment, not as change', () => {
    const original = sent(w, [w.coin(1, 20_000)], 19_700, 1, w.change);
    expect(original.tx.outs).toHaveLength(1);
    expect(original.changeIndex).toBeNull();
    expect(code(() => buildReplacement(original, options(w, 5)))).toBe('NOT_ENOUGH');
  });

  it('holds the wallet\'s fee limits', () => {
    const original = sent(w, [w.coin(1, 20_000_000)], 19_000);
    expect(code(() => buildReplacement(original, options(w, 1001)))).toBe('FEE_LIMIT');
    // 15 inputs: over 1,000 vB, so the top rate passes the absolute cap
    const many = sent(w, Array.from({ length: 15 }, (_, i) => w.coin(i + 1, 1_500_000)), 21_100_000);
    expect(code(() => buildReplacement(many, options(w, 1000)))).toBe('FEE_LIMIT');
  });

  it('refuses a record whose bytes are not the transaction it names, or that does not signal', () => {
    const psbtHex = buildSimpleSendPsbt([w.coin(1, 60_000)], OTHER, 20_000n, w.change, 1, NET, w.account).raw.hex;
    const tx = w.sign(psbtHex);
    const record = { txid: tx.id, network: NET, txHex: tx.hex, psbtHex, silentPayment: false, createdAt: 0 };
    expect(code(() => readOriginal({ ...record, txid: 'ab'.repeat(32) }, w.change))).toBe('NOT_AVAILABLE');
    const otherPsbt = buildSimpleSendPsbt([w.coin(2, 60_000)], OTHER, 20_000n, w.change, 1, NET, w.account).raw.hex;
    expect(code(() => readOriginal({ ...record, psbtHex: otherPsbt }, w.change))).toBe('NOT_AVAILABLE');
    const final = bitcoin.Psbt.fromHex(psbtHex);
    final.setInputSequence(0, 0xffffffff);
    const finalTx = w.sign(final.toHex());
    expect(code(() => readOriginal({ ...record, txid: finalTx.id, txHex: finalTx.hex, psbtHex: final.toHex() }, w.change))).toBe('NOT_AVAILABLE');
  });

  it('keeps a silent payment\'s real output, and never gives it another coin', () => {
    const scan = publicKeyOf(new Uint8Array(32).fill(3));
    const spend = publicKeyOf(new Uint8Array(32).fill(4));
    const recipient = decodeSilentPaymentAddress(encodeSilentPaymentAddress(scan, spend, NET), NET)!;
    const placeholder = silentPaymentPlaceholderAddress(recipient, NET);
    const psbtHex = buildSimpleSendPsbt([w.coin(1, 20_000)], placeholder, 10_000n, w.change, 1, NET, w.account).raw.hex;
    const tx = w.sign(psbtHex, { recipients: [recipient] });
    const original = readOriginal({ txid: tx.id, network: NET, txHex: tx.hex, psbtHex, silentPayment: true, createdAt: 0 }, w.change);

    const replaced = bitcoin.Transaction.fromHex(w.sign(buildReplacement(original, options(w, 10)).psbtHex).hex);
    expect(replaced.outs[0]).toEqual(original.tx.outs[0]);
    expect(bitcoin.address.fromOutputScript(replaced.outs[0].script, bitcoin.networks.testnet)).not.toBe(placeholder);
    expect(code(() => buildReplacement(original, options(w, 100, { utxos: [w.coin(5, 900_000)] })))).toBe('SILENT_PAYMENT');
  });
});
