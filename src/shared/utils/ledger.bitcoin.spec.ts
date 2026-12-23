// A Bitcoin send from a Ledger signs through hw-app-btc's signPsbtBuffer, the method the
// installed library has (issue 1324): it used to call a `signPsbt` that doesn't exist.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import { createRequire } from 'node:module';

// bitcoinjs-lib is externalized to Node by Vitest and checks keys against Node's Buffer,
// while the sources get the polyfill. Hand the sources Node's Buffer too (the bundles use
// one Buffer, so the extension is unaffected).
vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire: requireFrom } = await import('node:module');
  const { Buffer } = requireFrom(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});

const device = vi.hoisted(() => ({ signPsbtBuffer: vi.fn(), getWalletXpub: vi.fn(), getWalletPublicKey: vi.fn() }));
vi.mock('@ledgerhq/hw-app-btc', () => ({
  default: class {
    signPsbtBuffer = device.signPsbtBuffer;
    getWalletXpub = device.getWalletXpub;
    getWalletPublicKey = device.getWalletPublicKey;
  },
}));
vi.mock('@ledgerhq/hw-app-btc/lib/getAppAndVersion', () => ({ getAppAndVersion: vi.fn(async () => ({ version: '2.2.0' })) }));
vi.mock('@/plugins/hardwareLoading', () => ({ default: { setText: vi.fn(), setLoading: vi.fn() } }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn(), fireSuccess: vi.fn() } }));

const getTransactionHex = vi.hoisted(() => vi.fn<(txid: string) => Promise<string>>());
vi.mock('@/api/bitcoin-api', () => ({ BitcoinApi: class { getTransactionHex = getTransactionHex; } }));

import { deserializePsbt } from '@ledgerhq/hw-app-btc/lib/signPsbt/parsePsbt';
import type { SignPsbtBufferOptions } from '@ledgerhq/hw-app-btc/lib/signPsbt/types';
import { HDKey } from '@scure/bip32';
import ledger from './ledger';
import { deriveBitcoinAccountXpub, deriveBitcoinRootKey } from '@/chains/bitcoin/bitcoinKeyManager';
import { signPsbtWithMnemonic } from '@/chains/bitcoin/bitcoinSigner';

const { Buffer: NodeBuffer } = createRequire(import.meta.url)('node:buffer') as typeof import('node:buffer');

// Fixed test vector — never used to hold funds.
const PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const xpub = deriveBitcoinAccountXpub(PHRASE, 'Testnet', 'segwit');

/** The same key in other version bytes, as a device app encodes it. */
function withVersion(extended: string, version: number): string {
  const key = HDKey.fromExtendedKey(extended);
  return new HDKey({
    versions: { private: 0, public: version },
    depth: key.depth,
    index: key.index,
    parentFingerprint: key.parentFingerprint,
    chainCode: key.chainCode!,
    publicKey: key.publicKey!,
  }).publicExtendedKey;
}
const account = { xpub, network: 'Testnet', addressType: 'segwit', accountIndex: 0 };

const script = (chain: number, index: number) => bitcoin.payments.p2wpkh({
  pubkey: NodeBuffer.from(deriveBitcoinRootKey(PHRASE).derive(`m/84'/1'/0'/${chain}/${index}`).publicKey!),
}).output!;

/** A send of one coin on a later receive address, as a dApp builds it: no derivation. */
const unsigned = new bitcoin.Psbt({ network: bitcoin.networks.testnet })
  .addInput({ hash: NodeBuffer.alloc(32, 7), index: 1, witnessUtxo: { script: script(0, 4), value: 30_000 } })
  .addOutput({ script: script(1, 0), value: 29_000 });

/** The device: signs what it is handed with the account's key and answers as hw-app-btc does, in PSBT v2. */
async function signLikeTheDevice(psbt: Buffer, _options: SignPsbtBufferOptions): Promise<{ psbt: Buffer }> {
  const signed = signPsbtWithMnemonic(bitcoin.Psbt.fromBuffer(psbt).toHex(), PHRASE, 'Testnet');
  const answer = deserializePsbt(psbt);
  signed.data.inputs.forEach((input, i) => input.partialSig!.forEach(({ pubkey, signature }) => answer.setInputPartialSig(i, pubkey, signature)));
  return { psbt: answer.serialize() };
}

beforeEach(() => {
  getTransactionHex.mockReset().mockRejectedValue(new Error('unknown transaction'));
  device.signPsbtBuffer.mockReset().mockImplementation(signLikeTheDevice);
  vi.spyOn(ledger, 'connectViaUSB').mockResolvedValue({} as never);
});

describe('ledger.signBitcoinTransaction', () => {
  it('asks the device with signPsbtBuffer, the account path, address format and the wallet’s addresses', async () => {
    await ledger.signBitcoinTransaction(unsigned.toHex(), account);

    expect(device.signPsbtBuffer).toHaveBeenCalledTimes(1);
    const [buffer, options] = device.signPsbtBuffer.mock.calls[0] as [Buffer, SignPsbtBufferOptions];
    expect(NodeBuffer.from(buffer).equals(unsigned.toBuffer())).toBe(true);
    expect(options).toMatchObject({ finalizePsbt: false, accountPath: "m/84'/1'/0'", addressFormat: 'bech32' });
    expect(options.knownAddressDerivations.get(script(0, 4).subarray(2).toString('hex'))?.path)
      .toEqual([0x80000054, 0x80000001, 0x80000000, 0, 4]);
  });

  it('returns the approved PSBT, in hex, with the device’s signature', async () => {
    const signedHex = await ledger.signBitcoinTransaction(unsigned.toBase64(), account);

    const signed = bitcoin.Psbt.fromHex(signedHex, { network: bitcoin.networks.testnet });
    expect(signed.data.globalMap.unsignedTx.toBuffer().equals(unsigned.data.globalMap.unsignedTx.toBuffer())).toBe(true);
    expect(signed.validateSignaturesOfInput(0, (pubkey, hash, signature) => ecc.verify(hash, pubkey, signature))).toBe(true);
    expect(() => signed.finalizeAllInputs().extractTransaction()).not.toThrow();
  });

  it.each([
    ["Failed to execute 'requestDevice' on 'USB': No device selected.", 'wallet.ledgerNoDevice'],
    ["Failed to execute 'requestDevice' on 'USB': Must be handling a user gesture to show a permission request.", 'wallet.ledgerPickAgain'],
  ])('says what to do, not the browser’s words: %s', async (raw, key) => {
    const { default: i18n } = await import('@/plugins/i18n');
    vi.spyOn(ledger, 'connectViaUSB').mockRejectedValue(new Error(raw));
    await expect(ledger.signBitcoinTransaction(unsigned.toHex(), account)).rejects.toThrow(i18n.t(key) as string);
  });

  // Without them the device warns "Unverified inputs": it cannot check the amounts it spends.
  describe('the transactions its coins come from', () => {
    const previous = (value: number) => {
      const tx = new bitcoin.Transaction();
      tx.addInput(NodeBuffer.alloc(32, 9), 0);
      tx.addOutput(script(0, 4), value);
      tx.addOutput(script(0, 5), value);
      return tx;
    };
    const spending = (tx: bitcoin.Transaction) => new bitcoin.Psbt({ network: bitcoin.networks.testnet })
      .addInput({ hash: tx.getId(), index: 0, witnessUtxo: { script: script(0, 4), value: 30_000 } })
      .addInput({ hash: tx.getId(), index: 1, witnessUtxo: { script: script(0, 5), value: 30_000 } })
      .addOutput({ script: script(1, 0), value: 59_000 });
    const handed = () => bitcoin.Psbt.fromBuffer(NodeBuffer.from(device.signPsbtBuffer.mock.calls[0][0] as Buffer));

    it('go to the device, one read each, and the answer is still the approved PSBT', async () => {
      const tx = previous(30_000);
      getTransactionHex.mockResolvedValue(tx.toHex());
      const signedHex = await ledger.signBitcoinTransaction(spending(tx).toHex(), account);

      expect(getTransactionHex.mock.calls).toEqual([[tx.getId()]]);
      expect(handed().data.inputs.map((input) => input.nonWitnessUtxo?.toString('hex'))).toEqual([tx.toHex(), tx.toHex()]);
      const signed = bitcoin.Psbt.fromHex(signedHex);
      expect(signed.data.inputs.every((input) => !input.nonWitnessUtxo && input.partialSig?.length === 1)).toBe(true);
    });

    it.each([
      ['is another transaction', () => Promise.resolve(previous(1).toHex())],
      ['is not one', () => Promise.resolve('zz')],
      ['cannot be read', () => Promise.reject(new Error('timeout'))],
    ])('are left out when what the explorer has %s, so the device warns', async (_name, answer) => {
      getTransactionHex.mockImplementation(answer);
      await ledger.signBitcoinTransaction(spending(previous(30_000)).toHex(), account);
      expect(handed().data.inputs.some((input) => input.nonWitnessUtxo)).toBe(false);
    });
  });

  it('fails when the device signs nothing', async () => {
    device.signPsbtBuffer.mockImplementation(async (psbt: Buffer) => ({ psbt: deserializePsbt(psbt).serialize() }));

    await expect(ledger.signBitcoinTransaction(unsigned.toHex(), account)).rejects.toThrow('did not sign');
  });
});

// Issue 1327: a testnet account is asked for at coin type 1' and stored in the wallet's xpub
// form (a tpub would be refused by every derivation), and verified at the same path. The
// Bitcoin Test app exports only a tpub, and hw-app-btc refuses a key in another version than
// the one asked for, so testnet asks for a tpub and converts it.
describe('ledger Bitcoin pairing and verification', () => {
  beforeEach(() => {
    vi.spyOn(ledger, 'connectViaUSB').mockResolvedValue({ deviceModel: { productName: 'Nano X' } } as never);
    device.getWalletXpub.mockReset().mockResolvedValue(xpub);
    device.getWalletPublicKey.mockReset().mockResolvedValue({ bitcoinAddress: 'tb1q-shown' });
  });

  it.each([
    ['Mainnet', "m/84'/0'/0'", 0x0488b21e],
    ['Testnet', "m/84'/1'/0'", 0x043587cf],
  ])('asks for the %s account at %s in the app\'s own version, and stores an xpub', async (network, path, version) => {
    device.getWalletXpub.mockResolvedValue(withVersion(xpub, version));

    const result = await ledger.initBitcoinLedger(false, 'segwit', 0, network);

    expect(device.getWalletXpub).toHaveBeenCalledWith({ path, xpubVersion: version });
    expect(result.xpub).toBe(xpub);
  });

  it('verifies a testnet address at the path the wallet derives it at', async () => {
    await ledger.verifyBitcoinAddress('segwit', 0, 2, true, true, 'Testnet');

    expect(device.getWalletPublicKey).toHaveBeenCalledWith("m/84'/1'/0'/1/2", { format: 'bech32', verify: true });
  });
});
