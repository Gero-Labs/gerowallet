import { flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, reactive, type EffectScope } from 'vue';

const BASE = 'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x';
const api = vi.hoisted(() => ({ claimable: vi.fn(), optedOut: vi.fn(), getOrders: vi.fn(), balances: vi.fn(), slot: 0, drops: false }));

vi.mock('@/stores/walletStore', async () => {
  const actual = await vi.importActual<typeof import('@/stores/walletStore')>('@/stores/walletStore');
  const { reactive: r } = await vi.importActual<typeof import('vue')>('vue');
  return { ...actual, walletStore: r({ loggedWallet: null, account: null, config: {}, transactions: [] }) };
});
vi.mock('@/stores/networkStore', () => ({ default: { getCurrentSlot: () => api.slot }, networkStore: {} }));
vi.mock('@/stores/featureFlagsStore', () => {
  const store = {
    isRealFiEnabled: () => true, isFluidLendingEnabled: () => false, isDripDropzEnabled: () => false,
    isGeroDropsEnabled: () => api.drops,
  };
  return { default: store, featureFlagsStore: store };
});
vi.mock('@/api/cashback-api', () => ({ default: { claimable: api.claimable } }));
vi.mock('@/api/drops-api', () => ({ getDropBalances: api.balances }));
vi.mock('@/chrome/bringAddressSharing', () => ({ readBringOptOut: api.optedOut }));
vi.mock('@/modules/realfi/services/realfiClient', () => ({
  resolveRealFiReadClient: async () => ({ status: 'ok', client: { getOrders: api.getOrders } }),
}));

import { walletStore } from '@/stores/walletStore';
import { useEarnActions } from './useEarnActions';

const store = walletStore as unknown as { loggedWallet: unknown; account: unknown; config: unknown };
const wallet = (over = {}) => reactive({ id: 1, chain: 'Cardano', network: 'Mainnet', baseAddress: BASE, stakeAddress: 'stake1x', ...over });
const staked = { pool_id: 'pool1x', drep_id: 'drep1x', withdrawable_amount: '0', controlled_amount: '100000000' };
const unstake = {
  txHash: 'aa', outputIndex: 0, action: 'Unstake', status: 'Executed', unlockSlot: '100', resultTxHash: 'bb', resultOutputIndex: 0,
};

let scope: EffectScope;
const start = async () => {
  const state = scope.run(() => useEarnActions())!;
  await flushPromises();
  return state;
};

describe('useEarnActions', () => {
  beforeEach(() => {
    localStorage.clear();
    scope = effectScope();
    Object.assign(api, { slot: 0, drops: false });
    api.claimable.mockReset().mockResolvedValue([]);
    api.optedOut.mockReset().mockResolvedValue(false);
    api.getOrders.mockReset().mockResolvedValue([]);
    api.balances.mockReset().mockResolvedValue({ projects: [], claimFeeLovelace: 0 });
    store.loggedWallet = wallet();
    store.account = staked;
    store.config = {};
  });
  afterEach(() => {
    scope.stop();
    vi.useRealTimers();
  });

  it('counts nothing when there is nothing to do', async () => {
    expect((await start()).count.value).toBe(0);
  });

  it('counts each product once: rewards, cashback, an opened RealFi unstake and Gero Drops', async () => {
    store.account = { ...staked, withdrawable_amount: '12400000' };
    api.claimable.mockResolvedValue([{ symbol: 'ADA', amount: 3.5 }, { symbol: 'USDC', amount: 1 }]);
    api.getOrders.mockResolvedValue([unstake]);
    api.slot = 100;
    api.drops = true;
    api.balances.mockResolvedValue({
      projects: [{ projectId: 1, name: 'GERO', policyId: 'aa', assetNameHex: 'bb', decimals: 6, total: 5n, epochs: [] }], claimFeeLovelace: 0,
    });
    expect((await start()).count.value).toBe(4);
  });

  it('does not count an unstake whose wait is not over', async () => {
    api.getOrders.mockResolvedValue([unstake]);
    api.slot = 99;
    expect((await start()).count.value).toBe(0);
  });

  it('never sends the address to Bring while the user has cashback turned off', async () => {
    api.optedOut.mockResolvedValue(true);
    await start();
    expect(api.claimable).not.toHaveBeenCalled();
  });

  it('asks no partner on a testnet', async () => {
    store.loggedWallet = wallet({ network: 'Preprod' });
    await start();
    expect(api.claimable).not.toHaveBeenCalled();
    expect(api.getOrders).not.toHaveBeenCalled();
  });

  it('stops counting the invitation to stake once the hub was seen, for that wallet only', async () => {
    store.account = { ...staked, pool_id: '' };
    const state = await start();
    expect(state.count.value).toBe(1);
    state.markSeen();
    await flushPromises();
    expect(state.count.value).toBe(0);
    expect(state.staking.value).toEqual({ kind: 'start' });
    store.loggedWallet = wallet({ id: 2 });
    await flushPromises();
    expect(state.count.value).toBe(1);
  });

  it('empties at a wallet switch and drops the old wallet\'s late answer', async () => {
    let answer: (rows: unknown[]) => void = () => {};
    api.claimable.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const state = await start();
    store.loggedWallet = wallet({ id: 2, baseAddress: `${BASE}2` });
    await flushPromises();
    answer([{ symbol: 'ADA', amount: 9 }]);
    await flushPromises();
    expect(state.cashback.value).toEqual([]);
  });

  it('asks again on a later visit, and keeps what it knew when that read fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    api.claimable.mockResolvedValue([{ symbol: 'ADA', amount: 2 }]);
    const state = await start();
    state.refreshIfOld();
    expect(api.claimable).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 16_000);
    api.claimable.mockRejectedValue(new Error('down'));
    state.refreshIfOld();
    await flushPromises();
    expect(api.claimable).toHaveBeenCalledTimes(2);
    expect(state.count.value).toBe(1);
  });

  it('stops counting a claim once it was read, and keeps it listed', async () => {
    store.account = { ...staked, withdrawable_amount: '12400000' };
    api.claimable.mockResolvedValue([{ symbol: 'ADA', amount: 3.5 }]);
    const state = await start();
    state.markRead('staking');
    await flushPromises();
    expect(state.count.value).toBe(1);
    expect(state.claims.value.map((c) => [c.id, c.unread])).toEqual([['staking', false], ['cashback', true]]);
    state.markRead();
    await flushPromises();
    expect(state.count.value).toBe(0);
    store.loggedWallet = wallet({ id: 2 });
    await flushPromises();
    expect(state.count.value).toBe(2);
  });

  it('does not count read rewards again as they grow or load, but counts new ones after a withdrawal', async () => {
    const rewards = async (lovelace: string) => {
      store.account = { ...staked, withdrawable_amount: lovelace };
      await flushPromises();
    };
    await rewards('12400000');
    const state = await start();
    state.markRead();
    for (const same of ['15000000', '0', '15000000']) {
      await rewards(same);
      expect(state.count.value).toBe(0);
    }
    await rewards('0');
    await rewards('13000000');
    expect(state.count.value).toBe(1);
  });

  it('counts rewards after a withdrawal even when they are more than the ones read', async () => {
    const mine = { ...staked, walletId: 1, rewards_sum: '90000000' };
    store.account = { ...mine, withdrawable_amount: '1500000' };
    const state = await start();
    state.markRead();
    // A placeholder account while the real one loads is not a withdrawal.
    store.account = { ...mine, rewards_sum: '0', withdrawable_amount: '0' };
    await flushPromises();
    store.account = { ...mine, withdrawable_amount: '1600000' };
    await flushPromises();
    expect(state.count.value).toBe(0);
    store.account = { ...mine, withdrawable_amount: '0' };
    await flushPromises();
    store.account = { ...mine, withdrawable_amount: '1700000' };
    await flushPromises();
    expect(state.count.value).toBe(1);
  });

  it('does not count read rewards again when the vote delegate changes', async () => {
    store.account = { ...staked, withdrawable_amount: '5000000' };
    const state = await start();
    state.markRead();
    store.account = { ...staked, drep_id: '', withdrawable_amount: '5000000' };
    await flushPromises();
    expect(state.staking.value?.kind).toBe('locked');
    expect(state.count.value).toBe(0);
  });

  it('ignores the last wallet\'s account while a switch is under way', async () => {
    store.account = { ...staked, walletId: 1, withdrawable_amount: '5000000' };
    const state = await start();
    state.markRead();
    store.account = { ...staked, walletId: 2, withdrawable_amount: '90000000' };
    await flushPromises();
    store.account = { ...staked, walletId: 1, withdrawable_amount: '5000000' };
    await flushPromises();
    expect(state.count.value).toBe(0);
  });

  it('counts more cashback, and cashback that comes after a claim, as new', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const answer = async (rows: unknown[]) => {
      vi.setSystemTime(Date.now() + 16_000);
      api.claimable.mockResolvedValue(rows);
      state.refreshIfOld();
      await flushPromises();
    };
    api.claimable.mockResolvedValue([{ symbol: 'ADA', amount: 3 }]);
    const state = await start();
    state.markRead();
    await answer([{ symbol: 'ADA', amount: 3 }]);
    expect(state.count.value).toBe(0);
    await answer([{ symbol: 'ADA', amount: 4 }]);
    expect(state.count.value).toBe(1);
    state.markRead();
    await answer([]);
    await answer([{ symbol: 'ADA', amount: 1 }]);
    expect(state.count.value).toBe(1);
  });

  it('counts another RealFi unstake that opens, and Gero Drops again after a claim', async () => {
    const project = { projectId: 1, name: 'GERO', policyId: 'aa', assetNameHex: 'bb', decimals: 6, total: 5n, epochs: [] };
    vi.useFakeTimers({ toFake: ['Date'] });
    const reread = async () => {
      vi.setSystemTime(Date.now() + 16_000);
      state.refreshIfOld();
      await flushPromises();
    };
    api.slot = 100;
    api.drops = true;
    api.getOrders.mockResolvedValue([unstake]);
    api.balances.mockResolvedValue({ projects: [project], claimFeeLovelace: 0 });
    const state = await start();
    state.markRead();
    expect(state.count.value).toBe(0);
    api.getOrders.mockResolvedValue([unstake, { ...unstake, txHash: 'cc' }]);
    api.balances.mockResolvedValue({ projects: [], claimFeeLovelace: 0 });
    await reread();
    expect(state.count.value).toBe(1);
    api.balances.mockResolvedValue({ projects: [project], claimFeeLovelace: 0 });
    await reread();
    expect(state.count.value).toBe(2);
  });
});
