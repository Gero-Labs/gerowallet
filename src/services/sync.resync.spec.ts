import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import blockchainApi from '@/api/blockchain-api';
import webSocketService from '@/services/websocket.service';
import LoadingState from '@/stores/loading';

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));

import { WalletBg } from '@/chrome/walletBg';
import WalletStore from '@/stores/walletStore';
import { Blockchain, WalletType } from '@/models/types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- minimal stand-in for the chrome namespace
(globalThis as any).chrome = {
  alarms: {
    getAll: (cb: (alarms: unknown[]) => void) => cb([]),
    clear: vi.fn(),
    create: vi.fn(),
    onAlarm: { addListener: vi.fn(), removeListener: vi.fn(), hasListener: () => false },
  },
  storage: { local: { set: vi.fn(), get: vi.fn() } },
  runtime: {},
};

const XPUB = 'acct_xvk14hczmhwlqeadp0f3m7vzgda9suxdpl73hvwzk9jhmfm3kzv05hwhyxdd40a0hac6u39ws58ek3y0kkcvwx08ds6s80qhasqqgmtgyzcreur64';
const NETWORK = 'Preview';
let walletSeq = 0;

function bootWallet(): WalletBg {
  walletSeq += 1;
  const wallet = { id: 936_000 + walletSeq, name: `resync-${walletSeq}`, chain: Blockchain.CARDANO, network: NETWORK, publicKey: XPUB, type: WalletType.Normal };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test fixture stands in for the persisted Wallet record
  const bg = new WalletBg(wallet as any);
  bg.syncService.syncAssets = vi.fn().mockResolvedValue(undefined);
  WalletStore.setLoggedWallet({ id: wallet.id });
  return bg;
}

const tip = { height: 42, hash: 'tip', slot: 420, epoch: 1 };
const old = { id: 'a'.repeat(64), block_height: 40, utxo: { inputs: [], outputs: [] } };
const pending = { ...old, id: 'b'.repeat(64), pending: true };
const fresh = { ...old, id: 'c'.repeat(64), block_height: 42 };
const snapshot = { success: true, transactions: [fresh], block: tip };
let bg: WalletBg;

beforeEach(async () => {
  bg = bootWallet();
  vi.spyOn(webSocketService, 'isConnected').mockReturnValue(false);
  vi.spyOn(bg.api, 'getTip').mockResolvedValue(tip as Awaited<ReturnType<typeof bg.api.getTip>>);
  vi.spyOn(bg.api, 'getAccountTransactions').mockResolvedValue([{ tx_hash: fresh.id }]);
  vi.spyOn(bg.syncService, 'syncGenesis').mockResolvedValue(undefined);
  vi.spyOn(bg.syncService, 'setSync').mockResolvedValue(undefined);
  vi.spyOn(blockchainApi, 'syncRest').mockResolvedValue(snapshot);
  const db = await bg.getDb();
  await db.table('transactions').bulkPut([old, pending]);
  await db.table('sync').put({ id: 1, ...tip });
});

afterEach(() => vi.restoreAllMocks());

async function rows() {
  return (await bg.getDb()).table('transactions').toArray();
}

describe('Cardano history rebuild', () => {
  it('keeps the payment uncertain when a block advances the tip but the history write fails', async () => {
    const { proposalStoreDeps } = await import('@/chrome/agentBridge/proposalWiring');
    const { createProposals } = await import('@/chrome/agentBridge/proposals');
    const { proposalsKey, proposalLimitsKey } = await import('@/chrome/agentBridge/walletRecords');
    const { Cardano } = await import('@cardano-sdk/core');
    const { HexBlob } = await import('@cardano-sdk/util');
    const { memoryKv, WALLET } = await import('@/chrome/agentBridge/testKit');
    const kv = memoryKv();
    const now = Date.now();
    const wallet = { ...WALLET, networkId: 0, supported: true, password: true, passkey: false, syncing: false };
    const payment = {
      id: 'review', pairingId: 'p', walletId: wallet.id, walletKey: wallet.key, to: 'recipient',
      amount: '2000000', fee: '200000', txCbor: '', txId: fresh.id, signers: [], reviewId: 'r',
      validUntilSlot: 500, validUntilAt: now - 30 * 60000, createdAt: now - 50 * 60000,
      approvedAt: now - 49 * 60000, expiresAt: now - 40 * 60000, state: 'uncertain',
    };
    await kv.set(proposalsKey(wallet.id), [payment]);
    await kv.set(proposalLimitsKey(wallet.id), { perPayment: null, perDay: payment.amount, recipients: [] });
    const funds = vi.fn(() => null);
    const deps = proposalStoreDeps();
    const service = createProposals({
      ...deps, kv, now: () => now, wallet: () => wallet, flagOn: async () => true, funds,
      newId: vi.fn(), pairingNow: vi.fn(), sign: vi.fn(), submit: vi.fn(), notify: vi.fn(),
      routeOn: async () => false, presence: async () => 'active' as const, later: vi.fn(),
      phone: { available: () => false, shows: () => false, lacking: () => [], rule: async () => 'not_required' as const, origin: async () => null, request: vi.fn() },
    });
    const read = () => service.status({ id: 'p' }, wallet, { proposalId: payment.id });
    vi.mocked(bg.syncService.setSync).mockRestore();
    vi.spyOn(bg.syncService, 'healMissingTxCbor').mockResolvedValue(undefined);
    const write = vi.spyOn(bg, 'setAccountTransactions');
    const db = await bg.getDb();
    db.table('transactions').hook('creating', () => { throw new Error('write failed'); });
    // The reconnect batch includes the payment in block 42, with a later tip.
    await bg.syncService.setSync({ ...snapshot, block: { ...tip, height: 60, slot: 600 } });
    expect(write).toHaveBeenCalledOnce();
    await expect(write.mock.results[0].value).resolves.toBe(false);
    expect((await rows()).some(row => row.id === fresh.id)).toBe(false);
    expect(deps.confirmed(fresh.id)).toBe(false);
    expect.soft(deps.historyThrough()).toBeNull();
    expect.soft(await read()).toMatchObject({ result: { status: 'uncertain' } });
    const to = Cardano.Address.fromBytes(HexBlob('60' + '09'.repeat(28))).toBech32();
    const retry = await service.propose({ id: 'other', phone: false, balance: true }, wallet, { to, amount: payment.amount });
    expect.soft(retry).toMatchObject({ code: 'OWNER_LIMIT' });
    expect(funds).not.toHaveBeenCalled();
  });

  it('tells the history checkpoint what each frame stored, through the real sync', async () => {
    const { historyCheckpoint } = await import('@/services/historyCheckpoint');
    vi.mocked(bg.syncService.setSync).mockRestore();
    vi.spyOn(bg.syncService, 'healMissingTxCbor').mockResolvedValue(undefined);
    const through = () => historyCheckpoint.through(bg.id);
    historyCheckpoint.subscribed();
    // A block ahead of the answer is stored, and proves nothing yet.
    await bg.syncService.setSync({ success: true, transactions: [], block: { ...tip, height: 50, slot: 500 } });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(through()).toBeNull();
    // The answer names the subscription's addresses: complete through its block.
    await bg.syncService.setSync({ ...snapshot, addresses: [], block: { ...tip, height: 60, slot: 600 } });
    await vi.waitFor(() => expect(through()).toBe(600));
    expect((await rows()).some(row => row.id === fresh.id)).toBe(true);
    // The next block's transaction cannot be written: the tip moves on, the claim is gone.
    const db = await bg.getDb();
    db.table('transactions').hook('creating', () => { throw new Error('write failed'); });
    const lost = { ...fresh, id: 'd'.repeat(64), block_height: 61 };
    await bg.syncService.setSync({ success: true, transactions: [lost], block: { ...tip, height: 61, slot: 610 } });
    expect(through()).toBeNull();
    // A rebuild that committed the history itself closes the hole.
    await bg.syncService.setSync({ success: true, block: { ...tip, height: 70, slot: 700 } }, true);
    await vi.waitFor(() => expect(through()).toBe(700));
  });

  it('requests from genesis once even at the same tip and preserves pending sends', async () => {
    await Promise.all([bg.syncService.resync(), bg.syncService.resync()]);
    expect(blockchainApi.syncRest).toHaveBeenCalledTimes(1);
    expect(blockchainApi.syncRest).toHaveBeenCalledWith(expect.objectContaining({
      from: 0, to: tip, controlled_amount: '0',
    }));
    expect(await rows()).toEqual([pending, fresh]);
    expect(await bg.getLastSyncInfo()).toEqual({ id: 1, ...tip });
    expect(LoadingState.state.isRestoring).toBe(false);
  });

  it('leaves ordinary equal-tip sync alone', async () => {
    await bg.syncService.syncViaRest();
    expect(blockchainApi.syncRest).not.toHaveBeenCalled();
    expect(await rows()).toEqual([old, pending]);
  });

  it('accepts a confirmed empty history', async () => {
    vi.mocked(bg.api.getAccountTransactions).mockResolvedValue([]);
    vi.mocked(blockchainApi.syncRest).mockResolvedValue({ ...snapshot, transactions: [] });
    await bg.syncService.resync();
    expect(await rows()).toEqual([pending]);
  });

  // /sync2 sets `transactions` only when it has some (gero-backend SyncService), so a
  // wallet that never transacted answers with no list at all.
  it('accepts an empty history sent as no list, once the transaction list confirms it', async () => {
    vi.mocked(bg.api.getAccountTransactions).mockResolvedValue([]);
    vi.mocked(blockchainApi.syncRest).mockResolvedValue({ success: true, block: tip });
    await bg.syncService.resync();
    expect(await rows()).toEqual([pending]);
    expect(await bg.getLastSyncInfo()).toEqual({ id: 1, ...tip });
  });

  it.each([
    { success: false },
    { ...snapshot, transactions: undefined },
    { ...snapshot, transactions: null },
    { ...snapshot, transactions: 'none' },
    { ...snapshot, transactions: [{ id: fresh.id }] },
    { ...snapshot, transactions: [fresh, fresh] },
    { ...snapshot, block: { ...tip, height: 41 } },
    { ...snapshot, history_truncated: true },
    { ...snapshot, totalTransactions: 2 },
  ])('preserves history and the checkpoint on incomplete result %#', async result => {
    vi.mocked(blockchainApi.syncRest).mockResolvedValue(result);
    await expect(bg.syncService.resync()).rejects.toThrow();
    expect(await rows()).toEqual([old, pending]);
    expect(await bg.getLastSyncInfo()).toEqual({ id: 1, ...tip });
    expect(LoadingState.state.isRestoring).toBe(false);
  });

  it('rejects a silently incomplete CBOR batch', async () => {
    vi.mocked(bg.api.getAccountTransactions).mockResolvedValue([{ tx_hash: fresh.id }, { tx_hash: old.id }]);
    await expect(bg.syncService.resync()).rejects.toThrow();
    expect(await rows()).toEqual([old, pending]);
  });

  it('propagates network failure without clearing history', async () => {
    vi.mocked(blockchainApi.syncRest).mockRejectedValue(new Error('offline'));
    await expect(bg.syncService.resync()).rejects.toThrow('offline');
    expect(await rows()).toEqual([old, pending]);
    expect(LoadingState.state.isRestoring).toBe(false);
  });

  it.each(['wallet', 'socket', 'checkpoint'])('drops a stale response after a %s change', async change => {
    vi.mocked(blockchainApi.syncRest).mockImplementation(async () => {
      if (change === 'wallet') WalletStore.setLoggedWallet({ id: bg.id + 1 });
      if (change === 'socket') vi.mocked(webSocketService.isConnected).mockReturnValue(true);
      if (change === 'checkpoint') await bg.setLastSyncInfo({ ...tip, height: 43 } as Parameters<typeof bg.setLastSyncInfo>[0]);
      return snapshot;
    });
    await expect(bg.syncService.resync()).rejects.toThrow();
    expect(await rows()).toEqual([old, pending]);
    expect((await bg.getLastSyncInfo()).height).toBe(change === 'checkpoint' ? 43 : 42);
  });

  it('rolls back the clear and inserts if the checkpoint write fails', async () => {
    const db = await bg.getDb();
    db.table('sync').hook('updating', () => { throw new Error('write failed'); });
    await expect(bg.syncService.resync()).rejects.toThrow('write failed');
    expect(await rows()).toEqual([old, pending]);
    expect(await bg.getLastSyncInfo()).toEqual({ id: 1, ...tip });
  });
});
