import { UtxoProofGate } from '@/chrome/utxoProofGate';

/**
 * For specs about something other than proofs (partitions, listings, keys): a gate that takes
 * every reported UTxO as proven, as the wallet did before issue 1515. Never used outside specs.
 */
export function trustingProofGate(): UtxoProofGate {
  const gate = new UtxoProofGate({ sources: () => [], store: { load: async () => [], save: async () => {} } });
  gate.partition = (utxos) => ({ proven: [...utxos], confirming: [], refused: [] });
  return gate;
}
