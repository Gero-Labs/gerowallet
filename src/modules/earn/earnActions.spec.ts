import { describe, expect, it } from 'vitest';
import { stakingAction } from './earnActions';

const base = { pool_id: 'pool1x', drep_id: 'drep1x', withdrawable_amount: '0', controlled_amount: '100000000' };
const action = (account: Partial<typeof base> | null, over: { autoWithdraw?: boolean; delegationPending?: boolean } = {}) =>
  stakingAction({ account: account && { ...base, ...account }, autoWithdraw: false, delegationPending: false, ...over });

describe('stakingAction', () => {
  it('has nothing to do for a staking wallet with no rewards, or before the account is known', () => {
    expect(action({})).toBeNull();
    expect(action(null)).toBeNull();
  });

  it('offers a withdrawal from 1 ADA of rewards', () => {
    expect(action({ withdrawable_amount: '999999' })).toBeNull();
    expect(action({ withdrawable_amount: '1000000' })).toEqual({ kind: 'withdraw', lovelace: 1_000_000n });
  });

  it('leaves rewards to auto-withdraw, unless they are locked', () => {
    const rewards = { withdrawable_amount: '5000000' };
    expect(action(rewards, { autoWithdraw: true })).toBeNull();
    expect(action({ ...rewards, drep_id: '' }, { autoWithdraw: true })).toEqual({ kind: 'locked', lovelace: 5_000_000n });
  });

  it('invites a wallet that holds ADA and stakes nowhere', () => {
    expect(action({ pool_id: '' })).toEqual({ kind: 'start' });
    expect(action({ pool_id: '' }, { delegationPending: true })).toBeNull();
    expect(action({ pool_id: '', controlled_amount: '4999999' })).toBeNull();
  });

  it('puts rewards before the invitation to stake', () => {
    expect(action({ pool_id: '', withdrawable_amount: '2000000' })).toEqual({ kind: 'withdraw', lovelace: 2_000_000n });
  });
});
