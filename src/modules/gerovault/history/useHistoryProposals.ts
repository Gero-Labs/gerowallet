/**
 * The proposals this device holds for a vault, by the id of the transaction each one froze: a
 * History row whose transaction came from a proposal is named by the proposal's note and links to
 * it. Read from the background's own list (nothing is fetched for it); a vault without proposals
 * between devices simply has none.
 */
import { shallowRef, watch, type Ref, type ShallowRef } from 'vue';
import { useProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import { useProposalPush } from '@/modules/gerovault/proposals/useVaultProposals';
import type { HistoryProposal } from './historyDisplay';

export function useHistoryProposals(
  walletId: Ref<number | undefined>,
  /** The vault to read for; undefined while it is not an accepted vault of this wallet. */
  vaultId: Ref<string | undefined>,
  /** Changes when the vault's history was read again: the list is read again with it. */
  mark: Ref<unknown>,
): ShallowRef<ReadonlyMap<string, HistoryProposal>> {
  const client = useProposalClient();
  const byTx = shallowRef<ReadonlyMap<string, HistoryProposal>>(new Map());
  let generation = 0;

  async function load(): Promise<void> {
    const wallet = walletId.value;
    const vault = vaultId.value;
    const mine = ++generation;
    if (wallet === undefined || !vault) {
      byTx.value = new Map();
      return;
    }
    try {
      const listing = await client.list(wallet, vault);
      if (mine !== generation) return;
      const next = new Map<string, HistoryProposal>();
      for (const p of listing.proposals) {
        if (!p.txId || p.status !== 'open') continue;
        next.set(p.txId.toLowerCase(), { proposalId: p.proposalId, memo: p.memo, signed: p.signed, ...(p.proposer ? { proposer: p.proposer } : {}) });
      }
      byTx.value = next;
    } catch {
      // What was read before stays: the rows keep their plain wording otherwise.
    }
  }

  watch([walletId, vaultId, mark], () => { void load(); }, { immediate: true });
  useProposalPush(() => { void load(); });
  return byTx;
}
