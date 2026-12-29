import { withdrawableRewards, type Account } from '@/stores/walletStore';

/** What there is to do with staking, for the Earn hub's card and the count on the Earn menu item. Pure. */

/** Rewards arrive every epoch, so a smaller amount (a withdrawal's fee is about 0.2 ADA) is not worth a badge. */
export const MIN_REWARDS_LOVELACE = 1_000_000n;
/** Below this a wallet can barely pay the 2 ADA stake key deposit and the fee, so it is not asked to stake. */
export const MIN_STAKE_LOVELACE = 5_000_000n;

export type StakingAction =
  /** Rewards can be withdrawn now. */
  | { kind: 'withdraw'; lovelace: bigint }
  /** Rewards wait for a vote delegate: Cardano refuses the withdrawal without one. */
  | { kind: 'locked'; lovelace: bigint }
  /** The wallet holds ADA and delegates to no pool. */
  | { kind: 'start' };

export interface StakingActionInput {
  account: Pick<Partial<Account>, 'pool_id' | 'drep_id' | 'withdrawable_amount' | 'controlled_amount'> | null | undefined;
  /** The "Auto-withdraw staking rewards" setting: the next send takes the rewards along. */
  autoWithdraw: boolean;
  /** A delegation was sent and is not confirmed yet. */
  delegationPending: boolean;
}

export function stakingAction({ account, autoWithdraw, delegationPending }: StakingActionInput): StakingAction | null {
  if (!account) return null;
  const rewards = withdrawableRewards(account.withdrawable_amount);
  if (rewards >= MIN_REWARDS_LOVELACE) {
    if (!account.drep_id) return { kind: 'locked', lovelace: rewards };
    if (!autoWithdraw) return { kind: 'withdraw', lovelace: rewards };
  }
  if (!account.pool_id && !delegationPending && withdrawableRewards(account.controlled_amount) >= MIN_STAKE_LOVELACE) {
    return { kind: 'start' };
  }
  return null;
}
