import type { RuneBalance } from '@/api/ordinals-api';

/** Two requests go out per address. */
const MAX_ADDRESSES = 20;

/**
 * The addresses to look for inscriptions and runes on: the wallet's first address and its Taproot
 * twin, then each address holding coins, since Receive shows a new address after every payment.
 */
export function ordinalsAddresses(first: string, taproot: string | null, utxos: ReadonlyArray<{ address?: string }>): string[] {
  const addresses = [first, taproot, ...utxos.map((utxo) => utxo?.address)].filter((address): address is string => !!address);
  return [...new Set(addresses)].slice(0, MAX_ADDRESSES);
}

/** One balance per rune, added up over the addresses that hold it. */
export function mergeRuneBalances(perAddress: ReadonlyArray<ReadonlyArray<RuneBalance> | null | undefined>): RuneBalance[] {
  const merged = new Map<string, RuneBalance>();
  for (const held of perAddress.flatMap((list) => list ?? [])) {
    const before = merged.get(held.rune.id);
    merged.set(held.rune.id, before ? { ...before, balance: String(BigInt(before.balance) + BigInt(held.balance)) } : held);
  }
  return [...merged.values()];
}
