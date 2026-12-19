import { describe, expect, it } from 'vitest';
import { bip137MessageHash, bip137Signature, bip137SignsP2wpkh } from './bip137';

// The same vectors as gero-backend's Bip137VerifierTest: key 0x11 00..00 07, signed with
// tiny-secp256k1's signRecoverable over the GoMining link message.
const NONCE = 'ab'.repeat(32);
const TESTNET = 'tb1ql9y6eq0amutq8yhvuuhwrp68shg9r2970lrv8a';
const MAINNET = 'bc1ql9y6eq0amutq8yhvuuhwrp68shg9r2979ecluw';
const TESTNET_LEDGER = 'H4qq82agd0MwI/iPO90xHhxWfXpgm8xfFIMWvPzaXNyoELF9Ws6JE5Z45Z2fQx5DOfmKiFEeoVDmB/3vSUXo8yM=';
const TESTNET_TREZOR = 'J4qq82agd0MwI/iPO90xHhxWfXpgm8xfFIMWvPzaXNyoELF9Ws6JE5Z45Z2fQx5DOfmKiFEeoVDmB/3vSUXo8yM=';
const MAINNET_LEDGER = 'H3xhBCQYwCbQaViV2aUgReVkF52MFV2zszHf6zaT8fDcP+uZC158/xG+nTWZ4Pu/9GQ+MEfraAZPIeXzIOWnNjk=';

const link = (address: string) => `Gero Wallet: link this Bitcoin address to GoMining.\nAddress: ${address}\nNonce: ${NONCE}`;

const withHeader = (signature: string, header: number) => {
  const raw = Buffer.from(signature, 'base64');
  raw[0] = header;
  return raw.toString('base64');
};

describe('bip137SignsP2wpkh', () => {
  it('accepts Ledger and Trezor headers for the signing key', () => {
    expect(bip137SignsP2wpkh(link(TESTNET), TESTNET_LEDGER, TESTNET, 'Testnet')).toBe(true);
    expect(bip137SignsP2wpkh(link(TESTNET), TESTNET_TREZOR, TESTNET, 'Testnet')).toBe(true);
    expect(bip137SignsP2wpkh(link(MAINNET), MAINNET_LEDGER, MAINNET, 'Mainnet')).toBe(true);
  });

  it('refuses another message, address or network', () => {
    expect(bip137SignsP2wpkh(link(TESTNET).replace(NONCE, 'cd'.repeat(32)), TESTNET_LEDGER, TESTNET, 'Testnet')).toBe(false);
    expect(bip137SignsP2wpkh(link(TESTNET), TESTNET_LEDGER, 'tb1qvux25709r4uw6rzc8wyl7wwecjdhrx0873q8sh', 'Testnet')).toBe(false);
    expect(bip137SignsP2wpkh(link(TESTNET), TESTNET_LEDGER, TESTNET, 'Mainnet')).toBe(false);
  });

  it('refuses uncompressed headers, a wrong recovery id and bad encodings', () => {
    expect(bip137SignsP2wpkh(link(TESTNET), withHeader(TESTNET_LEDGER, 27), TESTNET, 'Testnet')).toBe(false);
    expect(bip137SignsP2wpkh(link(TESTNET), withHeader(TESTNET_LEDGER, 43), TESTNET, 'Testnet')).toBe(false);
    const header = Buffer.from(TESTNET_LEDGER, 'base64')[0];
    expect(bip137SignsP2wpkh(link(TESTNET), withHeader(TESTNET_LEDGER, 31 + (((header - 31) & 3) ^ 1)), TESTNET, 'Testnet')).toBe(false);
    expect(bip137SignsP2wpkh(link(TESTNET), 'not base64!', TESTNET, 'Testnet')).toBe(false);
    expect(bip137SignsP2wpkh(link(TESTNET), TESTNET_LEDGER.slice(4), TESTNET, 'Testnet')).toBe(false);
  });
});

describe('bip137Signature', () => {
  it('rebuilds the compressed-key form from the recovery id and r || s', () => {
    const raw = Buffer.from(TESTNET_LEDGER, 'base64');
    expect(bip137Signature(raw[0] - 31, raw.subarray(1))).toBe(TESTNET_LEDGER);
    expect(() => bip137Signature(4, raw.subarray(1))).toThrow();
  });
});

describe('bip137MessageHash', () => {
  it('prefixes the magic and the message length', () => {
    expect(Buffer.from(bip137MessageHash('')).toString('hex')).toBe('80e795d4a4caadd7047af389d9f7f220562feb6196032e2131e10563352c4bcc');
  });
});
