/**
 * The release cap (GV-37) for what a vault itself pays into ANOTHER vault of this wallet: a vault
 * Send, a payout list, a close-out and a migration. The wallet's own Send is `useDepositGuard.ts`;
 * this is the same check (`firstCappedDeposit`) over the transactions a proposer is about to hand
 * to the co-owners, summed over every transaction of the proposal (a close-out's batches all pay
 * one address).
 *
 * Only the proposer's build is held to it: the cap binds honest Gero builds, and a co-owner's
 * signature on a proposal is never refused for it (signing is never capped or gated).
 *
 * What returns to the spending vault (change, or its own script under another stake part) adds
 * nothing to it and is not counted. A vault whose holdings or price cannot be read refuses
 * (`VALUE_UNKNOWN`); a store that cannot be read refuses a transaction that pays any script
 * address (`STORE_UNAVAILABLE`), as the wallet's Send does. Uncapped networks skip the cap.
 *
 * The first-spend drill (`firstSpendDrill.ts`, GV-21) comes first, on every network: a vault in its
 * drill takes no payment from another vault at all (`DRILL_FROM_VAULT`), since its drill deposit
 * comes from an owner's own wallet; one whose drill state cannot be read refuses (`DRILL_UNKNOWN`).
 */
import { inject } from 'vue';
import { vaultStore } from '@/db/vaultStore';
import type { VaultNetwork } from '@/shared/gerovault';
import type { VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import { GEROVAULT_CAP_INPUTS, GEROVAULT_DRILL_INPUTS, GEROVAULT_STORE, GEROVAULT_WALLET, loggedGerovaultWallet, type GerovaultCapInputs } from '@/modules/gerovault/detail/contextKeys';
import { firstCappedDeposit, paymentScriptHashOf, type DepositOutput } from '@/modules/gerovault/detail/depositGuard';
import { walletCapInputs, walletDrillInputs, type DepositBlock } from '@/modules/gerovault/detail/useDepositGuard';
import { firstDrillDeposit, type DrillInputs } from './firstSpendDrill';
import type { SpendReview } from '@/modules/gerovault/spend/review';
import { releaseCapUsd } from './releaseCaps';

/** What the transactions pay away from the spending vault, as the cap reads outputs. */
export function outputsLeavingVault(reviews: readonly SpendReview[]): DepositOutput[] {
  return reviews.flatMap(review => (review.status === 'ready'
    ? review.outputs
      .filter(output => output.kind !== 'change' && output.kind !== 'vault_script_other_stake')
      .map(output => ({ address: output.address, lovelace: output.value.lovelace, assets: output.value.tokens.length }))
    : []));
}

/**
 * The drill or cap refusal for a proposal of `spendingVaultId` on `network`, or null when it fits
 * (or nothing is paid to a script). `records` reads this wallet's vaults on that network, any status.
 */
export async function vaultSpendCapBlock(
  spendingVaultId: string,
  network: VaultNetwork,
  reviews: readonly SpendReview[],
  records: () => Promise<readonly VaultRecord[]>,
  inputs: GerovaultCapInputs,
  drill: DrillInputs = walletDrillInputs,
): Promise<DepositBlock | null> {
  const sends = outputsLeavingVault(reviews).filter(output => paymentScriptHashOf(output.address) !== undefined);
  if (sends.length === 0) return null;
  let others: readonly VaultRecord[];
  try {
    others = (await records()).filter(record => record.vaultId !== spendingVaultId);
  } catch {
    return { blocked: true, reason: 'STORE_UNAVAILABLE' };
  }
  const drilling = await firstDrillDeposit(sends, others, 'vault', drill);
  if (drilling.blocked) return drilling;
  if (releaseCapUsd(network) === null) return null;
  const result = await firstCappedDeposit(sends, others, network, record => inputs.held(record), inputs.adaUsd());
  return result.blocked ? result : null;
}

/** The check with the vault screens' own store, wallet and cap inputs (a test hands in its own). */
export function useVaultSpendCap() {
  const store: VaultStore = inject(GEROVAULT_STORE, null) ?? vaultStore;
  const wallet = inject(GEROVAULT_WALLET, null) ?? loggedGerovaultWallet;
  const inputs = inject(GEROVAULT_CAP_INPUTS, null) ?? walletCapInputs;
  const drill = inject(GEROVAULT_DRILL_INPUTS, null) ?? walletDrillInputs;

  /**
   * Null when the proposal fits every cap. Never throws. `alsoVaults` are vaults of other wallets on
   * this device the proposal may pay into (a change of owners' new vault, GV-110): capped as this
   * wallet's are.
   */
  async function check(spending: Pick<VaultRecord, 'vaultId' | 'network'>, reviews: readonly SpendReview[], alsoVaults: readonly VaultRecord[] = []): Promise<DepositBlock | null> {
    const logged = wallet();
    return vaultSpendCapBlock(
      spending.vaultId,
      spending.network,
      reviews,
      async () => {
        if (!logged) throw new Error('No wallet');
        const own = await store.list(logged.walletId, { network: spending.network });
        const extra = alsoVaults.filter(v => v.network === spending.network && !own.some(o => o.vaultId === v.vaultId));
        return [...own, ...extra];
      },
      inputs,
      drill,
    );
  }

  return { check };
}
