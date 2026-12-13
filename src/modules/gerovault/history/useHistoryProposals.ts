/**
 * The proposals this device holds for a vault, by the id of the transaction each one froze: a
 * History row whose transaction came from a proposal is named by the proposal's note and links to
 * it. Read from the background's own list (nothing is fetched for it); a vault without proposals
 * between devices simply has none.
 *
 * A proposal whose working data the worker let go (45 days after it closed) is read from its
 * permanent record (GV-112), so a transaction keeps its memo, proposer and signers for good.
 */
import { shallowRef, watch, type Ref, type ShallowRef } from 'vue';
import { useProposalClient, type ProposalListing } from '@/modules/gerovault/proposals/proposalClient';
import { useProposalPush } from '@/modules/gerovault/proposals/useVaultProposals';
import type { HistoryProposal } from './historyDisplay';

/**
 * The proposals of a listing by transaction id: the ones held whose bundle is whole, then the
 * records (GV-112). A proposal held wins over a record of the same transaction. Pure.
 */
export function historyProposalsOf(listing: Pick<ProposalListing, 'proposals' | 'records'>): Map<string, HistoryProposal> {
  const byTx = new Map<string, HistoryProposal>();
  for (const p of [...listing.proposals, ...(listing.records ?? [])]) {
    if (!p.txId || p.status !== 'open') continue;
    const key = p.txId.toLowerCase();
    if (byTx.has(key)) continue;
    byTx.set(key, {
      proposalId: p.proposalId,
      memo: p.memo,
      signed: p.signed,
      ...(p.proposer ? { proposer: p.proposer } : {}),
      ...(p.reference ? { reference: p.reference } : {}),
      ...(p.preparedBy ? { preparedBy: { label: p.preparedBy.label, standing: p.preparedBy.standing } } : {}),
    });
  }
  return byTx;
}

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
    if (wallet === undefined || !vault) return;
    try {
      const listing = await client.list(wallet, vault);
      if (mine !== generation) return;
      byTx.value = historyProposalsOf(listing);
    } catch {
      // What was read before stays: the rows keep their plain wording otherwise.
    }
  }

  watch([walletId, vaultId, mark], ([wallet, vault], [oldWallet, oldVault]) => {
    if (wallet !== oldWallet || vault !== oldVault) byTx.value = new Map();
    void load();
  }, { immediate: true });
  useProposalPush(() => { void load(); });
  return byTx;
}
