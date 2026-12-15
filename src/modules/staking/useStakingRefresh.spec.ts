import { defineComponent, nextTick } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { walletStore } from '@/stores/walletStore';
import { useStakingRefresh } from './useStakingRefresh';

const read = vi.hoisted(() => vi.fn());
vi.mock('@/shared/composables/refreshStakeAccount', () => ({ refreshStakeAccount: read }));
enableAutoUnmount(afterEach);
const open = () => mount(defineComponent({
  setup: () => ({ follow: useStakingRefresh(key => key) }),
  render: () => null,
}));

describe('staking status after a submission', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    read.mockReset().mockResolvedValue({ active: false, pool_id: null });
    Object.assign(walletStore, { isLocked: false, loggedWallet: { id: 1, network: 'preprod', stakeAddress: 'stake_test' } });
  });
  afterEach(() => { vi.useRealTimers(); });

  it('refreshes once on entry and follows the new pool through a stale response and an outage', async () => {
    const view = open();
    await nextTick();
    expect(read).toHaveBeenCalledTimes(1);
    read.mockResolvedValueOnce({ pool_id: 'old' }).mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ pool_id: 'new' });
    view.vm.follow('new');
    await vi.advanceTimersByTimeAsync(11_999);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('waits for deregistration rather than a missing pool id alone', async () => {
    const view = open();
    await nextTick();
    read.mockResolvedValueOnce({ active: true, pool_id: null });
    view.vm.follow(null);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('cancels old retries on account switch, lock and unmount', async () => {
    const view = open();
    await nextTick();
    view.vm.follow('new');
    walletStore.loggedWallet.id = 2;
    await nextTick();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[1]?.[0].id).toBe(2);
    view.vm.follow('new');
    walletStore.isLocked = true;
    await nextTick();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(read).toHaveBeenCalledTimes(2);
    walletStore.isLocked = false;
    await nextTick();
    view.vm.follow('new');
    view.unmount();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('bounds retries when the indexer never catches up', async () => {
    const view = open();
    await nextTick();
    view.vm.follow('new');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(read).toHaveBeenCalledTimes(7);
  });
});
