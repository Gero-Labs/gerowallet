// A Bitcoin wallet may have a BIP-39 passphrase ("25th word"). Every key of the wallet
// comes from the phrase with it, an empty one is the plain phrase as before, and the
// sealed form a wallet record holds derives the same keys.
import { describe, expect, it, vi } from 'vitest';
import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import { createRequire } from 'node:module';
import * as bip39 from 'bip39';
import { mnemonicToSeedSync as scureMnemonicToSeed } from '@scure/bip39';
import { HDKey } from '@scure/bip32';

// See bitcoinSigner.spec.ts: hand the sources Node's Buffer, which bitcoinjs-lib checks keys against.
vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire: requireFrom } = await import('node:module');
  const { Buffer } = requireFrom(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});

import {
  bitcoinMasterFingerprint,
  bitcoinSeedFingerprint,
  deriveBitcoinAccountXpub,
  deriveBitcoinAccountXpubs,
  deriveBitcoinAddress,
  deriveBitcoinRootKey,
} from './bitcoinKeyManager';
import { signPsbtWithMnemonic } from './bitcoinSigner';
import { sealableSeedText } from '@/shared/utils/seedSecret';
import { deriveAccountXpubsFromMnemonic } from '@/shared/utils/softwareAccounts';

const { Buffer: NodeBuffer } = createRequire(import.meta.url)('node:buffer') as typeof import('node:buffer');

// Fixed test vectors, never used to hold funds.
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const LEGAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

// The official BIP-39 test vectors (trezor/python-mnemonic vectors.json), all with the passphrase "TREZOR".
const TREZOR_VECTORS = [
  {
    mnemonic: ABANDON,
    seed: 'c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04',
    xprv: 'xprv9s21ZrQH143K3h3fDYiay8mocZ3afhfULfb5GX8kCBdno77K4HiA15Tg23wpbeF1pLfs1c5SPmYHrEpTuuRhxMwvKDwqdKiGJS9XFKzUsAF',
  },
  {
    mnemonic: LEGAL,
    seed: '2e8905819b8723fe2c1d161860e5ee1830318dbf49a83bd451cfb8440c28bd6fa457fe1296106559a3c80937a1c1069be3a3a5bd381ee6260e8d9739fce1f607',
    xprv: 'xprv9s21ZrQH143K2gA81bYFHqU68xz1cX2APaSq5tt6MFSLeXnCKV1RVUJt9FWNTbrrryem4ZckN8k4Ls1H6nwdvDTvnV7zEXs2HgPezuVccsq',
  },
];

describe('BIP-39 passphrase: seed and root key', () => {
  it.each(TREZOR_VECTORS)('gives the official seed and root key for "$mnemonic" with "TREZOR"', ({ mnemonic, seed, xprv }) => {
    expect(NodeBuffer.from(bip39.mnemonicToSeedSync(mnemonic, 'TREZOR')).toString('hex')).toBe(seed);
    expect(deriveBitcoinRootKey({ mnemonic, passphrase: 'TREZOR' }).privateExtendedKey).toBe(xprv);
  });

  it('derives the same keys from the sealed text a wallet record holds', () => {
    const sealed = sealableSeedText(ABANDON, 'TREZOR');
    expect(sealed).not.toBe(ABANDON);
    expect(deriveBitcoinRootKey(sealed).privateExtendedKey).toBe(TREZOR_VECTORS[0].xprv);
  });

  it('keeps the plain phrase exactly as before when the passphrase is empty', () => {
    const plain = deriveBitcoinRootKey(ABANDON);
    expect(sealableSeedText(ABANDON, '')).toBe(ABANDON);
    expect(deriveBitcoinRootKey({ mnemonic: ABANDON, passphrase: '' }).privateExtendedKey).toBe(plain.privateExtendedKey);
    // BIP-84's own vector: the first receive address of this phrase with no passphrase
    expect(deriveBitcoinAddress(deriveBitcoinAccountXpub(ABANDON, 'Mainnet', 'segwit'), 'Mainnet', 'segwit', 0, 0))
      .toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
  });

  it('gives another master fingerprint, which PSBTs and descriptors name the wallet by', () => {
    const withPassphrase = bitcoinMasterFingerprint(deriveBitcoinRootKey({ mnemonic: ABANDON, passphrase: 'TREZOR' }));
    const independent = HDKey.fromMasterSeed(scureMnemonicToSeed(ABANDON, 'TREZOR')).fingerprint.toString(16).padStart(8, '0');
    expect(withPassphrase).toBe(independent);
    expect(withPassphrase).not.toBe(bitcoinMasterFingerprint(deriveBitcoinRootKey(ABANDON)));
  });

  it('shows the fingerprint a typed phrase and passphrase give, so a typo can be caught before restoring', () => {
    const independent = HDKey.fromMasterSeed(scureMnemonicToSeed(ABANDON, 'TREZOR')).fingerprint.toString(16).padStart(8, '0');
    expect(bitcoinSeedFingerprint({ mnemonic: ABANDON, passphrase: 'TREZOR' })).toBe(independent);
    expect(bitcoinSeedFingerprint(sealableSeedText(ABANDON, 'TREZOR'))).toBe(independent);
    expect(bitcoinSeedFingerprint({ mnemonic: ABANDON, passphrase: 'TREZRO' })).not.toBe(independent);
  });

  it('takes the passphrase exactly as typed: a trailing space is another wallet', () => {
    const typed = deriveBitcoinRootKey({ mnemonic: ABANDON, passphrase: 'TREZOR' }).privateExtendedKey;
    expect(deriveBitcoinRootKey({ mnemonic: ABANDON, passphrase: 'TREZOR ' }).privateExtendedKey).not.toBe(typed);
  });
});

describe('BIP-39 passphrase: account keys and addresses', () => {
  const seed = { mnemonic: ABANDON, passphrase: 'TREZOR' };

  /** The same account key and first receive address from an independent BIP-39/BIP-32 stack. */
  function independentAddress(path: string, network: bitcoin.Network): { xpub: string; address: string } {
    const account = HDKey.fromMasterSeed(scureMnemonicToSeed(ABANDON, 'TREZOR')).derive(path);
    const pubkey = NodeBuffer.from(account.derive('m/0/0').publicKey!);
    return { xpub: account.publicExtendedKey, address: bitcoin.payments.p2wpkh({ pubkey, network }).address! };
  }

  it('derives the account xpub and receive address of the phrase with its passphrase (mainnet)', () => {
    const expected = independentAddress("m/84'/0'/0'", bitcoin.networks.bitcoin);
    const xpub = deriveBitcoinAccountXpub(seed, 'Mainnet', 'segwit');
    expect(xpub).toBe(expected.xpub);
    expect(deriveBitcoinAddress(xpub, 'Mainnet', 'segwit', 0, 0)).toBe(expected.address);
    expect(expected.address).not.toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
  });

  it('derives added accounts with it too (testnet)', () => {
    const [account0, account1] = deriveBitcoinAccountXpubs(seed, 'Testnet', 'segwit', [0, 1]);
    const expected1 = HDKey.fromMasterSeed(scureMnemonicToSeed(ABANDON, 'TREZOR')).derive("m/84'/1'/1'").publicExtendedKey;
    expect(account1).not.toBe(account0);
    expect(account1).toBe(expected1);
  });

  it('reads accounts from a typed phrase and passphrase, or from the sealed text, alike', async () => {
    const chain = { chain: 'Bitcoin', network: 'Mainnet' };
    const typed = await deriveAccountXpubsFromMnemonic(ABANDON, [0, 1], { ...chain, passphrase: 'TREZOR' });
    const sealed = await deriveAccountXpubsFromMnemonic(sealableSeedText(ABANDON, 'TREZOR'), [0, 1], chain);
    expect(typed.map((a) => a.publicKey)).toEqual(sealed.map((a) => a.publicKey));
    expect(typed[0].publicKey).toBe(deriveBitcoinAccountXpub(seed, 'Mainnet', 'segwit'));
    expect((await deriveAccountXpubsFromMnemonic(ABANDON, [0], chain))[0].publicKey).not.toBe(typed[0].publicKey);
  });

  it('refuses a passphrase on any other chain, where Gero derives from the phrase alone', async () => {
    await expect(deriveAccountXpubsFromMnemonic(ABANDON, [0], { chain: 'Cardano', network: 'Mainnet', passphrase: 'TREZOR' }))
      .rejects.toThrow('Only Bitcoin wallets take a BIP-39 passphrase');
    await expect(deriveAccountXpubsFromMnemonic(sealableSeedText(ABANDON, 'TREZOR'), [0], { chain: 'Solana', network: 'Mainnet' }))
      .rejects.toThrow('Only Bitcoin wallets take a BIP-39 passphrase');
  });
});

describe('BIP-39 passphrase: signing', () => {
  const seed = { mnemonic: LEGAL, passphrase: 'TREZOR' };
  const pubkey = NodeBuffer.from(deriveBitcoinRootKey(seed).derive("m/84'/1'/0'/0/2").publicKey!);
  const script = bitcoin.payments.p2wpkh({ pubkey }).output!;

  function spendingOwnCoin(): bitcoin.Psbt {
    const psbt = new bitcoin.Psbt({ network: bitcoin.networks.testnet });
    psbt.addInput({ hash: NodeBuffer.alloc(32, 1), index: 0, witnessUtxo: { script, value: 10_000 } });
    return psbt.addOutput({ script, value: 9_000 });
  }

  it('signs the coins of the passphrase wallet with its keys', () => {
    const signed = signPsbtWithMnemonic(spendingOwnCoin().toHex(), seed, 'Testnet');
    expect(signed.validateSignaturesOfInput(0, (key, hash, signature) => ecc.verify(hash, key, signature))).toBe(true);
    expect(signed.data.inputs[0].partialSig![0].pubkey.toString('hex')).toBe(pubkey.toString('hex'));
    // The sealed text signs alike
    expect(signPsbtWithMnemonic(spendingOwnCoin().toHex(), sealableSeedText(LEGAL, 'TREZOR'), 'Testnet').data.inputs[0].partialSig).toHaveLength(1);
  });

  it('cannot sign them with the phrase alone, which is another wallet', () => {
    expect(() => signPsbtWithMnemonic(spendingOwnCoin().toHex(), LEGAL, 'Testnet')).toThrow('Failed to sign input 0');
  });
});
