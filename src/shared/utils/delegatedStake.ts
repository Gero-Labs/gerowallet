import type { Account } from '@/stores/walletStore';

/**
 * The lovelace an account's stake key delegates: the provider's stake-level total, which is
 * every UTxO under the key (the locked ones too) plus the withdrawable rewards. A pool counts
 * all of it as the stake and a DRep as the voting power, so it is what the staking and
 * governance screens show. The store's `controlled_amount` is only the spendable part of it
 * (see spendableControlledAmount in walletStore.ts) and carries the total beside it as
 * `controlled_amount_total`. An account that carries no total (a copy from before the store
 * kept one) reads as its spendable figure.
 *
 * Kept out of walletStore.ts so a spec that mocks the store still gets the real function.
 */
export function delegatedStakeLovelace(
  account: Pick<Partial<Account>, 'controlled_amount' | 'controlled_amount_total'> | null | undefined,
): string | undefined {
  return account?.controlled_amount_total ?? account?.controlled_amount ?? undefined;
}
