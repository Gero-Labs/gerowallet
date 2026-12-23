import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SyncService } from './sync.service';
import type { WalletBg } from '@/chrome/walletBg';
import type { WsSyncMessage } from '@/services/websocket.service';
import { Blockchain } from '@/models/types';
import WalletStore, { walletStore as walletStoreState } from '@/stores/walletStore';

vi.mock('@/api/api', () => ({ Api: class {} }));
vi.mock('@/api/blockchain-api', () => ({ default: {} }));
vi.mock('@/chrome/walletBg', () => ({ WalletBg: class {} }));
vi.mock('@cardano-sdk/core', () => ({ Serialization: {} }));
vi.mock('@/stores/loading', () => ({ default: {} }));
vi.mock('@/stores/networkStore', () => ({ default: { setTip: vi.fn() } }));
vi.mock('@/stores/walletStore', () => ({
  default: { state: {}, setUtxos: vi.fn(), setTransactions: vi.fn(), setBitcoinHistoryTruncated: vi.fn() },
  walletStore: {},
}));
vi.mock('@/services/websocket.service', () => ({
  default: { setBitcoinAddresses: vi.fn(), resubscribe: vi.fn(), getLastSyncedBlock: vi.fn(() => 900) },
}));
vi.mock('@/utils/debug', () => ({ debugLog: vi.fn() }));

function setup(chain = Blockchain.CARDANO, enterprise = false) {
  const rows = new Map([[600, { epoch: 600, amount: '1000000' }]]);
  let accountRow: Record<string, unknown> = { controlled_amount: '0' };
  const api = {
    getAccountRewards: vi.fn().mockResolvedValue([{ epoch: 630, amount: '2000000' }]),
    getAccountInfo: vi.fn().mockResolvedValue({ active: true, pool_id: 'pool1existing', drep_id: 'drep_always_abstain' }),
  };
  const wallet = {
    chain,
    stakeAddress: 'stake1test',
    api,
    isEnterpriseAddress: () => enterprise,
    setAccountInfo: vi.fn(async (account: Record<string, unknown>) => {
      accountRow = { ...accountRow, ...account };
      return accountRow;
    }),
    setLastSyncInfo: vi.fn().mockResolvedValue(undefined),
    setAccountRewards: vi.fn(async (rewards: Array<{ epoch: number; amount: string }>) => {
      rewards.forEach(reward => rows.set(reward.epoch, reward));
    }),
    getAccountInfo: vi.fn(async () => accountRow),
  };
  const service = new SyncService(wallet as unknown as WalletBg);
  vi.spyOn(service, 'healMissingTxCbor').mockResolvedValue();
  const push = (epoch = 632, rewardsSum = '3000000') => service.setSync({
    type: 'SYNC',
    block: { epoch, height: 100, hash: 'tip' },
    account: { controlled_amount: '10000000', rewards_sum: rewardsSum },
  });
  return { service, wallet, api, rows, push };
}

async function flushRefresh() {
  // Refresh runs independently of block processing; settle its promises.
  await vi.advanceTimersByTimeAsync(0);
}

describe('reward history during WebSocket sync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-07T12:00:00Z'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('repairs 30-epoch-old history on first sync without transactions or a balance change', async () => {
    const { rows, push, api } = setup();
    await push();
    await flushRefresh();
    expect([...rows.keys()]).toEqual([600, 630]);
    await push();
    vi.advanceTimersByTime(60_000);
    await push();
    expect(api.getAccountRewards).toHaveBeenCalledTimes(1);
  });

  it('refreshes on epoch and reward-sum changes, including keep-alives with no account', async () => {
    const { push, service, api } = setup();
    await push();
    await flushRefresh();
    vi.advanceTimersByTime(60_000);
    await service.setSync({ type: 'SYNC', block: { epoch: 633, height: 101 } });
    await flushRefresh();
    vi.advanceTimersByTime(60_000);
    await push(633, '4000000');
    await flushRefresh();
    expect(api.getAccountRewards).toHaveBeenCalledTimes(3);
  });

  it('checks again within the same epoch for delayed provider indexing', async () => {
    const { push, api } = setup();
    await push();
    await flushRefresh();
    vi.advanceTimersByTime(3_600_000);
    await push();
    await flushRefresh();
    expect(api.getAccountRewards).toHaveBeenCalledTimes(2);
  });

  it('coalesces overlapping requests and does not block tip processing', async () => {
    const { push, api, wallet } = setup();
    let resolve!: (rows: unknown[]) => void;
    api.getAccountRewards.mockReturnValue(new Promise(r => { resolve = r; }));
    await push();
    vi.advanceTimersByTime(3_600_000);
    await push();
    expect(wallet.setLastSyncInfo).toHaveBeenCalledTimes(2);
    expect(api.getAccountRewards).toHaveBeenCalledTimes(1);
    resolve([]);
    await flushRefresh();
  });

  it.each(['fetch', 'save'])('retries a failed %s without changing the existing history', async (failure) => {
    const { push, api, wallet, rows } = setup();
    if (failure === 'fetch') api.getAccountRewards.mockRejectedValueOnce(new Error('offline'));
    else wallet.setAccountRewards.mockRejectedValueOnce(new Error('database unavailable'));
    await push();
    await flushRefresh();
    expect([...rows.keys()]).toEqual([600]);
    await push();
    expect(api.getAccountRewards).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    await push();
    await flushRefresh();
    expect([...rows.keys()]).toEqual([600, 630]);
    expect(api.getAccountRewards).toHaveBeenCalledTimes(2);
  });

  it('waits for reward writes before recording a successful refresh', async () => {
    const { push, api, wallet } = setup();
    let save!: () => void;
    wallet.setAccountRewards.mockReturnValueOnce(new Promise<void>(resolve => { save = resolve; }));
    await push();
    await flushRefresh();
    vi.advanceTimersByTime(3_600_000);
    await push();
    expect(api.getAccountRewards).toHaveBeenCalledTimes(1);
    save();
    await flushRefresh();
    await push();
    expect(api.getAccountRewards).toHaveBeenCalledTimes(1);
  });

  it.each([Blockchain.BITCOIN, Blockchain.MIDNIGHT])('skips non-staking chain %s', async (chain) => {
    const { push, api } = setup(chain);
    await push();
    expect(api.getAccountRewards).not.toHaveBeenCalled();
  });

  it('skips enterprise wallets', async () => {
    const { push, api } = setup(Blockchain.CARDANO, true);
    await push();
    expect(api.getAccountRewards).not.toHaveBeenCalled();
  });
});

describe('stake account recovery and preflight', () => {
  afterEach(() => vi.restoreAllMocks());

  it('repairs a balance-only push with authoritative registration, pool and DRep state', async () => {
    const { push, api, wallet } = setup();
    await push();
    await Promise.resolve();
    expect(api.getAccountInfo).toHaveBeenCalledWith('stake1test', true);
    expect(await wallet.getAccountInfo()).toMatchObject({
      controlled_amount: '10000000', active: true, pool_id: 'pool1existing', drep_id: 'drep_always_abstain',
    });
  });

  it('preserves the UTxO balance when the stake lookup reports an unregistered key', async () => {
    const { service, api, wallet } = setup();
    await wallet.setAccountInfo({ controlled_amount: '20000000' });
    api.getAccountInfo.mockResolvedValue({ active: false, pool_id: null, drep_id: null });
    expect(await service.refreshStakeAccountInfo()).toMatchObject({ controlled_amount: '20000000', active: false });
  });

  it('rejects an incomplete lookup instead of using the cached balance as registration truth', async () => {
    const { service, api, wallet } = setup();
    api.getAccountInfo.mockResolvedValue({ controlled_amount: '20000000' });
    await expect(service.refreshStakeAccountInfo()).rejects.toThrow('staking.registrationUnavailable');
    expect(wallet.setAccountInfo).not.toHaveBeenCalled();
  });

  it('coalesces overlapping lookups, but retries after an outage', async () => {
    const { service, api } = setup();
    let reject!: (reason: Error) => void;
    api.getAccountInfo.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    const first = service.refreshStakeAccountInfo();
    const second = service.refreshStakeAccountInfo();
    const checks = [expect(first).rejects.toThrow('offline'), expect(second).rejects.toThrow('offline')];
    expect(api.getAccountInfo).toHaveBeenCalledTimes(1);
    reject(new Error('offline'));
    await Promise.all(checks);
    await service.refreshStakeAccountInfo();
    expect(api.getAccountInfo).toHaveBeenCalledTimes(2);
  });

  it('does not block tip processing while the repair request is pending', async () => {
    const { push, api, wallet } = setup();
    let resolve!: (value: unknown) => void;
    api.getAccountInfo.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    await push();
    await push();
    expect(wallet.setLastSyncInfo).toHaveBeenCalledTimes(2);
    expect(api.getAccountInfo).toHaveBeenCalledTimes(1);
    resolve({ active: true });
    await Promise.resolve();
  });

  it.each([true, false])('does not repair known active:%s without delegations every minute', async active => {
    vi.useFakeTimers();
    try {
      const { push, api } = setup();
      api.getAccountInfo.mockResolvedValue({ active, pool_id: null, drep_id: null });
      await push();
      await flushRefresh();
      vi.advanceTimersByTime(60_000);
      await push();
      await flushRefresh();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(3_540_000);
      await push();
      await flushRefresh();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a failed background repair after a minute', async () => {
    vi.useFakeTimers();
    try {
      const { push, api } = setup();
      api.getAccountInfo.mockRejectedValueOnce(new Error('offline'));
      await push();
      await flushRefresh();
      await push();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(60_000);
      await push();
      await flushRefresh();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('always refreshes for explicit transaction preflight, even after a successful background repair', async () => {
    vi.useFakeTimers();
    try {
      const { service, push, api } = setup();
      await push();
      await flushRefresh();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(1);
      await service.refreshStakeAccountInfo();
      await service.refreshStakeAccountInfo();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('stake account after a certificate transaction', () => {
  it('reads the account again once the submitted certificate is confirmed, so a new DRep shows', async () => {
    vi.useFakeTimers();
    try {
      const { service, wallet, push, api } = setup();
      const txRows = new Map<string, { id: string; pending: boolean }>([['tx1', { id: 'tx1', pending: true }]]);
      Object.assign(wallet, {
        getDb: async () => ({
          table: () => ({
            where: () => ({
              anyOf: (ids: string[]) => ({ toArray: async () => ids.map(id => txRows.get(id)) }),
            }),
          }),
        }),
      });
      // The first push runs the hourly background repair; later pushes leave it alone.
      await push();
      await flushRefresh();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(1);

      service.expectStakeAccountChange('tx1');
      await push();
      await flushRefresh();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(1); // still pending

      txRows.set('tx1', { id: 'tx1', pending: false });
      api.getAccountInfo.mockResolvedValue({ active: true, pool_id: 'pool1existing', drep_id: 'drep1new' });
      await push();
      await flushRefresh();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(2);
      expect(wallet.setAccountInfo).toHaveBeenLastCalledWith(expect.objectContaining({ drep_id: 'drep1new' }));

      // A read that fails (provider still lagging) is not counted: the next one still runs.
      api.getAccountInfo.mockRejectedValueOnce(new Error('offline'));
      vi.advanceTimersByTime(20_000);
      await push();
      await flushRefresh();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(3);

      vi.advanceTimersByTime(20_000);
      await push();
      await flushRefresh();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(4);

      vi.advanceTimersByTime(20_000);
      await push();
      await flushRefresh();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(4); // done with tx1
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts no second attempt while a slow read for the same confirmation is still running', async () => {
    vi.useFakeTimers();
    try {
      const { service, wallet, push, api } = setup();
      Object.assign(wallet, {
        getDb: async () => ({
          table: () => ({
            where: () => ({ anyOf: (ids: string[]) => ({ toArray: async () => ids.map(id => ({ id, pending: false })) }) }),
          }),
        }),
      });
      await push();
      await flushRefresh();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(1);

      service.expectStakeAccountChange('tx1');
      let finish: (value: unknown) => void = () => {};
      api.getAccountInfo.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      await push();
      await flushRefresh();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(2);

      // Past the 15 s gap, the slow read still running: no second attempt.
      vi.advanceTimersByTime(20_000);
      await push();
      await flushRefresh();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(2);

      finish({ active: true, pool_id: 'pool1existing', drep_id: 'drep1new' });
      await flushRefresh();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(2); // the later push did not queue a read behind it
      // That read counted once: one more is still owed.
      vi.advanceTimersByTime(20_000);
      await push();
      await flushRefresh();
      expect(api.getAccountInfo).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('expects nothing for an enterprise address, which has no stake account', () => {
    const { service } = setup(Blockchain.CARDANO, true);
    service.expectStakeAccountChange('tx1');
    expect((service as unknown as { stakeAccountExpectations: { size: number } }).stakeAccountExpectations.size).toBe(0);
  });
});

describe('Bitcoin UTxOs from Gero Sync', () => {
  it('carry the chain and index of the wallet address they sit at, so signing uses its key', async () => {
    const wallet = {
      chain: Blockchain.BITCOIN,
      deriveBitcoinAddressSet: () => ({ derivationMap: { 'tb1q-change-2': { addressType: 'segwit', chain: 1, index: 2 } } }),
      getBitcoinWatchDepth: () => ({ 0: 20, 1: 20 }),
      growBitcoinWatchDepth: vi.fn().mockResolvedValue(false),
    };
    const service = new SyncService(wallet as unknown as WalletBg);

    await service.applyBitcoinSync({
      type: 'SYNC',
      utxos: [
        { txid: 'aa', vout: 0, value: 1000, address: 'tb1q-change-2' },
        { txid: 'bb', vout: 1, value: 500, address: 'tb1q-not-watched' },
      ],
    } as unknown as WsSyncMessage);

    const [utxos] = vi.mocked(WalletStore.setUtxos).mock.calls[0];
    expect(utxos).toMatchObject([{ txHash: 'aa', derivationChain: 1, derivationIndex: 2 }, { txHash: 'bb' }]);
    expect(utxos[1]).not.toHaveProperty('derivationChain');
  });
});

describe('Bitcoin cursor from Gero Sync', () => {
  function btcWallet(syncRow: Record<string, unknown> | null) {
    const put = vi.fn().mockResolvedValue(undefined);
    const wallet = {
      chain: Blockchain.BITCOIN,
      deriveBitcoinAddressSet: () => ({ derivationMap: {} }),
      getBitcoinWatchDepth: () => ({ 0: 20, 1: 20 }),
      growBitcoinWatchDepth: vi.fn().mockResolvedValue(false),
      getLastSyncInfo: vi.fn().mockResolvedValue(syncRow),
      getDb: vi.fn().mockResolvedValue({ table: () => ({ put }) }),
    };
    return { service: new SyncService(wallet as unknown as WalletBg), put };
  }

  afterEach(() => {
    (walletStoreState as { transactions?: unknown[] }).transactions = undefined;
  });

  it('a catch-up batch moves neither the display tip nor the checkpoint', async () => {
    const NetworkStore = (await import('@/stores/networkStore')).default;
    vi.mocked(NetworkStore.setTip).mockClear();
    const { service, put } = btcWallet({ id: 1, height: 0 });
    vi.spyOn(WalletStore, 'setTransactions').mockImplementation(() => {});
    await service.applyBitcoinSync({
      type: 'SYNC',
      block: { height: 120, hash: '00old', time: 1 },
      transactions: [],
      catch_up_total: 3,
      catch_up_sent: 1,
    } as unknown as WsSyncMessage);
    expect(NetworkStore.setTip).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it('a live SYNC moves both', async () => {
    const NetworkStore = (await import('@/stores/networkStore')).default;
    vi.mocked(NetworkStore.setTip).mockClear();
    const { service, put } = btcWallet({ id: 1, height: 800 });
    await service.applyBitcoinSync({
      type: 'SYNC',
      block: { height: 900, hash: '00tip', time: 1 },
      catch_up_total: null,
    } as unknown as WsSyncMessage);
    expect(NetworkStore.setTip).toHaveBeenCalledWith(expect.objectContaining({ height: 900 }));
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ height: 900, hash: '00tip' }));
  });

  it('resets a checkpoint that claims history the empty store does not hold', async () => {
    const { service, put } = btcWallet({ id: 1, height: 850, hash: '00h' });
    (walletStoreState as { transactions?: unknown[] }).transactions = [];
    await expect(service.resetStaleBitcoinCheckpoint()).resolves.toBe(0);
    expect(put).toHaveBeenCalledWith({ id: 1, height: 0, hash: '' });
  });

  it('resumes from the checkpoint while the store holds the history', async () => {
    const { service, put } = btcWallet({ id: 1, height: 850, hash: '00h' });
    (walletStoreState as { transactions?: unknown[] }).transactions = [{ id: 'a' }];
    await expect(service.resetStaleBitcoinCheckpoint()).resolves.toBe(850);
    expect(put).not.toHaveBeenCalled();
  });
});

describe('Bitcoin history ceiling and watched set growth', () => {
  function grower(grows: boolean) {
    let depth = { 0: 20, 1: 20 };
    const addressesAt = () => Array.from({ length: depth[0] }, (_, i) => `recv${i}`);
    const wallet = {
      chain: Blockchain.BITCOIN,
      deriveBitcoinAddressSet: () => ({
        addresses: addressesAt(),
        derivationMap: Object.fromEntries(addressesAt().map((a, index) => [a, { addressType: 'segwit', chain: 0, index }])),
      }),
      getBitcoinWatchDepth: () => ({ ...depth }),
      growBitcoinWatchDepth: vi.fn(async (next: { 0: number; 1: number }) => {
        if (!grows) return false;
        depth = next;
        return true;
      }),
    };
    return { service: new SyncService(wallet as unknown as WalletBg), wallet };
  }

  beforeEach(async () => {
    const ws = (await import('@/services/websocket.service')).default as unknown as Record<string, ReturnType<typeof vi.fn>>;
    Object.values(ws).forEach((fn) => fn.mockClear());
    vi.mocked(WalletStore.setBitcoinHistoryTruncated).mockClear();
  });

  it('re-subscribes with the grown set when a coin sits near the end of it', async () => {
    const ws = (await import('@/services/websocket.service')).default as unknown as Record<string, ReturnType<typeof vi.fn>>;
    const { service, wallet } = grower(true);
    await service.applyBitcoinSync({ type: 'SYNC', utxos: [{ txid: 'aa', vout: 0, value: 1, address: 'recv17' }] } as unknown as WsSyncMessage);
    expect(wallet.growBitcoinWatchDepth).toHaveBeenCalledWith({ 0: 38, 1: 20 });
    expect(ws['setBitcoinAddresses']).toHaveBeenCalledWith(expect.arrayContaining(['recv37']));
    expect(ws['resubscribe']).toHaveBeenCalledWith(900);
  });

  it('does not grow mid catch-up, which a re-SUBSCRIBE would restart', async () => {
    const ws = (await import('@/services/websocket.service')).default as unknown as Record<string, ReturnType<typeof vi.fn>>;
    const { service, wallet } = grower(true);
    await service.applyBitcoinSync({
      type: 'SYNC', transactions: [], catch_up_total: 5, catch_up_sent: 1,
      utxos: [{ txid: 'aa', vout: 0, value: 1, address: 'recv17' }],
    } as unknown as WsSyncMessage);
    expect(wallet.growBitcoinWatchDepth).not.toHaveBeenCalled();
    expect(ws['resubscribe']).not.toHaveBeenCalled();
  });

  it('does not re-subscribe when nothing grew', async () => {
    const ws = (await import('@/services/websocket.service')).default as unknown as Record<string, ReturnType<typeof vi.fn>>;
    const { service } = grower(false);
    await service.applyBitcoinSync({ type: 'SYNC', utxos: [{ txid: 'aa', vout: 0, value: 1, address: 'recv1' }] } as unknown as WsSyncMessage);
    expect(ws['resubscribe']).not.toHaveBeenCalled();
  });

  it('flags a truncated history and clears it on the next full answer', async () => {
    const { service } = grower(false);
    await service.applyBitcoinSync({ type: 'SYNC', history_truncated: true } as unknown as WsSyncMessage);
    expect(WalletStore.setBitcoinHistoryTruncated).toHaveBeenLastCalledWith(true);
    await service.applyBitcoinSync({ type: 'SYNC', catch_up_total: null } as unknown as WsSyncMessage);
    expect(WalletStore.setBitcoinHistoryTruncated).toHaveBeenCalledTimes(1); // a live SYNC says nothing about older history
    await service.applyBitcoinSync({ type: 'SYNC', addresses: ['recv0'] } as unknown as WsSyncMessage);
    expect(WalletStore.setBitcoinHistoryTruncated).toHaveBeenLastCalledWith(false);
  });
});
