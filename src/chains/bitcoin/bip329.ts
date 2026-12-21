/**
 * Wallet label export (BIP-329): the names Gero keeps for a Bitcoin account, as JSON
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
 */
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
