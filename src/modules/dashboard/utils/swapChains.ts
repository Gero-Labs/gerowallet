import type { StoredTransaction } from '@/models/transaction.types';
import {
  DEX_ORDER_SCRIPT_HASHES,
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

/** How long after a chain's open order its fill may come, for a bridge across an unsynced step. */
export const BRIDGE_WINDOW_SECONDS = 600;

const isOrderAddress = (address: string | undefined): boolean =>
  DEX_ORDER_SCRIPT_HASHES.has(paymentScriptHash(address) ?? '');

/**
 * A step the wallet never syncs breaks the link: Minswap's router can forward an order
 * into a SundaeSwap V3 order under ANOTHER stake key (mainnet df544f4a…), so the stake-
 * anchored sync never returns that transaction, and the fill that pays the wallet
 * (0939d796…) spends an output of a transaction the list does not have.
 *
 * Bridged only when it is unambiguous: the chain has exactly one open order (an output
 * at a DEX order script that no listed transaction spends), exactly one swap step comes
 * within BRIDGE_WINDOW_SECONDS after it that spends an order output of an unlisted
 * transaction, and no other open chain wants that step. Anything else stays apart.
 */
function bridgeUnsyncedSteps(
  items: StoredTransaction[],
  steps: StoredTransaction[],
  find: (hash: string) => string,
  parent: Map<string, string>,
): void {
  const listed = new Set(items.map((item) => item.tx_hash));
  const spent = new Set<string>();
  for (const item of items) {
    for (const input of item.utxo?.inputs ?? []) spent.add(`${input.tx_hash}#${input.output_index}`);
  }

  // Open orders per chain, with the time of the step that left them.
  const open = new Map<string, number[]>();
  for (const item of steps) {
    for (const output of item.utxo?.outputs ?? []) {
      if (!isOrderAddress(output.address) || spent.has(`${item.tx_hash}#${output.output_index}`)) continue;
      const root = find(item.tx_hash);
      open.set(root, [...(open.get(root) ?? []), item.tx_timestamp]);
    }
  }

  const continuesUnlisted = (item: StoredTransaction): boolean =>
    (item.utxo?.inputs ?? []).some((input) =>
      !input.collateral && !input.reference && !listed.has(input.tx_hash) && isOrderAddress(input.address));

  const claims = new Map<string, string[]>();
  for (const [root, times] of open) {
    if (times.length !== 1) continue;
    const [since] = times;
    const next = steps.filter((item) =>
      find(item.tx_hash) !== root &&
      item.tx_timestamp > since &&
      item.tx_timestamp - since <= BRIDGE_WINDOW_SECONDS &&
      continuesUnlisted(item));
    if (next.length !== 1) continue;
    const hash = next[0].tx_hash;
    claims.set(hash, [...(claims.get(hash) ?? []), root]);
  }
  for (const [hash, roots] of claims) {
    if (roots.length !== 1) continue;
    const a = find(roots[0]);
    const b = find(hash);
    if (a !== b) parent.set(a, b);
  }
}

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

  bridgeUnsyncedSteps(items, steps, find, parent);

  const members = new Map<string, StoredTransaction[]>();
  for (const item of items) {
    if (!parent.has(item.tx_hash)) continue;
    const root = find(item.tx_hash);
    const chain = members.get(root);
    if (chain) chain.push(item);
    else members.set(root, [item]);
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
