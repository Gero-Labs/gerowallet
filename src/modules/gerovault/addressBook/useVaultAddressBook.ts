/**
 * The vault's shared address book as the approval sheet reads it (GV-33): each entry's label and the
 * owner who wrote it, named from this device's own view of the vault. Advisory only: a native
 * script never looks at where funds go.
 *
 * `null` while it loads, when the background could not answer, or when the vault has no shared book
 * on this device (no room, nothing held): the sheet then says nothing about the book, rather than
 * warning that every destination is new.
 */
import { ref, watch, type Ref } from 'vue';
import { useProposalClient, type AddressBookView } from '@/modules/gerovault/proposals/proposalClient';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';

export interface SheetBookEntry {
  readonly address: string;
  /** The label as stored: a claim of `by`, shown only through `displayLabel`. */
  readonly label: string;
  /** The owner who wrote the entry: their participant label (a claim), or empty. */
  readonly by: string;
  /** That owner is the open wallet. */
  readonly byYou: boolean;
}

/** The sheet's entries from a book view, or null when the vault has no shared book here. */
export function sheetBook(view: AddressBookView | null, context: Pick<VaultSpendContext, 'participants' | 'self'> | null): readonly SheetBookEntry[] | null {
  if (!view || !context || (!view.available && view.entries.length === 0)) return null;
  return view.entries.map(e => ({
    address: e.address,
    label: e.label,
    by: context.participants.find(p => p.credential === e.author)?.label ?? '',
    byYou: e.author === context.self.credential,
  }));
}

export function useVaultAddressBook(walletId: Ref<number | null>, context: Ref<VaultSpendContext | null>): Ref<readonly SheetBookEntry[] | null> {
  const client = useProposalClient();
  const book = ref<readonly SheetBookEntry[] | null>(null);
  let generation = 0;
  watch([walletId, () => context.value?.vaultId], async ([id, vaultId]) => {
    const mine = ++generation;
    book.value = null;
    if (id === null || !vaultId) return;
    try {
      const view = await client.addressBook(id, vaultId);
      if (mine === generation) book.value = sheetBook(view, context.value);
    } catch {
      // Unanswered: the sheet says nothing about the book.
    }
  }, { immediate: true });
  return book;
}
