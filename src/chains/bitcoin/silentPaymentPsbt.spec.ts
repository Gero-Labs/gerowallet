import { describe, expect, it, vi } from 'vitest';
import * as bitcoin from 'bitcoinjs-lib';
import { createRequire } from 'node:module';

// bitcoinjs-lib checks keys against Node's Buffer while the sources get the polyfill
// (as in bitcoinSigner.spec.ts): hand the sources Node's Buffer too
vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire: requireFrom } = await import('node:module');
  const { Buffer } = requireFrom(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});
import * as ecc from 'tiny-secp256k1';
import * as bip39 from 'bip39';
import { HDKey } from '@scure/bip32';
import { signAndFinalizePsbt } from './bitcoinSigner';
import { buildSimpleSendPsbt } from './bitcoinPsbtBuilder';
import { deriveBitcoinRootKey } from './bitcoinKeyManager';
import {
  bytesToHex, decodeSilentPaymentAddress, deriveSilentPaymentKeys, publicKeyOf, silentPaymentAddressOf,
  silentPaymentOutputs, silentPaymentSpendKey,
} from './silentPayments';
import {
  silentPaymentPlaceholderAddress, silentPaymentPlaceholderScript, taprootScriptOf, withSilentPaymentOutputs,
} from './silentPaymentPsbt';
import type { IUnifiedUtxo } from '@/chains/common/interfaces';

bitcoin.initEccLib(ecc);
const { Buffer: NodeBuffer } = createRequire(import.meta.url)('node:buffer') as typeof import('node:buffer');

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const NET = 'Testnet';
const network = bitcoin.networks.testnet;
const root = HDKey.fromMasterSeed(bip39.mnemonicToSeedSync(MNEMONIC));
// A recipient that is not this wallet
const recipientKeys = deriveSilentPaymentKeys(HDKey.fromMasterSeed(new Uint8Array(32).fill(9)), NET, 0);
const recipientAddress = silentPaymentAddressOf(recipientKeys, NET);
const recipient = decodeSilentPaymentAddress(recipientAddress, NET)!;

function segwitUtxo(index: number, txid: string, value: bigint): IUnifiedUtxo {
  const key = root.derive(`m/84'/1'/0'/0/${index}`);
  const address = bitcoin.payments.p2wpkh({ pubkey: NodeBuffer.from(key.publicKey!), network }).address!;
  return { txHash: txid, index: 0, address, value, confirmed: true, derivationChain: 0, derivationIndex: index } as IUnifiedUtxo;
}

describe('silent payment send', () => {
  it('fills the placeholder with the output the inputs derive, and signs', () => {
    const utxos = [segwitUtxo(0, '11'.repeat(32), 60_000n), segwitUtxo(1, '22'.repeat(32), 60_000n)];
    const change = segwitUtxo(2, '00'.repeat(32), 0n).address;
    const unsigned = buildSimpleSendPsbt(utxos, silentPaymentPlaceholderAddress(recipient, NET), 100_000n, change, 2, NET);

    const signed = signAndFinalizePsbt(unsigned.raw.hex, MNEMONIC, NET, 'segwit', 0, { recipients: [recipient] });
    const tx = signed.raw.tx;

    const keys = tx.ins.map((txIn) => {
      const txid = Buffer.from(txIn.hash).reverse().toString('hex');
      const n = txid === '11'.repeat(32) ? 0 : 1;
      return { privateKey: root.derive(`m/84'/1'/0'/0/${n}`).privateKey!, taproot: false };
    });
    const outpoints = tx.ins.map((txIn) => ({ txid: Buffer.from(txIn.hash).reverse().toString('hex'), vout: txIn.index }));
    const [expected] = silentPaymentOutputs(keys, outpoints, [recipient]);

    const scripts = tx.outs.map((o) => Buffer.from(o.script).toString('hex'));
    expect(scripts).toContain(taprootScriptOf(expected).toString('hex'));
    expect(scripts).not.toContain(silentPaymentPlaceholderScript(recipient).toString('hex'));
    // Same value and fee as the PSBT the coins were chosen for
    expect(tx.outs.reduce((s, o) => s + o.value, 0)).toBe(unsigned.raw.psbt.txOutputs.reduce((s, o) => s + o.value, 0));
  });

  it('refuses a PSBT whose placeholder is missing', () => {
    const utxos = [segwitUtxo(0, '11'.repeat(32), 60_000n)];
    const unsigned = buildSimpleSendPsbt(utxos, utxos[0].address, 10_000n, utxos[0].address, 2, NET);
    expect(() => signAndFinalizePsbt(unsigned.raw.hex, MNEMONIC, NET, 'segwit', 0, { recipients: [recipient] })).toThrow(/missing/);
  });

  it('refuses to fill a placeholder into a PSBT that already holds a signature', () => {
    const utxos = [segwitUtxo(0, '11'.repeat(32), 60_000n)];
    const unsigned = buildSimpleSendPsbt(utxos, silentPaymentPlaceholderAddress(recipient, NET), 10_000n, utxos[0].address, 2, NET);
    const psbt = unsigned.raw.psbt;
    const key = root.derive("m/84'/1'/0'/0/0");
    psbt.signInput(0, { publicKey: NodeBuffer.from(key.publicKey!), sign: (h: Buffer) => NodeBuffer.from(ecc.sign(h, key.privateKey!)) });
    expect(() => withSilentPaymentOutputs(psbt, network, [recipient], [{ privateKey: key.privateKey!, taproot: false }])).toThrow(/signed/);
  });
});

describe('spending a found silent payment output', () => {
  it('signs the key path with b_spend + tweak and no BIP-86 tweak', () => {
    const own = deriveSilentPaymentKeys(root, NET, 0);
    const tweak = new Uint8Array(32).fill(5);
    const key = silentPaymentSpendKey(own.spend, tweak);
    const outputKey = ecc.pointFromScalar(key, true)!.slice(1);
    const address = bitcoin.address.fromOutputScript(NodeBuffer.from(taprootScriptOf(outputKey)), network);
    const utxo = { txHash: '33'.repeat(32), index: 1, address, value: 50_000n, confirmed: true } as IUnifiedUtxo;
    const dest = segwitUtxo(3, '00'.repeat(32), 0n).address;
    const unsigned = buildSimpleSendPsbt([utxo], dest, 20_000n, dest, 2, NET);

    const signed = signAndFinalizePsbt(unsigned.raw.hex, MNEMONIC, NET, 'segwit', 0, { found: { [address]: bytesToHex(tweak) } });
    const tx = signed.raw.tx;
    const sig = tx.ins[0].witness[0];
    expect(tx.ins[0].witness).toHaveLength(1);
    const hash = tx.hashForWitnessV1(0, [NodeBuffer.from(taprootScriptOf(outputKey))], [50_000], bitcoin.Transaction.SIGHASH_DEFAULT);
    expect(ecc.verifySchnorr(hash, outputKey, sig.subarray(0, 64))).toBe(true);
    expect(bytesToHex(publicKeyOf(own.spend))).toHaveLength(66);
  });
});

// A real wallet with and without a BIP-39 passphrase: every silent payment key comes from the
// phrase plus passphrase, as the worker opens it (walletBg.openBitcoinSeed), never from the
// phrase alone
describe.each([
  { label: 'without a passphrase', passphrase: '' },
  { label: 'with a passphrase', passphrase: 'TREZOR correct horse' },
])('silent payments for a wallet $label', ({ passphrase }) => {
  const seed = { mnemonic: MNEMONIC, passphrase };
  const walletRoot = deriveBitcoinRootKey(seed);

  function walletUtxo(index: number, txid: string, value: bigint): IUnifiedUtxo {
    const key = walletRoot.derive(`m/84'/1'/0'/0/${index}`);
    const address = bitcoin.payments.p2wpkh({ pubkey: NodeBuffer.from(key.publicKey!), network }).address!;
    return { txHash: txid, index: 0, address, value, confirmed: true, derivationChain: 0, derivationIndex: index } as IUnifiedUtxo;
  }

  it('derives its own scan and spend keys, and so its own sp address', () => {
    const own = deriveSilentPaymentKeys(walletRoot, NET, 0);
    const phraseOnly = deriveSilentPaymentKeys(root, NET, 0);
    const same = passphrase === '';
    expect(bytesToHex(own.scan) === bytesToHex(phraseOnly.scan)).toBe(same);
    expect(bytesToHex(own.spend) === bytesToHex(phraseOnly.spend)).toBe(same);
    expect(silentPaymentAddressOf(own, NET) === silentPaymentAddressOf(phraseOnly, NET)).toBe(same);
  });

  it('pays an sp address with the input keys of this wallet', () => {
    const utxos = [walletUtxo(0, '44'.repeat(32), 80_000n)];
    const change = walletUtxo(1, '00'.repeat(32), 0n).address;
    const unsigned = buildSimpleSendPsbt(utxos, silentPaymentPlaceholderAddress(recipient, NET), 30_000n, change, 2, NET);

    const signed = signAndFinalizePsbt(unsigned.raw.hex, seed, NET, 'segwit', 0, { recipients: [recipient] });

    const [expected] = silentPaymentOutputs(
      [{ privateKey: walletRoot.derive("m/84'/1'/0'/0/0").privateKey!, taproot: false }],
      [{ txid: '44'.repeat(32), vout: 0 }],
      [recipient],
    );
    const scripts = signed.raw.tx.outs.map((o) => Buffer.from(o.script).toString('hex'));
    expect(scripts).toContain(taprootScriptOf(expected).toString('hex'));
  });

  it('spends an output found for its own spend key', () => {
    const own = deriveSilentPaymentKeys(walletRoot, NET, 0);
    const tweak = new Uint8Array(32).fill(7);
    const outputKey = ecc.pointFromScalar(silentPaymentSpendKey(own.spend, tweak), true)!.slice(1);
    const address = bitcoin.address.fromOutputScript(NodeBuffer.from(taprootScriptOf(outputKey)), network);
    const utxo = { txHash: '55'.repeat(32), index: 0, address, value: 40_000n, confirmed: true } as IUnifiedUtxo;
    const dest = walletUtxo(2, '00'.repeat(32), 0n).address;
    const unsigned = buildSimpleSendPsbt([utxo], dest, 10_000n, dest, 2, NET);

    const signed = signAndFinalizePsbt(unsigned.raw.hex, seed, NET, 'segwit', 0, { found: { [address]: bytesToHex(tweak) } });

    const tx = signed.raw.tx;
    const hash = tx.hashForWitnessV1(0, [NodeBuffer.from(taprootScriptOf(outputKey))], [40_000], bitcoin.Transaction.SIGHASH_DEFAULT);
    expect(ecc.verifySchnorr(hash, outputKey, tx.ins[0].witness[0].subarray(0, 64))).toBe(true);
  });
});
