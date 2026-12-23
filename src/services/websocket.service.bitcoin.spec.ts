import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/midnightStore', () => ({ midnightStore: { chainIdentity: null, lastMidnightTxId: null } }));
vi.mock('@/services/crossDevice/proveProtocol', () => ({ PROVE_MESSAGE_TYPES: [] }));
vi.mock('@/utils/debug', () => ({ debugLog: () => undefined }));

/** A socket the test drives by hand. */
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeSocket[] = [];
  readyState = FakeSocket.OPEN;
  binaryType = '';
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = FakeSocket.CLOSED;
  }
  deliver(frame: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}
vi.stubGlobal('WebSocket', FakeSocket);

import { loadingState } from '@/stores/loading';
import webSocketService from './websocket.service';

const TIP = { hash: '00tip', height: 900, time: 1_700_000_000, slot: 0, epoch: 0, epoch_slot: 0 };

async function settle() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await vi.advanceTimersByTimeAsync(1);
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

function open(cursor = 0) {
  const onSync = vi.fn(async () => {});
  const onIncomplete = vi.fn();
  const onError = vi.fn();
  webSocketService.connect('BITCOIN', 'MAINNET', 'bc1qanchor', cursor, { onSync, onIncomplete, onError }, undefined, ['bc1qanchor', 'bc1qchange']);
  const ws = FakeSocket.instances[FakeSocket.instances.length - 1];
  ws.onopen?.();
  return { ws, onSync, onIncomplete, onError };
}

const sentOf = (ws: FakeSocket, type: string) => ws.sent.map(s => JSON.parse(s)).filter(m => m.type === type);

async function syncCheckCursor(ws: FakeSocket): Promise<unknown> {
  ws.sent = [];
  await vi.advanceTimersByTimeAsync(60_000);
  return sentOf(ws, 'SYNC_CHECK').at(-1)?.lastSyncedBlock;
}

describe('Bitcoin over gero-sync (contract v1)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.instances = [];
    loadingState.syncPending = false;
    loadingState.loadingTxs = false;
  });

  afterEach(() => {
    webSocketService.close();
    vi.useRealTimers();
  });

  it('subscribes and checks with the camelCase cursor', async () => {
    const { ws } = open(0);
    const [subscribe] = sentOf(ws, 'SUBSCRIBE');
    expect(subscribe).toMatchObject({ chain: 'BITCOIN', lastSyncedBlock: 0, addresses: ['bc1qanchor', 'bc1qchange'] });
    expect(subscribe).not.toHaveProperty('last_synced_block');
    expect(await syncCheckCursor(ws)).toBe(0);
    expect(sentOf(ws, 'SYNC_CHECK').at(-1)).not.toHaveProperty('last_synced_block');
  });

  it('checks at once when asked, but not while the checks are paused', () => {
    const { ws } = open(5);
    ws.sent = [];
    webSocketService.checkNow();
    expect(sentOf(ws, 'SYNC_CHECK')).toEqual([{ type: 'SYNC_CHECK', chain: 'BITCOIN', address: 'bc1qanchor', lastSyncedBlock: 5 }]);
    webSocketService.pauseSyncCheck();
    webSocketService.checkNow();
    expect(sentOf(ws, 'SYNC_CHECK')).toHaveLength(1);
  });

  it('adds the silent payment scan and found addresses to the SUBSCRIBE, and drops the key on close', async () => {
    const silentPayments = { scan_key: 'aa'.repeat(32), spend_pub_key: '02' + 'bb'.repeat(32), birthday: 870_000, scanned_to: 870_100 };
    const onSilentPaymentOutputs = vi.fn();
    webSocketService.connect('BITCOIN', 'MAINNET', 'bc1qanchor', 0, { onSync: async () => {}, onSilentPaymentOutputs }, undefined,
      ['bc1qanchor'], undefined, undefined, { extraAddresses: ['bc1pfound', 'bc1qanchor'], silentPayments });
    const ws = FakeSocket.instances[FakeSocket.instances.length - 1];
    ws.onopen?.();
    const [subscribe] = sentOf(ws, 'SUBSCRIBE');
    expect(subscribe).toMatchObject({ addresses: ['bc1qanchor', 'bc1pfound'], silent_payments: silentPayments });

    ws.deliver({ type: 'SP_OUTPUTS', outputs: [], scanned_to: { height: 870_200 } });
    await settle();
    expect(onSilentPaymentOutputs).toHaveBeenCalledWith(expect.objectContaining({ type: 'SP_OUTPUTS' }));

    webSocketService.setSilentPayments(null);
    ws.sent = [];
    webSocketService.resubscribe(0);
    expect(sentOf(ws, 'SUBSCRIBE')[0]).not.toHaveProperty('silent_payments');
  });

  it('sends no silent payment field when receiving is off', async () => {
    const { ws } = open(0);
    expect(sentOf(ws, 'SUBSCRIBE')[0]).not.toHaveProperty('silent_payments');
  });

  it('applies every live SYNC, even at a tip whose hash it has seen (a mempool payment)', async () => {
    const { ws, onSync } = open(800);
    ws.deliver({ type: 'SYNC', chain: 'BITCOIN', block: TIP, transactions: [], utxos: [], catch_up_total: null });
    ws.deliver({ type: 'SYNC', chain: 'BITCOIN', block: TIP, transactions: [{ txid: 'mempool1' }], utxos: [{ txid: 'mempool1' }], catch_up_total: null });
    await settle();
    expect(onSync).toHaveBeenCalledTimes(2);
  });

  it('takes the cursor from tip-stamped frames only, never from a catch-up batch', async () => {
    const { ws, onSync } = open(0);
    ws.deliver({ type: 'SYNC', block: { hash: '00old', height: 120 }, transactions: [{ txid: 'a' }], catch_up_total: 2, catch_up_sent: 1 });
    ws.deliver({ type: 'SYNC', block: { hash: '00old', height: 120 }, transactions: [{ txid: 'b' }], catch_up_total: 2, catch_up_sent: 2 });
    await settle();
    expect(onSync).toHaveBeenCalledTimes(2); // same block hash: still both batches
    expect(await syncCheckCursor(ws)).toBe(0);

    ws.deliver({ type: 'CATCH_UP_COMPLETE', totalTransactions: 2, block: TIP, utxos: [], addresses: ['bc1qanchor'], account: {} });
    await settle();
    expect(await syncCheckCursor(ws)).toBe(900);
  });

  it('marks the combined CATCH_UP_COMPLETE payload as the tip, not its last batch', async () => {
    const { ws, onSync } = open(0);
    const done = webSocketService.waitForSync();
    ws.deliver({ type: 'SYNC', block: { hash: '00old', height: 120 }, transactions: [{ txid: 'a' }], catch_up_total: 1, catch_up_sent: 1 });
    ws.deliver({ type: 'CATCH_UP_COMPLETE', totalTransactions: 1, block: TIP, utxos: [], addresses: ['bc1qanchor'], account: {}, history_truncated: true });
    await done;
    const combined = (onSync.mock.calls as unknown as Array<[Record<string, unknown>]>).at(-1)?.[0];
    expect(combined).toMatchObject({ type: 'SYNC', block: TIP, catch_up_total: null, history_truncated: true });
    expect(combined?.['transactions']).toEqual([{ txid: 'a' }]);
  });

  it('moves the cursor only once a live SYNC was applied', async () => {
    const { ws, onSync } = open(800);
    onSync.mockRejectedValueOnce(new Error('apply failed'));
    ws.deliver({ type: 'SYNC', block: TIP, transactions: [], utxos: [], catch_up_total: null });
    await settle();
    expect(await syncCheckCursor(ws)).toBe(800);

    ws.deliver({ type: 'SYNC', block: TIP, transactions: [], utxos: [], catch_up_total: null });
    await settle();
    expect(await syncCheckCursor(ws)).toBe(900);
  });

  it('BTC_INCOMPLETE applies nothing and leaves the SUBSCRIBE unanswered', async () => {
    const { ws, onSync, onIncomplete } = open(0);
    expect(loadingState.syncPending).toBe(true);
    ws.deliver({ type: 'BTC_INCOMPLETE', chain: 'BITCOIN', reason: 'read_failed', failed_addresses: 2 });
    await settle();
    expect(onSync).not.toHaveBeenCalled();
    expect(onIncomplete).toHaveBeenCalledTimes(1);
    expect(loadingState.syncPending).toBe(true);
  });

  it('BTC_INCOMPLETE drops a cut-short catch-up, which the server sends again from its first batch', async () => {
    const { ws, onSync } = open(0);
    const done = webSocketService.waitForSync();
    ws.deliver({ type: 'SYNC', block: { hash: '00old', height: 120 }, transactions: [{ txid: 'stale' }], catch_up_total: 2, catch_up_sent: 1 });
    ws.deliver({ type: 'BTC_INCOMPLETE', chain: 'BITCOIN', reason: 'read_failed', failed_addresses: 1 });
    ws.deliver({ type: 'SYNC', block: { hash: '00old', height: 120 }, transactions: [{ txid: 'a' }], catch_up_total: 1, catch_up_sent: 1 });
    ws.deliver({ type: 'CATCH_UP_COMPLETE', totalTransactions: 1, block: TIP, utxos: [], addresses: ['bc1qanchor'], account: {} });
    await done;
    const combined = (onSync.mock.calls as unknown as Array<[Record<string, unknown>]>).at(-1)?.[0];
    expect(combined?.['transactions']).toEqual([{ txid: 'a' }]);
  });

  it('ERROR releases the wait and reports the code', async () => {
    const { ws, onError } = open(0);
    const done = webSocketService.waitForSync();
    ws.deliver({ type: 'ERROR', code: 'TOO_MANY_ADDRESSES', message: 'more than 1000 addresses' });
    await done;
    await settle();
    expect(onError).toHaveBeenCalledWith('TOO_MANY_ADDRESSES');
    expect(loadingState.syncPending).toBe(false);
  });

  it('a ROLLBACK height lowers the cursor and never raises it', async () => {
    const { ws } = open(0);
    ws.deliver({ type: 'SYNC', block: TIP, transactions: [], utxos: [], addresses: ['bc1qanchor'], catch_up_total: null });
    await settle();
    webSocketService.lowerLastSyncedBlock(899);
    expect(await syncCheckCursor(ws)).toBe(899);
    webSocketService.lowerLastSyncedBlock(950);
    expect(await syncCheckCursor(ws)).toBe(899);
  });
});
