import type { StoredTransaction } from '@/models/transaction.types';
import {
  isDexTransaction,
  isMuesliSwap,
  isVyFi,
  isWingRiders,
  paymentScriptHash,
} from '@/modules/dashboard/utils/transactionClassifier';

/**
 * One swap can take several transactions: the order is placed (funds leave the wallet
 * for an order contract), moved (an aggregator forwards it into another DEX's order,
 * a batcher re-creates it), and filled or refunded (funds come back). Each middle step
 * moves nothing for the wallet's own keys, so as separate rows they read as empty
 * transactions. A list entry is either a lone transaction or such a chain.
 */
export type TxListEntry =
  | { kind: 'tx'; item: StoredTransaction }
  /** `items` keep the list's order (newest first); the chain sits where its newest step does. */
  | { kind: 'chain'; key: string; items: StoredTransaction[] };

/** A transaction any DEX detector recognises. */
export const isSwapStep = (item: StoredTransaction): boolean =>
  isDexTransaction(item) || isWingRiders(item) || isMuesliSwap(item) || isVyFi(item);

/**
 * Groups the steps of one swap. Transaction B continues A when both are swap steps and
 * B spends an output A created at a script address (the order, never the wallet's own
 * key change, which links any two transactions that follow each other). Collateral and
 * reference inputs are not spent and link nothing. Pending transactions carry no
 * resolved inputs and stay on their own. Only transactions present in `items` link, so
 * a step outside the loaded page is not drawn in.
 */
export function groupSwapChains(items: StoredTransaction[]): TxListEntry[] {
  const steps = items.filter((item) => !!item.tx_hash && !item.pending && isSwapStep(item));
  const byHash = new Map(steps.map((item) => [item.tx_hash, item]));

  const parent = new Map<string, string>();
  const find = (hash: string): string => {
    let root = hash;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(hash, root);
    return root;
  };
  for (const item of steps) parent.set(item.tx_hash, item.tx_hash);

  for (const item of steps) {
    for (const input of item.utxo?.inputs ?? []) {
      if (input.collateral || input.reference) continue;
      if (input.tx_hash === item.tx_hash || !byHash.has(input.tx_hash)) continue;
      if (!paymentScriptHash(input.address)) continue;
      const a = find(input.tx_hash);
      const b = find(item.tx_hash);
      if (a !== b) parent.set(a, b);
    }
  }

  const members = new Map<string, StoredTransaction[]>();
  for (const item of items) {
    if (!parent.has(item.tx_hash)) continue;
    const root = find(item.tx_hash);
    members.set(root, [...(members.get(root) ?? []), item]);
  }

  const entries: TxListEntry[] = [];
  const emitted = new Set<string>();
  for (const item of items) {
    const root = parent.has(item.tx_hash) ? find(item.tx_hash) : null;
    const chain = root ? members.get(root)! : null;
    if (!root || !chain || chain.length < 2) {
      entries.push({ kind: 'tx', item });
      continue;
    }
    if (emitted.has(root)) continue;
    emitted.add(root);
    entries.push({ kind: 'chain', key: `chain-${chain[0].id}`, items: chain });
  }
  return entries;
}
