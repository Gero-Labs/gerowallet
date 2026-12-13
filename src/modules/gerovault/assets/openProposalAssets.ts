/**
 * Which of the vault's assets an open proposal already spends (GV-100): an asset sitting in a coin
 * that an open proposal names as an input. Such an asset can still be added to a new proposal;
 * whichever of the two is submitted first spends the coin, and the other goes stale.
 */
import type { Cardano } from '@cardano-sdk/core';
import type { ProposalRow } from '@/modules/gerovault/proposals/proposalModel';
import { proposalLabel } from '@/modules/gerovault/proposals/revokeModel';

/** The proposal label of each unit an open proposal spends a coin of; the first such proposal wins. */
export function assetsInOpenProposals(rows: readonly ProposalRow[], utxos: readonly Cardano.Utxo[]): Map<string, string> {
  const byRef = new Map(utxos.map(utxo => [`${String(utxo[0].txId)}#${utxo[0].index}`, utxo] as const));
  const out = new Map<string, string>();
  for (const row of rows) {
    if (row.closed || !row.view.inputs) continue;
    const label = proposalLabel(row.view);
    for (const input of row.view.inputs) {
      const utxo = byRef.get(`${input.txId}#${input.index}`);
      for (const unit of utxo?.[1].value.assets?.keys() ?? []) {
        if (!out.has(unit)) out.set(unit, label);
      }
    }
  }
  return out;
}
