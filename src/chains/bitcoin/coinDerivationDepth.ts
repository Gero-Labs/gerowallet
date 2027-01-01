/** Every account is derived this far; the same as DEFAULT_BITCOIN_GAP_LIMIT (bitcoinKeyManager.ts). */
const FIRST_ADDRESSES = 20;

/**
 * How many addresses per chain to derive to know the address of every coin the wallet holds.
 * On its own, without bitcoinjs-lib: the approval views load that only when they need it.
 */
export function coinDerivationDepth(utxos: unknown): number {
  if (!Array.isArray(utxos)) return FIRST_ADDRESSES;
  return utxos.reduce((depth: number, utxo: { derivationIndex?: unknown } | null) => {
    const index = utxo?.derivationIndex;
    return Number.isSafeInteger(index) ? Math.max(depth, (index as number) + 1) : depth;
  }, FIRST_ADDRESSES);
}
