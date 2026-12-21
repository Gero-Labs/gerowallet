import { describe, expect, it, vi } from 'vitest';

// bitcoinjs-lib checks keys with Node's Buffer; the browser polyfill is another class
vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire } = await import('node:module');
  const { Buffer } = createRequire(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});
import { HDKey } from '@scure/bip32';
import { accountDescriptors, descriptorChecksum, withChecksum } from './bitcoinDescriptor';
import { deriveBitcoinAccountXpub, deriveBitcoinAddress } from './bitcoinKeyManager';
import { TESTNET_XPUB_VERSION } from './bitcoinPaths';

// BIP-84 / BIP-86 / BIP-44 test phrase: never used to hold funds. Master fingerprint 73c5da0a.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const account = (network: string, addressType: string, masterFingerprint?: string) =>
  accountDescriptors({ xpub: deriveBitcoinAccountXpub(PHRASE, network, addressType), network, addressType, masterFingerprint });

// Checksums cross-checked against @trezor/utxo-lib's independent implementation.
const BIP84 = 'wpkh([73c5da0a/84h/0h/0h]xpub6CatWdiZiodmUeTDp8LT5or8nmbKNcuyvz7WyksVFkKB4RHwCD3XyuvPEbvqAQY3rAPshWcMLoP2fMFMKHPJ4ZeZXYVUhLv1VMrjPC7PW6V';
const BIP86 = 'tr([73c5da0a/86h/0h/0h]xpub6BgBgsespWvERF3LHQu6CnqdvfEvtMcQjYrcRzx53QJjSxarj2afYWcLteoGVky7D3UKDP9QyrLprQ3VCECoY49yfdDEHGCtMMj92pReUsQ';
const BIP44 = 'pkh([73c5da0a/44h/0h/0h]xpub6BosfCnifzxcFwrSzQiqu2DBVTshkCXacvNsWGYJVVhhawA7d4R5WSWGFNbi8Aw6ZRc1brxMyWMzG3DSSSSoekkudhUd9yLb6qx39T9nMdj';
const TESTNET84 = 'wpkh([73c5da0a/84h/1h/0h]tpubDC8msFGeGuwnKG9Upg7DM2b4DaRqg3CUZa5g8v2SRQ6K4NSkxUgd7HsL2XVWbVm39yBA4LAxysQAm397zwQSQoQgewGiYZqrA9DsP4zbQ1M';

describe('descriptorChecksum (BIP-380)', () => {
  it('matches the BIP-380 test vector', () => {
    expect(withChecksum('raw(deadbeef)')).toBe('raw(deadbeef)#89f8spxm');
  });

  it('refuses a character outside the descriptor charset', () => {
    expect(() => descriptorChecksum('wpkh(é)')).toThrow('Invalid character');
  });
});

describe('accountDescriptors', () => {
  it('describes a native SegWit account (BIP-84)', () => {
    expect(account('Mainnet', 'segwit', '73c5da0a')).toEqual({
      multipath: `${BIP84}/<0;1>/*)#qf45pmyh`,
      receive: `${BIP84}/0/*)#afwvtk2s`,
      change: `${BIP84}/1/*)#vatdkr6g`,
      hasOrigin: true,
    });
  });

  it('describes a Taproot account (BIP-86)', () => {
    const { multipath, receive, change } = account('Mainnet', 'taproot', '73c5da0a');
    expect([multipath, receive, change]).toEqual([`${BIP86}/<0;1>/*)#xf07c0qd`, `${BIP86}/0/*)#se42yddx`, `${BIP86}/1/*)#pdsteca7`]);
  });

  it('describes a legacy account (BIP-44)', () => {
    expect(account('Mainnet', 'legacy', '73c5da0a').multipath).toBe(`${BIP44}/<0;1>/*)#kw28l7md`);
  });

  it('writes a tpub and coin type 1 off Mainnet', () => {
    expect(account('Testnet', 'segwit', '73c5da0a').multipath).toBe(`${TESTNET84}/<0;1>/*)#lxek0ef2`);
  });

  it('describes the addresses the wallet derives', () => {
    // BIP-84, BIP-86 and BIP-44 first receive addresses
    const cases: Array<[string, string, string]> = [
      ['segwit', BIP84, 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'],
      ['taproot', BIP86, 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr'],
      ['legacy', BIP44, '1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA'],
    ];
    for (const [addressType, prefix, address] of cases) {
      const key = prefix.slice(prefix.indexOf(']') + 1);
      expect(deriveBitcoinAddress(key, 'Mainnet', addressType, 0, 0)).toBe(address);
    }
  });

  it('reads the same key whatever version the wallet stored it in', () => {
    const xpub = deriveBitcoinAccountXpub(PHRASE, 'Testnet', 'segwit');
    const stored = HDKey.fromExtendedKey(xpub);
    const tpub = new HDKey({
      versions: { private: 0x04358394, public: TESTNET_XPUB_VERSION },
      depth: stored.depth, index: stored.index, parentFingerprint: stored.parentFingerprint,
      chainCode: stored.chainCode!, publicKey: stored.publicKey!,
    }).publicExtendedKey;
    expect(accountDescriptors({ xpub: tpub, network: 'Testnet', addressType: 'segwit', masterFingerprint: '73c5da0a' }).multipath)
      .toBe(account('Testnet', 'segwit', '73c5da0a').multipath);
  });

  it('names a later account by its index', () => {
    const xpub = deriveBitcoinAccountXpub(PHRASE, 'Mainnet', 'segwit', 2);
    expect(accountDescriptors({ xpub, network: 'Mainnet', addressType: 'segwit', accountIndex: 2, masterFingerprint: '73C5DA0A' }).receive)
      .toMatch(/^wpkh\(\[73c5da0a\/84h\/0h\/2h\]xpub/);
  });

  it('leaves the origin out when the master fingerprint is unknown or malformed', () => {
    for (const fingerprint of [undefined, '', '73c5da0', 'zzzzzzzz']) {
      const d = account('Mainnet', 'segwit', fingerprint);
      expect(d.hasOrigin).toBe(false);
      expect(d.receive).toMatch(/^wpkh\(xpub6CatWdiZ.*\/0\/\*\)#[a-z0-9]{8}$/);
    }
  });

  it('defaults to native SegWit and refuses an address type it does not know', () => {
    const xpub = deriveBitcoinAccountXpub(PHRASE, 'Mainnet', 'segwit');
    expect(accountDescriptors({ xpub, network: 'Mainnet' }).receive.startsWith('wpkh(')).toBe(true);
    expect(() => accountDescriptors({ xpub, network: 'Mainnet', addressType: 'nested' })).toThrow('Unsupported address type');
  });

  it('refuses something that is not an extended public key', () => {
    expect(() => accountDescriptors({ xpub: 'not a key', network: 'Mainnet' })).toThrow();
  });
});
