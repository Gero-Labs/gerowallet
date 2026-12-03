/**
 * A vault's shared address book (GV-33): named counterparties the owners share, so the approval
 * sheet can say "To Acme Ltd" for a destination an owner named, and warn on one nobody did.
 *
 * Advisory only. A native script checks signatures and nothing else: it never looks at where the
 * funds go, so an entry allows nothing and its absence forbids nothing. Every screen says so.
 *
 * An entry travels as an `announce` frame of the vault room (PROTOCOL 4.7), whose announcement is
 * one operation:
 *
 *   AddressBookOp {            canonical CBOR map
 *     t        "address-book"
 *     v        1
 *     network  "cardano-mainnet" | "cardano-preprod" | "cardano-preview"
 *     vaultId  bytes 32
 *     author   bytes 28, the vault payment credential of the owner who made the change
 *     address  bytes, a Shelley payment address on the vault's network (its raw bytes)
 *     ? label  text, 1 to 64 bytes (`labels.ts`); absent for a removal
 *     at       uint, when the author made it (ms, the author's clock)
 *   }
 *
 * The frame is signed by a vault device key the manifest binds, and a receiver takes an operation
 * only when `author` is that device's owner: an entry is signed by the owner who added it, and
 * nobody speaks for another owner. A DRep key announcement has no `t` field, so a client that knows
 * only those refuses an address book announcement and changes nothing.
 *
 * Owners may change and remove each other's entries. For one address the operation with the latest
 * `at` wins (then the larger author, then the larger digest), whatever order they arrive in, so
 * every device that holds the same operations shows the same book. A removal is kept as such, so an
 * older entry that arrives later does not come back.
 */
import { blake2b } from '@noble/hashes/blake2.js';
import { Cardano } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { bytesToHex, hexToBytes, readCbor, type CborItem } from './cbor';
import { encodeCanonicalCbor, type CborWritable } from './canonicalCbor';
import { readLabel, writeLabel } from './labels';
import { WIRE_NETWORK } from './manifest';
import type { VaultNetwork } from './types';

export const ADDRESS_BOOK_TYPE = 'address-book';
export const ADDRESS_BOOK_DIGEST_TAG = 'gero-vault/v1|address-book|';
/** An operation is small: an address is at most 57 bytes, a label 64. */
export const MAX_ADDRESS_BOOK_OP_BYTES = 512;
/** Named addresses a vault's book holds. A new address beyond it is not taken (an owner is told the book is full). */
export const MAX_ADDRESS_BOOK_ENTRIES = 256;
/** Removals kept, so an older entry does not come back; the oldest go first beyond it. */
export const MAX_ADDRESS_BOOK_REMOVALS = 1024;
/** How far ahead of this device's clock an operation may be dated before it is refused. */
export const MAX_FUTURE_SKEW_MS = 10 * 60 * 1000;

export interface AddressBookOp {
  readonly network: VaultNetwork;
  /** Lowercase hex. */
  readonly vaultId: string;
  /** The author's vault payment credential, lowercase hex. */
  readonly author: string;
  /** bech32. */
  readonly address: string;
  /** Absent: the address is removed from the book. */
  readonly label?: string;
  readonly at: number;
}

const NETWORK_OF: Readonly<Record<string, VaultNetwork>> = Object.fromEntries(Object.entries(WIRE_NETWORK).map(([n, wire]) => [wire, n as VaultNetwork]));
const NETWORK_ID: Readonly<Record<VaultNetwork, Cardano.NetworkId>> = {
  mainnet: Cardano.NetworkId.Mainnet,
  preprod: Cardano.NetworkId.Testnet,
  preview: Cardano.NetworkId.Testnet,
};
const PAYMENT_ADDRESS_TYPES: ReadonlySet<Cardano.AddressType> = new Set([
  Cardano.AddressType.BasePaymentKeyStakeKey,
  Cardano.AddressType.BasePaymentScriptStakeKey,
  Cardano.AddressType.BasePaymentKeyStakeScript,
  Cardano.AddressType.BasePaymentScriptStakeScript,
  Cardano.AddressType.PointerKey,
  Cardano.AddressType.PointerScript,
  Cardano.AddressType.EnterpriseKey,
  Cardano.AddressType.EnterpriseScript,
]);
const OP_KEYS = ['t', 'v', 'network', 'vaultId', 'author', 'address', 'label', 'at'] as const;
type OpKey = (typeof OP_KEYS)[number];

/**
 * The raw bytes of a Shelley payment address on `network`, or undefined for anything else (a
 * stake address, a Byron address, another network, not an address).
 */
export function addressBookAddressBytes(address: unknown, network: VaultNetwork): Uint8Array | undefined {
  try {
    const parsed = typeof address === 'string' ? Cardano.Address.fromBech32(address) : undefined;
    if (!parsed || !PAYMENT_ADDRESS_TYPES.has(parsed.getType()) || parsed.getNetworkId() !== NETWORK_ID[network]) return undefined;
    return hexToBytes(parsed.toBytes());
  } catch {
    return undefined;
  }
}

/**
 * The address as every device keys the book by: the canonical bech32 of its bytes (`addr` /
 * `addr_test`, lower case), or undefined. An address typed in upper case is the same address; one
 * re-encoded under another prefix is refused, so the book never holds two rows for one address.
 */
export function canonicalAddressBookAddress(address: unknown, network: VaultNetwork): string | undefined {
  const bytes = addressBookAddressBytes(address, network);
  if (!bytes || typeof address !== 'string') return undefined;
  const canonical = Cardano.Address.fromBytes(HexBlob(bytesToHex(bytes))).toBech32();
  return address.toLowerCase() === canonical ? canonical : undefined;
}

function must(hex: string, length: number): Uint8Array {
  const bytes = hexToBytes(hex);
  if (!bytes || bytes.length !== length) throw new TypeError('Expected bytes');
  return bytes;
}

/** The operation's canonical CBOR. Throws `TypeError` for one that breaks a rule above. */
export function encodeAddressBookOp(op: AddressBookOp): Uint8Array {
  const address = addressBookAddressBytes(op.address, op.network);
  if (!address) throw new TypeError('address');
  if (!Number.isSafeInteger(op.at) || op.at < 0) throw new TypeError('at');
  const map = new Map<string, CborWritable>([
    ['t', ADDRESS_BOOK_TYPE],
    ['v', 1],
    ['network', WIRE_NETWORK[op.network]],
    ['vaultId', must(op.vaultId, 32)],
    ['author', must(op.author, 28)],
    ['address', address],
    ['at', op.at],
  ]);
  if (op.label !== undefined) {
    const label = readLabel(op.label);
    if (label === undefined || label.length === 0) throw new TypeError('label');
    map.set('label', label);
  }
  return encodeCanonicalCbor(map);
}

/**
 * A new operation as an owner makes it, its label cleaned by the label write rule. Throws
 * `GeroVaultError('INVALID_LABEL')` for a label it refuses and `TypeError` for anything else.
 */
export function newAddressBookOp(input: Omit<AddressBookOp, 'label'> & { readonly label?: unknown }): { readonly op: AddressBookOp; readonly bytes: Uint8Array } {
  const address = canonicalAddressBookAddress(input.address, input.network);
  if (!address) throw new TypeError('address');
  const op: AddressBookOp = {
    network: input.network,
    vaultId: input.vaultId,
    author: input.author,
    address,
    ...(input.label !== undefined ? { label: writeLabel(input.label) } : {}),
    at: input.at,
  };
  return { op, bytes: encodeAddressBookOp(op) };
}

/** True when `bytes` is a CBOR map whose `t` is "address-book": what to read it as, not whether it is valid. */
export function isAddressBookAnnouncement(bytes: Uint8Array): boolean {
  try {
    const item = readCbor(bytes, { maxDepth: 4, maxItems: 64 });
    return item.value.type === 'map' && item.value.value.some(([k, v]) => k.value.type === 'text' && k.value.value === 't' && v.value.type === 'text' && v.value.value === ADDRESS_BOOK_TYPE);
  } catch {
    return false;
  }
}

/** Reads an operation, strictly: canonical CBOR, exactly its fields. Throws `TypeError`. */
export function decodeAddressBookOp(bytes: Uint8Array): AddressBookOp {
  if (bytes.length === 0 || bytes.length > MAX_ADDRESS_BOOK_OP_BYTES) throw new TypeError('size');
  const item = readCbor(bytes, { maxDepth: 4, maxItems: 64 });
  if (item.value.type !== 'map') throw new TypeError('map');
  const f: Partial<Record<OpKey, CborItem>> = {};
  for (const [k, v] of item.value.value) {
    if (k.value.type !== 'text' || !(OP_KEYS as readonly string[]).includes(k.value.value)) throw new TypeError('key');
    f[k.value.value as OpKey] = v;
  }
  const text = (i: CborItem | undefined): string => {
    if (!i || i.value.type !== 'text') throw new TypeError('text');
    return i.value.value;
  };
  const bytesOf = (i: CborItem | undefined, length?: number): Uint8Array => {
    if (!i || i.value.type !== 'bytes' || (length !== undefined && i.value.value.length !== length)) throw new TypeError('bytes');
    return i.value.value;
  };
  const uint = (i: CborItem | undefined): number => {
    if (!i || i.value.type !== 'int' || i.value.value < 0n || i.value.value > BigInt(Number.MAX_SAFE_INTEGER)) throw new TypeError('uint');
    return Number(i.value.value);
  };
  if (text(f.t) !== ADDRESS_BOOK_TYPE || uint(f.v) !== 1) throw new TypeError('version');
  const network = NETWORK_OF[text(f.network)];
  if (!network) throw new TypeError('network');
  let address: string;
  try {
    address = Cardano.Address.fromBytes(HexBlob(bytesToHex(bytesOf(f.address)))).toBech32();
  } catch {
    throw new TypeError('address');
  }
  const op: AddressBookOp = {
    network,
    vaultId: bytesToHex(bytesOf(f.vaultId, 32)),
    author: bytesToHex(bytesOf(f.author, 28)),
    address,
    ...(f.label !== undefined ? { label: text(f.label) } : {}),
    at: uint(f.at),
  };
  // Every rule of the encoder applies, and the bytes must be exactly its output.
  if (bytesToHex(encodeAddressBookOp(op)) !== bytesToHex(bytes)) throw new TypeError('not canonical');
  return op;
}

/** The operation's digest, lowercase hex: its identity, and the last tie-break. */
export function addressBookOpDigest(bytes: Uint8Array): string {
  const tag = new TextEncoder().encode(ADDRESS_BOOK_DIGEST_TAG);
  const input = new Uint8Array(tag.length + bytes.length);
  input.set(tag);
  input.set(bytes, tag.length);
  return bytesToHex(blake2b(input, { dkLen: 32 }));
}

/** One address of the book: the operation that won for it. A removal is kept, and never shown. */
export interface AddressBookEntry {
  readonly address: string;
  /** Absent: removed. */
  readonly label?: string;
  readonly author: string;
  readonly at: number;
  readonly digest: string;
  /** The operation's canonical CBOR, hex: what its author's devices share again (room retention, PROTOCOL 5.7). */
  readonly op: string;
}

/** The entry an operation's bytes make (decode first: this trusts them). */
export function addressBookEntryOf(op: AddressBookOp, bytes: Uint8Array): AddressBookEntry {
  return {
    address: op.address,
    ...(op.label !== undefined ? { label: op.label } : {}),
    author: op.author,
    at: op.at,
    digest: addressBookOpDigest(bytes),
    op: bytesToHex(bytes),
  };
}

/** True when `a` wins over `b` for the same address. */
export function addressBookWins(a: Pick<AddressBookEntry, 'at' | 'author' | 'digest'>, b: Pick<AddressBookEntry, 'at' | 'author' | 'digest'>): boolean {
  if (a.at !== b.at) return a.at > b.at;
  if (a.author !== b.author) return a.author > b.author;
  return a.digest > b.digest;
}

/**
 * The book with `entry` merged in: it replaces the entry for its address only when it wins. A new
 * named address beyond `MAX_ADDRESS_BOOK_ENTRIES` is not taken (`full`): no named entry is ever
 * pushed out, so a full book does not drop a different entry on each device. Beyond
 * `MAX_ADDRESS_BOOK_REMOVALS` removals the oldest removals go.
 */
export function mergeAddressBook(book: readonly AddressBookEntry[], entry: AddressBookEntry): { readonly book: readonly AddressBookEntry[]; readonly changed: boolean; readonly full?: boolean } {
  const held = book.find(e => e.address === entry.address);
  if (held && (held.digest === entry.digest || !addressBookWins(entry, held))) return { book, changed: false };
  const named = (e: AddressBookEntry) => e.label !== undefined;
  if (named(entry) && !(held && named(held)) && book.filter(named).length >= MAX_ADDRESS_BOOK_ENTRIES) return { book, changed: false, full: true };
  let next = [...book.filter(e => e.address !== entry.address), entry];
  const removals = next.filter(e => !named(e));
  if (removals.length > MAX_ADDRESS_BOOK_REMOVALS) {
    const drop = new Set([...removals].sort((a, b) => a.at - b.at).slice(0, removals.length - MAX_ADDRESS_BOOK_REMOVALS).map(e => e.address));
    next = next.filter(e => named(e) || !drop.has(e.address));
  }
  return { book: next, changed: true };
}

/** The entries to show (removals left out), by label. */
export function shownAddressBook(book: readonly AddressBookEntry[]): readonly (AddressBookEntry & { readonly label: string })[] {
  return book.filter((e): e is AddressBookEntry & { readonly label: string } => e.label !== undefined).sort((a, b) => a.label.localeCompare(b.label));
}
