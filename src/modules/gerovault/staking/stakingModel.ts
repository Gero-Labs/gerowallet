/**
 * What the vault's Staking tab offers, from its stake account. Pure, so the rules are tested
 * without a page:
 *
 * - Not registered: stake with a pool (registration and delegation in one proposal; GV-31).
 * - Registered: move to another pool; withdraw the rewards; stop staking.
 * - Withdrawing needs a vote delegate (CIP-1694: the ledger refuses a withdrawal from a stake
 *   credential that has none). Setting one is its own proposal, on the Governance side (GV-92), so
 *   here it is only named as the reason.
 * - Stopping staking with rewards withdraws them in the same proposal (a deregistration must leave
 *   nothing behind), so it needs a vote delegate too; with no rewards it does not.
 */
import type { VaultStakeAction } from '@/modules/gerovault/spend/buildStake';
import type { VaultStakeAccount } from './vaultStakeAccount';

export type StakingBlock = 'no_rewards' | 'no_vote_delegate';

export interface StakingOptions {
  /** Not registered: the one action is staking with a pool. */
  readonly canStake: boolean;
  /** Registered: a proposal can move the delegation (or delegate a registered, undelegated vault). */
  readonly canChangePool: boolean;
  /** Why withdrawing is not offered, or null when it is. */
  readonly withdrawBlock: StakingBlock | null;
  /** Why stopping is not offered, or null when it is. */
  readonly stopBlock: StakingBlock | null;
}

export function stakingOptions(account: VaultStakeAccount): StakingOptions {
  if (!account.registered) return { canStake: true, canChangePool: false, withdrawBlock: 'no_rewards', stopBlock: 'no_rewards' };
  const hasRewards = account.rewardsLovelace > 0n;
  const hasVote = account.drepId !== null;
  return {
    canStake: false,
    canChangePool: true,
    withdrawBlock: !hasRewards ? 'no_rewards' : hasVote ? null : 'no_vote_delegate',
    stopBlock: hasRewards && !hasVote ? 'no_vote_delegate' : null,
  };
}

/** The builder's action for one of the tab's buttons. `deposit` is the protocol's stake key deposit. */
export function stakeActionFor(
  kind: VaultStakeAction['kind'],
  account: VaultStakeAccount,
  { poolId, drep, depositLovelace }: { poolId?: string; drep?: string; depositLovelace: bigint },
): VaultStakeAction {
  switch (kind) {
    case 'register_delegate':
      return { kind, poolId: poolId ?? '', depositLovelace };
    case 'delegate':
      return { kind, poolId: poolId ?? '' };
    case 'withdraw':
      return { kind, rewardsLovelace: account.rewardsLovelace };
    case 'deregister':
      return { kind, depositLovelace, rewardsLovelace: account.rewardsLovelace };
    case 'vote_delegate':
      return { kind, drep: drep ?? '' };
    case 'register_vote':
      return { kind, drep: drep ?? '', depositLovelace };
    default:
      // DRep actions (GV-93) are built from their own inputs, not from the Staking tab.
      throw new Error(`No staking action ${kind}`);
  }
}

/**
 * The proposal that sets the vault's vote delegate (GV-92): a vote delegation for a registered
 * vault, with the registration (and its deposit) for one that is not.
 */
export function voteActionFor(account: VaultStakeAccount, drep: string, depositLovelace: bigint): VaultStakeAction {
  return account.registered ? { kind: 'vote_delegate', drep } : { kind: 'register_vote', drep, depositLovelace };
}
