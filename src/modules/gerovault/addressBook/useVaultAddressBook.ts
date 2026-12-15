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
  /** When the entry was last written (ms, its author's clock). */
  readonly at: number;
  /**
   * Worth checking with the payee: the name came from whoever proposed the payment the sheet shows,
   * or was written in the last `RECENT_ENTRY_MS`. A name an attacker on one owner's device adds for
   * their own address just before proposing is exactly this.
   */
  readonly caution: boolean;
}

/** An entry younger than this is flagged on the sheet. */
export const RECENT_ENTRY_MS = 3 * 24 * 60 * 60 * 1000;

/** The sheet's entries from a book view, or null when the vault has no shared book here. */
export function sheetBook(
  view: AddressBookView | null,
  context: Pick<VaultSpendContext, 'participants' | 'self'> | null,
  proposer?: string,
  nowMs: number = Date.now(),
): readonly SheetBookEntry[] | null {
  if (!view || !context || (!view.available && view.entries.length === 0)) return null;
  return view.entries.map(e => {
    const byYou = e.author === context.self.credential;
    return {
      address: e.address,
      label: e.label,
      by: context.participants.find(p => p.credential === e.author)?.label ?? '',
      byYou,
      at: e.at,
      caution: !byYou && (e.author === proposer || nowMs - e.at < RECENT_ENTRY_MS),
    };
  });
}

/**
 * - `proposer`: the owner who proposed the payment the sheet shows (a request), for `caution`.
 * - `version`: read the book again when it changes (the host's room sync), so a removal or an entry
 *   that arrived meanwhile is on the sheet without reopening it.
 * The first read pulls the vault's room; later ones read what this device holds.
 */
export function useVaultAddressBook(
  walletId: Ref<number | null>,
  context: Ref<VaultSpendContext | null>,
  options: { readonly proposer?: Ref<string | undefined>; readonly version?: Ref<unknown> } = {},
): Ref<readonly SheetBookEntry[] | null> {
  const client = useProposalClient();
  const book = ref<readonly SheetBookEntry[] | null>(null);
  let generation = 0;
  let loadedFor = '';
  async function read(): Promise<void> {
    const id = walletId.value;
    const vaultId = context.value?.vaultId;
    const mine = ++generation;
    if (id === null || !vaultId) {
      book.value = null;
      return;
    }
    const key = `${id}:${vaultId}`;
    const first = key !== loadedFor;
    if (first) book.value = null;
    try {
      const view = await client.addressBook(id, vaultId, first);
      if (mine !== generation) return;
      loadedFor = key;
      book.value = sheetBook(view, context.value, options.proposer?.value);
    } catch {
      // Unanswered: the sheet says nothing about the book (a first read), or keeps what it showed.
    }
  }
  watch([walletId, () => context.value?.vaultId, () => options.proposer?.value, () => options.version?.value], () => { void read(); }, { immediate: true });
  return book;
}
