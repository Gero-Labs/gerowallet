/**
 * Wallet label export and import (BIP-329). Export: the names Gero keeps for a Bitcoin account, as JSON
 * Lines that Sparrow, BDK-based wallets and others import.
 *
 * Gero keeps two kinds of names for a Bitcoin account, and exports both:
 * - the wallet's name, on the account key (`xpub`; a `tpub` off Mainnet, as in the
 *   watch-only descriptor);
 * - its contacts, on their addresses (`addr`). Only contacts whose address is a
 *   Bitcoin address of the account's network; one record per address. An importer
 *   may keep only labels of addresses it knows, so contacts can be dropped there.
 *
 * Every record carries the account's abbreviated descriptor as `origin` when the
 * master fingerprint is known, so labels of several accounts of one seed stay apart.
 * A label is one line (whitespace runs, line breaks included, become one space) of at
 * most `MAX_LABEL_LENGTH` characters, the length the BIP suggests importers keep. An
 * empty label is left out, which the BIP reads as "do not change this label".
 *
 * The file is not encrypted: it holds the account key and every contact's name and
 * address, and the page says so before it is saved.
 *
 * Import (`readLabelFile`): the only names Gero keeps from such a file are contacts, so it
 * reads `addr` records for a Bitcoin address of the account's network and skips the rest:
 * transactions, inputs, outputs, keys, addresses of another network, and the account's own
 * addresses (another wallet labels those by what was received; they are not people to pay).
 * A file is somebody's claim about whose address it is, so the page shows every name with its
 * whole address before anything is saved, and a contact already saved is never renamed.
 */
import { withoutRefusedCharacters } from '@/shared/gerovault/labels';
import { validateBitcoinAddress } from './bitcoinKeyManager';
import { abbreviatedDescriptor, descriptorKey, type DescriptorAccount } from './bitcoinDescriptor';

/** The longest label written, in characters (BIP-329's suggested import limit). */
export const MAX_LABEL_LENGTH = 255;

export interface LabelRecord {
  type: 'xpub' | 'addr';
  ref: string;
  label?: string;
  origin?: string;
}

export interface LabelExportInput {
  account: DescriptorAccount;
  walletName: string;
  contacts: ReadonlyArray<{ name?: string; address?: string }>;
}

/** One line of at most `MAX_LABEL_LENGTH` characters, cut between code points; null when empty. */
function cleanLabel(value: string | undefined): string | null {
  const line = (value ?? '').replace(/\s+/g, ' ').trim();
  if (!line) return null;
  const chars = Array.from(line);
  return chars.length > MAX_LABEL_LENGTH ? chars.slice(0, MAX_LABEL_LENGTH).join('').trimEnd() : line;
}

/** The label records of the account, account key first. Throws for an unreadable account key. */
export function labelRecords({ account, walletName, contacts }: LabelExportInput): LabelRecord[] {
  const origin = abbreviatedDescriptor(account);
  const record = (type: LabelRecord['type'], ref: string, label: string | null): LabelRecord => ({
    type,
    ref,
    ...(label ? { label } : {}),
    ...(origin ? { origin } : {}),
  });

  const records = [record('xpub', descriptorKey(account.xpub, account.network), cleanLabel(walletName))];
  const seen = new Set<string>();
  for (const contact of contacts) {
    const address = contact.address?.trim();
    const label = cleanLabel(contact.name);
    if (!address || !label || seen.has(address)) continue;
    if (!validateBitcoinAddress(address, account.network)) continue;
    seen.add(address);
    records.push(record('addr', address, label));
  }
  return records;
}

/** The export file's text: one JSON object per line, each line ending in `\n`. */
export function labelExport(input: LabelExportInput): string {
  return labelRecords(input).map(record => `${JSON.stringify(record)}\n`).join('');
}

/** The largest label file read, in bytes. */
export const MAX_LABEL_FILE_BYTES = 2 * 1024 * 1024;
/** The most contacts one file may add. */
export const MAX_IMPORTED_CONTACTS = 1000;
/** A contact's name in Gero's address book is at most this long. */
export const MAX_CONTACT_NAME_LENGTH = 40;

export interface LabelImportInput {
  text: string;
  network: string;
  /** Addresses that already are contacts. */
  saved: ReadonlySet<string>;
  /** Whether an address is the account's own. */
  isOwn: (address: string) => boolean;
}

export type LabelImportResult =
  | { ok: true; contacts: { name: string; address: string }[]; alreadySaved: number; skipped: number }
  | { ok: false; error: 'notLabels' | 'tooMany' };

const RECORD_TYPES = new Set(['tx', 'addr', 'pubkey', 'input', 'output', 'xpub']);

function readRecord(line: string): { type: string; ref: string; label: string } | null {
  try {
    const value = JSON.parse(line) as { type?: unknown; ref?: unknown; label?: unknown } | null;
    if (!value || typeof value !== 'object' || typeof value.type !== 'string' || typeof value.ref !== 'string') return null;
    if (!RECORD_TYPES.has(value.type)) return null;
    return { type: value.type, ref: value.ref.trim(), label: typeof value.label === 'string' ? value.label : '' };
  } catch {
    return null;
  }
}

/** A label as a contact name: one line without invisible or direction-changing characters, cut to fit. */
function contactName(label: string): string {
  const line = withoutRefusedCharacters(label.replace(/\s+/g, ' ')).trim();
  return Array.from(line).slice(0, MAX_CONTACT_NAME_LENGTH).join('').trimEnd();
}

/** The contacts a BIP-329 file would add. Pure: nothing is saved. */
export function readLabelFile({ text, network, saved, isOwn }: LabelImportInput): LabelImportResult {
  const contacts = new Map<string, string>();
  let alreadySaved = 0;
  let skipped = 0;
  let records = 0;
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const record = readRecord(line);
    if (!record) {
      skipped++;
      continue;
    }
    records++;
    // Bech32 in capitals is the same address
    const address = /^(bc|tb)1/i.test(record.ref) && record.ref === record.ref.toUpperCase() ? record.ref.toLowerCase() : record.ref;
    const name = contactName(record.label);
    if (record.type !== 'addr' || !name || contacts.has(address) || !validateBitcoinAddress(address, network) || isOwn(address)) {
      skipped++;
    } else if (saved.has(address)) {
      alreadySaved++;
    } else {
      contacts.set(address, name);
      if (contacts.size > MAX_IMPORTED_CONTACTS) return { ok: false, error: 'tooMany' };
    }
  }
  if (records === 0) return { ok: false, error: 'notLabels' };
  return { ok: true, contacts: [...contacts].map(([address, name]) => ({ name, address })), alreadySaved, skipped };
}
