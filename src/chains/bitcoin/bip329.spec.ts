// BIP-329 label export: one JSON object per line, for the account key and the contacts
// whose address is a Bitcoin address of the account's network.
import { describe, expect, it, vi } from 'vitest';

vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire } = await import('node:module');
  const { Buffer } = createRequire(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});

import { labelExport, MAX_IMPORTED_CONTACTS, MAX_LABEL_LENGTH, readLabelFile } from './bip329';
import { deriveAddressRange, deriveBitcoinAccountXpub } from './bitcoinKeyManager';

// BIP-84 test phrase, never used to hold funds; master fingerprint 73c5da0a.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const XPUB = deriveBitcoinAccountXpub(PHRASE, 'Mainnet', 'segwit');
const ADDR = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'; // BIP-84 m/84'/0'/0'/0/0
const TESTNET_ADDR = 'tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl';

const lines = (text: string) => text.split('\n').filter(Boolean).map(line => JSON.parse(line));

describe('labelExport', () => {
  it('writes the account key with the wallet name and its origin', () => {
    const text = labelExport({
      account: { xpub: XPUB, network: 'Mainnet', addressType: 'segwit', accountIndex: 0, masterFingerprint: '73C5DA0A' },
      walletName: 'Savings',
      contacts: [],
    });
    expect(lines(text)).toEqual([
      { type: 'xpub', ref: XPUB, label: 'Savings', origin: "wpkh([73c5da0a/84'/0'/0'])" },
    ]);
    expect(text.endsWith('\n')).toBe(true);
  });

  it('labels contacts with a Bitcoin address of the network, once each', () => {
    const text = labelExport({
      account: { xpub: XPUB, network: 'Mainnet', addressType: 'taproot', accountIndex: 2, masterFingerprint: '73c5da0a' },
      walletName: 'Savings',
      contacts: [
        { name: 'Alice', address: ADDR },
        { name: 'Alice again', address: ADDR },
        { name: 'Testnet friend', address: TESTNET_ADDR },
        { name: 'Cardano friend', address: 'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x' },
        { name: '   ', address: ADDR },
      ],
    });
    const origin = "tr([73c5da0a/86'/0'/2'])";
    expect(lines(text)).toEqual([
      { type: 'xpub', ref: XPUB, label: 'Savings', origin },
      { type: 'addr', ref: ADDR, label: 'Alice', origin },
    ]);
  });

  it('writes a tpub off Mainnet and no origin without a fingerprint', () => {
    const tpubAccount = deriveBitcoinAccountXpub(PHRASE, 'Testnet', 'segwit');
    const [record, contact] = lines(labelExport({
      account: { xpub: tpubAccount, network: 'Testnet', addressType: 'segwit' },
      walletName: 'Test',
      contacts: [{ name: 'Faucet', address: TESTNET_ADDR }, { name: 'Mainnet friend', address: ADDR }],
    }));
    expect(record.ref.startsWith('tpub')).toBe(true);
    expect(record).not.toHaveProperty('origin');
    expect(contact).toEqual({ type: 'addr', ref: TESTNET_ADDR, label: 'Faucet' });
  });

  it('keeps every label on one line and within the import limit', () => {
    const text = labelExport({
      account: { xpub: XPUB, network: 'Mainnet' },
      walletName: 'My\nwallet\t ',
      contacts: [{ name: 'x'.repeat(400), address: ADDR }],
    });
    expect(text.split('\n').filter(Boolean)).toHaveLength(2);
    const [key, contact] = lines(text);
    expect(key.label).toBe('My wallet');
    expect(Array.from(contact.label as string)).toHaveLength(MAX_LABEL_LENGTH);
  });

  it('cuts a long label between characters, never inside one', () => {
    const [, contact] = lines(labelExport({
      account: { xpub: XPUB, network: 'Mainnet' },
      walletName: 'W',
      contacts: [{ name: '₿'.repeat(300), address: ADDR }],
    }));
    expect(contact.label).toBe('₿'.repeat(MAX_LABEL_LENGTH));
  });

  it('leaves out the label of an unnamed wallet but keeps its key', () => {
    expect(lines(labelExport({ account: { xpub: XPUB, network: 'Mainnet' }, walletName: '', contacts: [] })))
      .toEqual([{ type: 'xpub', ref: XPUB }]);
  });

  it('refuses an account key that does not read', () => {
    expect(() => labelExport({ account: { xpub: 'nope', network: 'Mainnet' }, walletName: 'W', contacts: [] })).toThrow();
  });
});

describe('readLabelFile', () => {
  const OTHER = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
  const read = (records: unknown[], over: Partial<Parameters<typeof readLabelFile>[0]> = {}) => readLabelFile({
    text: records.map(r => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n'),
    network: 'Mainnet', saved: new Set(), isOwn: () => false, ...over,
  });

  it('reads back the contacts its own export wrote', () => {
    const text = labelExport({
      account: { xpub: XPUB, network: 'Mainnet', addressType: 'segwit', accountIndex: 0, masterFingerprint: '73c5da0a' },
      walletName: 'Savings',
      contacts: [{ name: 'Alice', address: ADDR }, { name: 'Bob', address: OTHER }],
    });
    expect(read([], { text })).toEqual({
      ok: true, contacts: [{ name: 'Alice', address: ADDR }, { name: 'Bob', address: OTHER }], alreadySaved: 0, skipped: 1,
    });
  });

  it('skips other records, other networks, empty labels, repeats, broken lines and own addresses', () => {
    expect(read([
      { type: 'tx', ref: '11'.repeat(32), label: 'Rent' },
      { type: 'addr', ref: TESTNET_ADDR, label: 'Testnet friend' },
      { type: 'addr', ref: OTHER, label: '  ' },
      { type: 'addr', ref: OTHER, label: 'Bob' },
      { type: 'addr', ref: OTHER.toUpperCase(), label: 'Bob again' },
      { type: 'addr', ref: ADDR, label: 'Received from work' },
      '{broken',
    ], { isOwn: address => address === ADDR })).toEqual({ ok: true, contacts: [{ name: 'Bob', address: OTHER }], alreadySaved: 0, skipped: 6 });
  });

  it('never renames a saved contact', () => {
    expect(read([{ type: 'addr', ref: ADDR, label: 'Not Alice' }], { saved: new Set([ADDR]) }))
      .toEqual({ ok: true, contacts: [], alreadySaved: 1, skipped: 0 });
  });

  it('cleans a name of line breaks, invisible and direction characters, and cuts it to 40', () => {
    const result = read([{ type: 'addr', ref: ADDR, label: `A\u202El\u200Bice\n${'x'.repeat(60)}` }]);
    expect(result.ok && result.contacts[0].name).toBe(`Alice ${'x'.repeat(34)}`);
  });

  it('refuses a file that holds no label, and one with too many contacts', () => {
    expect(read(['hello', '{"a":1}', 'null'])).toEqual({ ok: false, error: 'notLabels' });
    expect(read([])).toEqual({ ok: false, error: 'notLabels' });
    const xpub = deriveBitcoinAccountXpub(PHRASE, 'Mainnet', 'segwit');
    const many = deriveAddressRange(xpub, 'Mainnet', 'segwit', 0, MAX_IMPORTED_CONTACTS + 1, 0);
    expect(read(many.map((ref, i) => ({ type: 'addr', ref, label: `Contact ${i}` })))).toEqual({ ok: false, error: 'tooMany' });
  });
});
