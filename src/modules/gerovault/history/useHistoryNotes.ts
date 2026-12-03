/**
 * The notes the owners put on the vault's transactions (GV-114), by transaction id, oldest first:
 * read from the background (no room is needed to read them) and read again with the history, on a
 * vault push, and after this owner adds one.
 */
import { shallowRef, watch, type Ref, type ShallowRef } from 'vue';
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
): { readonly notesByTx: ShallowRef<ReadonlyMap<string, readonly NoteView[]>>; readonly reload: () => Promise<void> } {
  const client = useProposalClient();
  const notesByTx = shallowRef<ReadonlyMap<string, readonly NoteView[]>>(new Map());
  let generation = 0;

  async function reload(): Promise<void> {
    const wallet = walletId.value;
    const vault = vaultId.value;
    const mine = ++generation;
    if (wallet === undefined || !vault) {
      notesByTx.value = new Map();
      return;
    }
    try {
      const { notes } = await client.notes(wallet, vault);
      if (mine === generation) notesByTx.value = notesByTxOf(notes);
    } catch {
      // What was read before stays.
    }
  }

  watch([walletId, vaultId, mark], () => { void reload(); }, { immediate: true });
  useProposalPush(() => { void reload(); });
  return { notesByTx, reload };
}
