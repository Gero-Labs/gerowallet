/**
 * A vault's shared address book on this device (GV-33, `src/shared/gerovault/addressBook.ts`), in
 * the extension-origin private store (`privateStore.ts`), never in `chrome.storage.local`: it says
 * whom the vault pays, which a content script must not read or rewrite.
 *
 * - `vaultAddressBook:<vaultId>`: the operation that won for each address (removals kept), and when
 *   this device last shared each of its own owner's operations again.
 *
 * Pages never read the key: they get the book through the background (`proposalService.ts`).
 */
import type { AddressBookEntry } from '@/shared/gerovault/addressBook';
import type { InviteKv } from '@/services/vaultInvites/inviteRecords';

export const ADDRESS_BOOK_PREFIX = 'vaultAddressBook:';

export interface StoredAddressBook {
  readonly vaultId: string;
  readonly entries: readonly AddressBookEntry[];
  /** Operation digest -> when this device last posted it to the room (ms). */
  readonly shared?: Readonly<Record<string, number>>;
}

export interface AddressBookRecords {
  book(vaultId: string): Promise<StoredAddressBook>;
  setBook(book: StoredAddressBook): Promise<void>;
  removeBook(vaultId: string): Promise<void>;
}

const isEntry = (e: unknown): e is AddressBookEntry => {
  const v = e as Partial<AddressBookEntry> | null;
  return !!v && typeof v === 'object' && typeof v.address === 'string' && typeof v.author === 'string' && typeof v.at === 'number'
    && typeof v.digest === 'string' && typeof v.op === 'string' && (v.label === undefined || typeof v.label === 'string');
};

export function createAddressBookRecords(kv: InviteKv): AddressBookRecords {
  const key = (vaultId: string) => `${ADDRESS_BOOK_PREFIX}${vaultId}`;
  return {
    async book(vaultId) {
      const stored = await kv.get<Partial<StoredAddressBook>>(key(vaultId));
      const entries = Array.isArray(stored?.entries) ? stored.entries.filter(isEntry) : [];
      const shared = stored?.shared && typeof stored.shared === 'object' ? stored.shared : {};
      return { vaultId, entries, shared };
    },
    setBook: book => kv.set(key(book.vaultId), book),
    removeBook: vaultId => kv.remove(key(vaultId)),
  };
}
