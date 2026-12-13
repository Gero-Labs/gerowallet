/**
 * The notes the owners put on the vault's transactions (GV-114), by transaction id, oldest first:
 * read from the background (no room is needed to read them) and read again with the history, on a
 * vault push, and after this owner adds one.
 */
import { ref, shallowRef, watch, type Ref, type ShallowRef } from 'vue';
import { useProposalClient, type NoteView } from '@/modules/gerovault/proposals/proposalClient';
import { useProposalPush } from '@/modules/gerovault/proposals/useVaultProposals';

/** The notes of a listing by transaction id, oldest first. Pure. */
export function notesByTxOf(notes: readonly NoteView[]): Map<string, NoteView[]> {
  const byTx = new Map<string, NoteView[]>();
  for (const note of [...notes].sort((a, b) => a.at - b.at)) byTx.set(note.txId.toLowerCase(), [...(byTx.get(note.txId.toLowerCase()) ?? []), note]);
  return byTx;
}

export function useHistoryNotes(
  walletId: Ref<number | undefined>,
  vaultId: Ref<string | undefined>,
  mark: Ref<unknown>,
): { readonly notesByTx: ShallowRef<ReadonlyMap<string, readonly NoteView[]>>; readonly canAdd: Ref<boolean>; readonly reload: () => Promise<void> } {
  const client = useProposalClient();
  const notesByTx = shallowRef<ReadonlyMap<string, readonly NoteView[]>>(new Map());
  /** This device can post this wallet's note to the vault's room (review finding: offered only where the worker sends it). */
  const canAdd = ref(false);
  let generation = 0;

  async function reload(): Promise<void> {
    const wallet = walletId.value;
    const vault = vaultId.value;
    const mine = ++generation;
    if (wallet === undefined || !vault) return;
    try {
      const [{ notes }, listing] = await Promise.all([client.notes(wallet, vault), client.list(wallet, vault)]);
      if (mine !== generation) return;
      notesByTx.value = notesByTxOf(notes);
      canAdd.value = listing.room.available && listing.room.canPost === true && listing.room.proposerDevice !== true;
    } catch {
      // What was read before stays.
    }
  }

  watch([walletId, vaultId, mark], ([wallet, vault], [oldWallet, oldVault]) => {
    // Never carry comments or posting rights over while another vault's read is pending or fails.
    if (wallet !== oldWallet || vault !== oldVault) {
      notesByTx.value = new Map();
      canAdd.value = false;
    }
    void reload();
  }, { immediate: true });
  useProposalPush(() => { void reload(); });
  return { notesByTx, canAdd, reload };
}
