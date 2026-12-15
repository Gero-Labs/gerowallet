// src/stores/controlledAmount.spec.ts
//
// `controlled_amount` is a stake-level total, and CIP-113 UTxOs sit at the shared
// programmable-logic-base script address under the wallet's own stake credential — so
// their lovelace is inside that total while being unspendable through Gero. Every
// max-send, swap-sizing and delegation surface reads the field as spendable ADA, so the
// subtraction has to survive every order the account and the partition can arrive in.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));

// clearForWalletSwitch() and logout() clear the wallet-scoped alarms; there is no extension API here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- minimal stand-in for the chrome namespace
(globalThis as any).chrome = {
  alarms: { getAll: (cb: (alarms: unknown[]) => void) => cb([]), clear: vi.fn() },
  tabs: { query: vi.fn() },
};

import WalletStore, {
  walletStore,
  spendableControlledAmount,
  hasProgrammableLockedLovelace,
  hasListedLockedLovelace,
  hasLockedLovelace,
  totalProgrammableLockedLovelace,
  totalListedLockedLovelace,
  totalDappStakedLovelace,
  totalAfterRewardsOnlyUpdate,
  withdrawableRewards,
  type Account,
} from './walletStore';
import type { OwnListing } from '@/chrome/nftMarket/ownListings';
import { delegatedStakeLovelace } from '@/shared/utils/delegatedStake';

const account = (controlled: string) => ({ controlled_amount: controlled } as Account);

describe('spendable controlled_amount', () => {
  beforeEach(() => {
    WalletStore.setProgrammableTokens({}, '0');
    WalletStore.setListedListings([]);
    WalletStore.setAccount(null);
  });

  it('leaves the account untouched when nothing is locked', () => {
    WalletStore.setAccount(account('10000000'));

    expect(walletStore.account?.controlled_amount).toBe('10000000');
  });

  it('subtracts the locked lovelace when the partition is already known', () => {
    WalletStore.setProgrammableTokens({}, '4000000');
    WalletStore.setAccount(account('10000000'));

    expect(walletStore.account?.controlled_amount).toBe('6000000');
    expect(walletStore.account?.controlled_amount_total).toBe('10000000');
  });

  // The SYNC push carries both, and the account is applied first.
  it('re-derives when the partition arrives after the account', () => {
    WalletStore.setAccount(account('10000000'));
    WalletStore.setProgrammableTokens({}, '4000000');

    expect(walletStore.account?.controlled_amount).toBe('6000000');
  });

  it('does not subtract twice when the same account is applied again', () => {
    WalletStore.setProgrammableTokens({}, '4000000');
    WalletStore.setAccount(account('10000000'));
    WalletStore.setAccount(walletStore.account);

    expect(walletStore.account?.controlled_amount).toBe('6000000');
  });

  it('restores the full amount once the locked holdings are gone', () => {
    WalletStore.setProgrammableTokens({}, '4000000');
    WalletStore.setAccount(account('10000000'));
    WalletStore.setProgrammableTokens({}, '0');

    expect(walletStore.account?.controlled_amount).toBe('10000000');
  });

  // controlled_amount also carries withdrawable rewards, so a locked share larger than
  // the UTxO total is possible in principle; a negative balance is not.
  it('floors at zero rather than reporting a negative balance', () => {
    WalletStore.setProgrammableTokens({}, '12000000');
    WalletStore.setAccount(account('10000000'));

    expect(walletStore.account?.controlled_amount).toBe('0');
  });

  it('passes an unparseable amount through untouched', () => {
    WalletStore.setProgrammableTokens({}, '4000000');

    expect(spendableControlledAmount('not-a-number')).toBe('not-a-number');
  });

  // Payment-key-owned CIP-113 UTxOs sit under another reward address: their lovelace was
  // never in this stake address's total, so taking it off would understate the balance.
  it('does not subtract lovelace locked under a payment-key owner', () => {
    WalletStore.setProgrammableTokens({}, '4000000', '2000000');
    WalletStore.setAccount(account('10000000'));

    expect(walletStore.account?.controlled_amount).toBe('6000000');
  });

  it('still counts payment-key-owned lovelace as locked holdings', () => {
    WalletStore.setProgrammableTokens({}, '0', '2000000');

    expect(totalProgrammableLockedLovelace()).toBe(2_000_000n);
    expect(hasProgrammableLockedLovelace()).toBe(true);
  });
});

// The Gero NFT market's own listings sit at the listing script under the wallet's stake key, so
// their deposit is inside the same stake-level total. It comes off exactly like the CIP-113
// share, in whatever order the account, the partitions and repeated applications arrive.
describe('spendable controlled_amount with own listings', () => {
  const listing = (n: number): OwnListing => ({
    ref: `${String(n).repeat(64)}#0`,
    unit: `${'a'.repeat(56)}${n.toString(16).padStart(2, '0')}`,
    datum: {
      owner: '0'.repeat(56),
      sellerAddress: 'addr_test1vqeux7xwusdju9nmkq6w98zrx4u8lcgfjgnpm29r09dqsvqpq4cwy',
      price: 100_000_000n,
      royalties: [],
      buyer: null,
    },
    depositLovelace: '2000000',
    deploymentVersion: 1,
  });

  beforeEach(() => {
    WalletStore.setProgrammableTokens({}, '0');
    WalletStore.setListedListings([]);
    WalletStore.setAccount(null);
  });

  it('subtracts the listed lovelace when the listings are already known', () => {
    WalletStore.setListedListings([listing(1)]);
    WalletStore.setAccount(account('10000000'));

    expect(walletStore.account?.controlled_amount).toBe('8000000');
    expect(walletStore.account?.controlled_amount_total).toBe('10000000');
  });

  it('re-derives when the listings land after the account', () => {
    WalletStore.setAccount(account('10000000'));
    WalletStore.setListedListings([listing(1), listing(2)]);

    expect(walletStore.account?.controlled_amount).toBe('6000000');
  });

  it('subtracts the CIP-113 share and the listed share together', () => {
    WalletStore.setProgrammableTokens({}, '4000000');
    WalletStore.setListedListings([listing(1)]);
    WalletStore.setAccount(account('10000000'));

    expect(walletStore.account?.controlled_amount).toBe('4000000');
  });

  it('subtracts both whichever arrives last', () => {
    WalletStore.setAccount(account('10000000'));
    WalletStore.setListedListings([listing(1)]);
    WalletStore.setProgrammableTokens({}, '4000000');
    expect(walletStore.account?.controlled_amount).toBe('4000000');

    WalletStore.setAccount(null);
    WalletStore.setProgrammableTokens({}, '4000000');
    WalletStore.setAccount(account('10000000'));
    WalletStore.setListedListings([listing(1)]);
    expect(walletStore.account?.controlled_amount).toBe('4000000');
  });

  it('does not subtract twice when the same account is applied again', () => {
    WalletStore.setProgrammableTokens({}, '4000000');
    WalletStore.setListedListings([listing(1)]);
    WalletStore.setAccount(account('10000000'));
    WalletStore.setAccount(walletStore.account);
    WalletStore.setAccount(walletStore.account);

    expect(walletStore.account?.controlled_amount).toBe('4000000');
    expect(walletStore.account?.controlled_amount_total).toBe('10000000');
  });

  it('does not subtract twice when the same listings are applied again', () => {
    WalletStore.setAccount(account('10000000'));
    WalletStore.setListedListings([listing(1)]);
    WalletStore.setListedListings([listing(1)]);

    expect(walletStore.account?.controlled_amount).toBe('8000000');
  });

  it('restores the amount once the listings are gone', () => {
    WalletStore.setListedListings([listing(1)]);
    WalletStore.setAccount(account('10000000'));
    WalletStore.setListedListings([]);

    expect(walletStore.account?.controlled_amount).toBe('10000000');
  });

  it('floors at zero rather than reporting a negative balance', () => {
    WalletStore.setProgrammableTokens({}, '9000000');
    WalletStore.setListedListings([listing(1)]);
    WalletStore.setAccount(account('10000000'));

    expect(walletStore.account?.controlled_amount).toBe('0');
  });

  // One source of truth: the locked total is the deposits of `listedListings`, so it cannot drift
  // from them (the store holds no second copy of it).
  it('derives the locked lovelace from the listings: no second figure to keep in step', () => {
    WalletStore.setListedListings([listing(1)]);
    expect(totalListedLockedLovelace()).toBe(2_000_000n);
    WalletStore.setListedListings([listing(1), listing(2)]);
    expect(totalListedLockedLovelace()).toBe(4_000_000n);
    expect(Object.keys(walletStore)).not.toContain('listedLockedLovelace');

    // Whatever reaches the store's list is what counts, wherever it came from (a broadcast, a hydration).
    walletStore.listedListings = [];
    expect(totalListedLockedLovelace()).toBe(0n);
    expect(hasListedLockedLovelace()).toBe(false);
  });

  it('reads a deposit that is not a number as nothing locked, never as an error', () => {
    WalletStore.setListedListings([{ ...listing(1), depositLovelace: 'lots' }, listing(2)]);
    expect(totalListedLockedLovelace()).toBe(2_000_000n);
    WalletStore.setListedListings([{ ...listing(3), depositLovelace: 'lots' }]);
    expect(totalListedLockedLovelace()).toBe(0n);
    expect(hasListedLockedLovelace()).toBe(false);
  });

  it('counts the listed lovelace as locked holdings, apart from the CIP-113 helpers', () => {
    WalletStore.setListedListings([listing(1)]);

    expect(totalListedLockedLovelace()).toBe(2_000_000n);
    expect(hasListedLockedLovelace()).toBe(true);
    expect(hasProgrammableLockedLovelace()).toBe(false);
    expect(hasLockedLovelace()).toBe(true);
  });

  it('keeps the listings in the store and clears them on logout and on a wallet switch', () => {
    WalletStore.setListedListings([listing(1)]);
    expect(walletStore.listedListings).toHaveLength(1);
    expect(totalListedLockedLovelace()).toBe(2_000_000n);

    WalletStore.clearForWalletSwitch();
    expect(walletStore.listedListings).toEqual([]);
    expect(totalListedLockedLovelace()).toBe(0n);

    WalletStore.setListedListings([listing(2)]);
    WalletStore.logout();
    expect(walletStore.listedListings).toEqual([]);
    expect(totalListedLockedLovelace()).toBe(0n);
  });
});

describe('dApp-staked holdings', () => {
  const held = (lovelace: string) => ({ fx: { dappName: 'Fixture', lovelace, units: {} } });

  beforeEach(() => {
    WalletStore.setProgrammableTokens({}, '0');
    WalletStore.setListedListings([]);
    WalletStore.setDappStaked({});
    WalletStore.setAccount(null);
  });

  it('nets the staked lovelace from the provider total', () => {
    WalletStore.setDappStaked(held('2611860'));
    WalletStore.setAccount(account('12706195971'));

    expect(walletStore.account?.controlled_amount).toBe('12703584111');
    expect(walletStore.account?.controlled_amount_total).toBe('12706195971');
  });

  it('is idempotent when applied twice', () => {
    WalletStore.setDappStaked(held('2611860'));
    WalletStore.setAccount(account('12706195971'));
    WalletStore.setAccount(walletStore.account);

    expect(walletStore.account?.controlled_amount).toBe('12703584111');
  });

  it('re-derives an account that landed before the holdings', () => {
    WalletStore.setAccount(account('12706195971'));
    WalletStore.setDappStaked(held('2611860'));

    expect(walletStore.account?.controlled_amount).toBe('12703584111');
  });

  it('counts a malformed lovelace as zero without throwing', () => {
    WalletStore.setDappStaked(held('x'));
    expect(totalDappStakedLovelace()).toBe(0n);
    WalletStore.setAccount(account('5000000'));
    expect(walletStore.account?.controlled_amount).toBe('5000000');
  });

  it('is locked lovelace on its own', () => {
    WalletStore.setDappStaked(held('2611860'));
    expect(hasLockedLovelace()).toBe(true);
  });

  it('clears on logout and on a wallet switch', () => {
    WalletStore.setDappStaked(held('2611860'), '4000000');
    WalletStore.clearForWalletSwitch();
    expect(walletStore.dappStaked).toEqual({});
    expect(walletStore.dappStakedLockedLovelace).toBe('0');

    WalletStore.setDappStaked(held('2611860'), '4000000');
    WalletStore.logout();
    expect(walletStore.dappStaked).toEqual({});
    expect(walletStore.dappStakedLockedLovelace).toBe('0');
    expect(totalDappStakedLovelace()).toBe(0n);
  });

  // A position not shown (no verified pool yet, a receipt elsewhere, a stray UTxO at the script)
  // is still at the script under this wallet's stake key: unspendable, and inside the total.
  it('nets the lovelace of every dApp-staked UTxO, shown or not', () => {
    WalletStore.setDappStaked({}, '3000000');
    WalletStore.setAccount(account('10000000'));

    expect(walletStore.account?.controlled_amount).toBe('7000000');
    expect(totalDappStakedLovelace()).toBe(0n);
  });

  it('nets the locked total, not the shown sum, when both are given', () => {
    WalletStore.setDappStaked(held('2000000'), '3500000');
    WalletStore.setAccount(account('10000000'));

    expect(walletStore.account?.controlled_amount).toBe('6500000');
    expect(totalDappStakedLovelace()).toBe(2_000_000n);
  });

  it('re-derives the account when only the unshown share changes', () => {
    WalletStore.setAccount(account('10000000'));
    WalletStore.setDappStaked({}, '1000000');

    expect(walletStore.account?.controlled_amount).toBe('9000000');
  });

  it('counts a malformed locked total as zero without throwing', () => {
    WalletStore.setDappStaked({}, 'x');
    WalletStore.setAccount(account('5000000'));
    expect(walletStore.account?.controlled_amount).toBe('5000000');
  });
});

// The provider's total counts the withdrawable rewards, which are in no UTxO: only a withdrawal
// spends them. They come off like the locked shares, and stay the account's own field.
describe('spendable controlled_amount with withdrawable rewards', () => {
  const withRewards = (controlled: string, rewards: unknown) =>
    ({ controlled_amount: controlled, withdrawable_amount: rewards } as Account);

  beforeEach(() => {
    WalletStore.setProgrammableTokens({}, '0');
    WalletStore.setListedListings([]);
    WalletStore.setDappStaked({}, '0');
    WalletStore.setAccount(null);
  });

  it('takes the rewards off the total and keeps them as their own field', () => {
    WalletStore.setAccount(withRewards('10000000', '2000000'));

    expect(walletStore.account?.controlled_amount).toBe('8000000');
    expect(walletStore.account?.controlled_amount_total).toBe('10000000');
    expect(walletStore.account?.withdrawable_amount).toBe('2000000');
  });

  it('takes them off once, however often the account is applied', () => {
    WalletStore.setAccount(withRewards('10000000', '2000000'));
    WalletStore.setAccount(walletStore.account);
    WalletStore.setProgrammableTokens({}, '0');

    expect(walletStore.account?.controlled_amount).toBe('8000000');
  });

  it('takes them off together with a locked share', () => {
    WalletStore.setProgrammableTokens({}, '3000000');
    WalletStore.setAccount(withRewards('10000000', '2000000'));

    expect(walletStore.account?.controlled_amount).toBe('5000000');
  });

  it('reads a wallet whose total is all rewards as holding nothing spendable', () => {
    WalletStore.setAccount(withRewards('2000000', '2000000'));

    expect(walletStore.account?.controlled_amount).toBe('0');
  });

  it.each([undefined, null, '', 'x', '-5', '1.5'])('counts rewards of %j as none', (rewards) => {
    WalletStore.setAccount(withRewards('10000000', rewards));

    expect(walletStore.account?.controlled_amount).toBe('10000000');
  });

  it('reads rewards given as a number', () => {
    expect(withdrawableRewards(2_000_000)).toBe(2_000_000n);
    expect(spendableControlledAmount('10000000', 2_000_000)).toBe('8000000');
  });
});

// The `account` row's total is UTxOs plus rewards. An update naming the rewards alone moves it.
describe('account row total on a rewards-only update', () => {
  it('moves the total by what the rewards moved', () => {
    expect(totalAfterRewardsOnlyUpdate(
      { controlled_amount: '10000000', withdrawable_amount: '2000000' },
      { withdrawable_amount: '0' },
    )).toBe('8000000');
    expect(totalAfterRewardsOnlyUpdate(
      { controlled_amount: '10000000', withdrawable_amount: '2000000' },
      { withdrawable_amount: '2500000' },
    )).toBe('10500000');
  });

  it('leaves an update that carries a total, or no rewards, alone', () => {
    const stored = { controlled_amount: '10000000', withdrawable_amount: '2000000' };

    expect(totalAfterRewardsOnlyUpdate(stored, { controlled_amount: '9000000', withdrawable_amount: '0' })).toBeUndefined();
    expect(totalAfterRewardsOnlyUpdate(stored, { controlled_amount: null as unknown as string, withdrawable_amount: '0' })).toBeUndefined();
    expect(totalAfterRewardsOnlyUpdate(stored, {})).toBeUndefined();
    expect(totalAfterRewardsOnlyUpdate(stored, null)).toBeUndefined();
  });

  it('has nothing to move without a stored total', () => {
    expect(totalAfterRewardsOnlyUpdate(undefined, { withdrawable_amount: '0' })).toBeUndefined();
    expect(totalAfterRewardsOnlyUpdate({ withdrawable_amount: '2000000' }, { withdrawable_amount: '0' })).toBeUndefined();
    expect(totalAfterRewardsOnlyUpdate({ controlled_amount: 'x', withdrawable_amount: '1' }, { withdrawable_amount: '0' })).toBeUndefined();
  });

  it('never goes below zero', () => {
    expect(totalAfterRewardsOnlyUpdate(
      { controlled_amount: '1000000', withdrawable_amount: '2000000' },
      { withdrawable_amount: '0' },
    )).toBe('0');
  });
});

// A pool counts the whole stake-level total as the stake, and a DRep as the voting power: the
// locked UTxOs and the rewards too. The staking and governance screens show that figure.
describe('delegated stake', () => {
  beforeEach(() => {
    WalletStore.setProgrammableTokens({}, '0');
    WalletStore.setListedListings([]);
    WalletStore.setDappStaked({}, '0');
    WalletStore.setAccount(null);
  });

  it('is the provider total, not the spendable part', () => {
    WalletStore.setProgrammableTokens({}, '3000000');
    WalletStore.setAccount({ controlled_amount: '10000000', withdrawable_amount: '2000000' } as Account);

    expect(walletStore.account?.controlled_amount).toBe('5000000');
    expect(delegatedStakeLovelace(walletStore.account)).toBe('10000000');
  });

  it('reads an account that carries no total as its spendable figure', () => {
    expect(delegatedStakeLovelace({ controlled_amount: '7000000' })).toBe('7000000');
  });

  it('is unknown without an account or an amount', () => {
    expect(delegatedStakeLovelace(null)).toBeUndefined();
    expect(delegatedStakeLovelace(undefined)).toBeUndefined();
    expect(delegatedStakeLovelace({})).toBeUndefined();
  });
});
