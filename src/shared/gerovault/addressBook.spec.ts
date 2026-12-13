import { describe, expect, it } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { bech32 } from 'bech32';
import { encodeCanonicalCbor } from './canonicalCbor';
import { decodeDRepKeyAnnouncement } from './drepKeys';
import { bytesToHex } from './cbor';
import {
  MAX_ADDRESS_BOOK_ENTRIES,
  MAX_ADDRESS_BOOK_REMOVALS,
  addressBookAddressBytes,
  canonicalAddressBookAddress,
  addressBookEntryOf,
  decodeAddressBookOp,
  encodeAddressBookOp,
  isAddressBookAnnouncement,
  mergeAddressBook,
  newAddressBookOp,
  shownAddressBook,
  type AddressBookEntry,
  type AddressBookOp,
} from './addressBook';

const enterprise = (net: Cardano.NetworkId, byte: string) => Cardano.EnterpriseAddress.fromCredentials(net, { type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16(byte.repeat(28)) }).toAddress().toBech32();
const ACME = enterprise(Cardano.NetworkId.Testnet, 'a1');
const op = (over: Partial<AddressBookOp> = {}): AddressBookOp => ({ network: 'preprod', vaultId: '11'.repeat(32), author: '22'.repeat(28), address: ACME, label: 'Acme', at: 1_800_000_000_000, ...over });
const entry = (over: Partial<AddressBookOp> = {}): AddressBookEntry => { const o = op(over); return addressBookEntryOf(o, encodeAddressBookOp(o)); };

describe('address book operations', () => {
  it('round-trip, a removal included, and are told apart from a DRep key announcement', () => {
    for (const o of [op(), op({ label: undefined })]) {
      const bytes = encodeAddressBookOp(o);
      expect(decodeAddressBookOp(bytes)).toEqual(o);
      expect(isAddressBookAnnouncement(bytes)).toBe(true);
      // A client that knows only DRep keys refuses it, so it changes nothing there.
      expect(() => decodeDRepKeyAnnouncement(bytesToHex(bytes))).toThrow();
    }
    expect(isAddressBookAnnouncement(new Uint8Array([0xa0]))).toBe(false);
  });

  it('take only Shelley payment addresses on the vault network', () => {
    expect(addressBookAddressBytes(ACME, 'preprod')).toBeDefined();
    expect(addressBookAddressBytes(ACME, 'mainnet')).toBeUndefined();
    expect(addressBookAddressBytes(enterprise(Cardano.NetworkId.Mainnet, 'a1'), 'mainnet')).toBeDefined();
    const reward = Cardano.RewardAddress.fromCredentials(Cardano.NetworkId.Testnet, { type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16('a1'.repeat(28)) }).toAddress().toBech32();
    expect(addressBookAddressBytes(reward, 'preprod')).toBeUndefined();
    expect(addressBookAddressBytes('not an address', 'preprod')).toBeUndefined();
    expect(() => encodeAddressBookOp(op({ network: 'mainnet' }))).toThrow(TypeError);
  });

  it('refuse a decode with an unknown field, another order, or a label the reader would not keep', () => {
    const fields = new Map<string, unknown>([['t', 'address-book'], ['v', 1], ['network', 'cardano-preprod'], ['vaultId', new Uint8Array(32)], ['author', new Uint8Array(28)], ['address', addressBookAddressBytes(ACME, 'preprod') as Uint8Array], ['at', 1]]);
    const bytes = (m: Map<string, unknown>) => encodeCanonicalCbor(m as never);
    expect(() => decodeAddressBookOp(bytes(fields))).not.toThrow();
    expect(() => decodeAddressBookOp(bytes(new Map([...fields, ['extra', 1]])))).toThrow('key');
    expect(() => decodeAddressBookOp(bytes(new Map([...fields, ['v', 2]])))).toThrow('version');
    expect(() => decodeAddressBookOp(bytes(new Map([...fields, ['label', '']])))).toThrow();
    expect(() => decodeAddressBookOp(bytes(new Map([...fields, ['label', 'x'.repeat(65)]])))).toThrow();
    expect(() => decodeAddressBookOp(new Uint8Array(600))).toThrow('size');
  });

  it('key an address by its canonical bech32: upper case is the same address, another prefix is refused', () => {
    expect(canonicalAddressBookAddress(ACME.toUpperCase(), 'preprod')).toBe(ACME);
    expect(newAddressBookOp({ ...op(), address: ACME.toUpperCase() }).op.address).toBe(ACME);
    const bytes = addressBookAddressBytes(ACME, 'preprod') as Uint8Array;
    const stakePrefixed = bech32.encode('stake_test', bech32.toWords(bytes), 1023);
    expect(canonicalAddressBookAddress(stakePrefixed, 'preprod')).toBeUndefined();
    expect(() => newAddressBookOp({ ...op(), address: stakePrefixed })).toThrow(TypeError);
  });

  it('clean a new label by the write rule, and refuse one it cannot clean', () => {
    expect(newAddressBookOp({ ...op(), label: '  Acme  ' }).op.label).toBe('Acme');
    expect(() => newAddressBookOp({ ...op(), label: 'a\u0000b' })).toThrow();
  });
});

describe('merging the book', () => {
  it('keeps the latest change for an address whatever the order, then the larger author', () => {
    const older = entry({ label: 'Old', at: 1 });
    const newer = entry({ label: 'New', at: 2 });
    expect(mergeAddressBook(mergeAddressBook([], newer).book, older)).toEqual({ book: [newer], changed: false });
    expect(mergeAddressBook(mergeAddressBook([], older).book, newer).book).toEqual([newer]);
    const a = entry({ author: '33'.repeat(28), label: 'A', at: 5 });
    const b = entry({ author: '22'.repeat(28), label: 'B', at: 5 });
    expect(mergeAddressBook(mergeAddressBook([], a).book, b).book).toEqual([a]);
    expect(mergeAddressBook(mergeAddressBook([], b).book, a).book).toEqual([a]);
  });

  it('keeps a removal so an older entry does not come back, and never shows it', () => {
    const removed = entry({ label: undefined, at: 3 });
    const book = mergeAddressBook(mergeAddressBook([], entry({ at: 1 })).book, removed).book;
    expect(mergeAddressBook(book, entry({ label: 'Back', at: 2 })).changed).toBe(false);
    expect(shownAddressBook(book)).toEqual([]);
  });

  it('takes no new named address once full (never pushing one out), and drops the oldest removals beyond theirs', () => {
    const hex = (n: number) => n.toString(16).padStart(56, '0');
    const addr = (n: number) => Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Testnet, { type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16(hex(n)) }).toAddress().toBech32();
    let book: readonly AddressBookEntry[] = [];
    for (let i = 1; i <= MAX_ADDRESS_BOOK_ENTRIES; i++) book = mergeAddressBook(book, entry({ address: addr(i), label: `E${i}`, at: i })).book;
    const refused = mergeAddressBook(book, entry({ address: addr(9999), label: 'One more', at: 10_000 }));
    expect(refused).toMatchObject({ changed: false, full: true });
    // A rename of a held entry, or a removal, is still taken.
    expect(mergeAddressBook(book, entry({ address: addr(1), label: 'Renamed', at: 10_000 })).changed).toBe(true);
    expect(mergeAddressBook(book, entry({ address: addr(9999), label: undefined, at: 10_000 })).changed).toBe(true);

    let removals: readonly AddressBookEntry[] = [];
    for (let i = 0; i <= MAX_ADDRESS_BOOK_REMOVALS; i++) removals = mergeAddressBook(removals, entry({ address: addr(20_000 + i), label: undefined, at: i })).book;
    expect(removals).toHaveLength(MAX_ADDRESS_BOOK_REMOVALS);
    expect(removals.some(e => e.address === addr(20_000))).toBe(false);
  });
});
