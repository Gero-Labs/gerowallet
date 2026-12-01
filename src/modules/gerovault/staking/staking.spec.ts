// The vault's Staking tab rules (GV-31): reading the stake account, and which proposals it offers.
import { describe, expect, it, vi } from 'vitest';
import { parseStakeAccount, readVaultStakeAccount, type VaultStakeAccount } from './vaultStakeAccount';
import { stakeActionFor, stakingOptions } from './stakingModel';

const POOL = 'pool12yscr8j3zs34ewxrwlk0p2w5uvgcnrzywpp78ddjsj8kxd530f9';
const DREP = 'drep_always_abstain';
const account = (patch: Partial<VaultStakeAccount> = {}): VaultStakeAccount => ({ registered: true, poolId: POOL, drepId: DREP, rewardsLovelace: 3_000_000n, ...patch });

describe('the vault stake account', () => {
  it('reads a registered, delegated account', () => {
    expect(parseStakeAccount({ active: true, pool_id: POOL, drep_id: DREP, withdrawable_amount: '3500000' }))
      .toEqual({ registered: true, poolId: POOL, drepId: DREP, rewardsLovelace: 3_500_000n });
  });

  it('reads an account the chain has never seen as unregistered', () => {
    expect(parseStakeAccount({ active: false, pool_id: null, drep_id: null, rewards_sum: '0', withdrawable_amount: '0' }))
      .toEqual({ registered: false, poolId: null, drepId: null, rewardsLovelace: 0n });
  });

  it('reads rewards given as a safe integer', () => {
    expect(parseStakeAccount({ active: true, pool_id: null, drep_id: null, withdrawable_amount: 42 }).rewardsLovelace).toBe(42n);
  });

  it.each([
    ['nothing', null],
    ['no registration flag', { pool_id: POOL, withdrawable_amount: '0' }],
    ['a pool that does not read', { active: true, pool_id: 'pool1nope', withdrawable_amount: '0' }],
    ['negative rewards', { active: true, pool_id: null, withdrawable_amount: '-1' }],
    ['fractional rewards', { active: true, pool_id: null, withdrawable_amount: '1.5' }],
    ['a vote delegate that is not text', { active: true, pool_id: null, drep_id: 7, withdrawable_amount: '0' }],
  ])('refuses %s rather than show "not staking"', (_, raw) => {
    expect(() => parseStakeAccount(raw)).toThrow(TypeError);
  });

  it('asks the source for the reward address it is given', async () => {
    const source = vi.fn().mockResolvedValue({ active: false, pool_id: null, drep_id: null, withdrawable_amount: '0' });
    await readVaultStakeAccount('stake_test17abc', source);
    expect(source).toHaveBeenCalledWith('stake_test17abc');
  });
});

describe('what the Staking tab offers', () => {
  it('offers only staking to an unregistered vault', () => {
    expect(stakingOptions(account({ registered: false, poolId: null, drepId: null, rewardsLovelace: 0n })))
      .toEqual({ canStake: true, canChangePool: false, withdrawBlock: 'no_rewards', stopBlock: 'no_rewards' });
  });

  it('offers every action to a registered vault with rewards and a vote delegate', () => {
    expect(stakingOptions(account())).toEqual({ canStake: false, canChangePool: true, withdrawBlock: null, stopBlock: null });
  });

  it('names the missing vote delegate as the reason rewards cannot come out', () => {
    expect(stakingOptions(account({ drepId: null }))).toMatchObject({ withdrawBlock: 'no_vote_delegate', stopBlock: 'no_vote_delegate' });
  });

  it('lets a vault with no rewards stop staking without a vote delegate', () => {
    expect(stakingOptions(account({ drepId: null, rewardsLovelace: 0n }))).toMatchObject({ withdrawBlock: 'no_rewards', stopBlock: null });
  });

  it('builds each action from the account', () => {
    const a = account();
    expect(stakeActionFor('register_delegate', a, { poolId: POOL, depositLovelace: 2_000_000n })).toEqual({ kind: 'register_delegate', poolId: POOL, depositLovelace: 2_000_000n });
    expect(stakeActionFor('delegate', a, { poolId: POOL, depositLovelace: 2_000_000n })).toEqual({ kind: 'delegate', poolId: POOL });
    expect(stakeActionFor('withdraw', a, { depositLovelace: 2_000_000n })).toEqual({ kind: 'withdraw', rewardsLovelace: 3_000_000n });
    expect(stakeActionFor('deregister', a, { depositLovelace: 2_000_000n })).toEqual({ kind: 'deregister', depositLovelace: 2_000_000n, rewardsLovelace: 3_000_000n });
  });
});
