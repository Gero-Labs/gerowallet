// The history back-fill a grown credential range owes (WalletBg.saveCredentialRange): a
// SUBSCRIBE from block 0 whose replay is held in memory and applied once, on its
// CATCH_UP_COMPLETE, while the cursor stays at the tip. Applying each catch-up batch as it
// came saved that batch's block, deep in history, as the cursor: a worker that died
// mid-replay resumed from there.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/midnightStore', () => ({ midnightStore: { chainIdentity: null, lastMidnightTxId: null } }));
vi.mock('@/services/crossDevice/proveProtocol', () => ({ PROVE_MESSAGE_TYPES: [] }));
vi.mock('@/utils/debug', () => ({ debugLog: () => undefined }));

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

import webSocketService from './websocket.service';

const block = (height: number) => ({ hash: `h${height}`, height, slot: height, epoch: 1, epoch_slot: 1, time: height });
const TIP = 1000;

function open(chain = 'CARDANO') {
  const onSync = vi.fn(async (_data: Record<string, unknown>, _current?: () => boolean) => {});
  webSocketService.connect(chain, 'MAINNET', 'stake1test', TIP, { onSync }, [], undefined, undefined, ['addr_p1']);
  const ws = FakeSocket.instances[FakeSocket.instances.length - 1];
  ws.onopen?.();
  return { ws, onSync };
}

const sent = (ws: FakeSocket) => ws.sent.map((s) => JSON.parse(s));
const subscribes = (ws: FakeSocket) => sent(ws).filter((m) => m.type === 'SUBSCRIBE');

async function settle() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await vi.advanceTimersByTimeAsync(1);
}

describe('history back-fill', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.instances = [];
  });

  afterEach(() => {
    webSocketService.close();
    vi.useRealTimers();
  });

  it('asks from block 0 with the current set, but keeps checking from the tip', async () => {
    const { ws } = open();
    expect(webSocketService.backfillHistory()).toBe(true);

    expect(subscribes(ws).at(-1)).toMatchObject({ lastSyncedBlock: 0, programmableAddresses: ['addr_p1'] });
    await vi.advanceTimersByTimeAsync(25_000);
    expect(sent(ws).filter((m) => m.type === 'SYNC_CHECK').at(-1)).toMatchObject({ lastSyncedBlock: TIP });
  });

  it('holds the replay and applies it once, marked as the back-fill, with the tip as its block', async () => {
    const { ws, onSync } = open();
    webSocketService.backfillHistory();

    ws.deliver({ type: 'SYNC', transactions: [{ id: 'a' }], block: block(300), catch_up_total: 2, catch_up_sent: 1 });
    ws.deliver({ type: 'SYNC', transactions: [{ id: 'b' }], block: block(700), catch_up_total: 2, catch_up_sent: 2 });
    // A keep-alive answered with the tip while the replay is held: its block must not
    // become the cursor before the held transactions are stored.
    ws.deliver({ type: 'SYNC_CHECK_OK', block: block(TIP + 1) });
    await settle();
    expect(onSync).not.toHaveBeenCalled();
    expect(webSocketService.getLastSyncedBlock()).toBe(TIP);

    ws.deliver({ type: 'CATCH_UP_COMPLETE', totalTransactions: 2, block: block(TIP + 2), addresses: ['addr1'], utxos: [] });
    await settle();
    expect(onSync).toHaveBeenCalledTimes(1);
    expect(onSync.mock.calls[0][0]).toMatchObject({
      type: 'SYNC',
      historyBackfill: true,
      transactions: [{ id: 'a' }, { id: 'b' }],
      block: block(TIP + 2),
      addresses: ['addr1'],
    });
    expect(webSocketService.getLastSyncedBlock()).toBe(TIP + 2);

    // Over: realtime blocks and keep-alives are applied as they come again.
    ws.deliver({ type: 'SYNC', transactions: [{ id: 'c' }], block: block(TIP + 3) });
    ws.deliver({ type: 'SYNC_CHECK_OK', block: block(TIP + 3) });
    await settle();
    expect(onSync).toHaveBeenCalledTimes(3);
  });

  it('ends on an empty answer too, applying what it held', async () => {
    const { ws, onSync } = open();
    webSocketService.backfillHistory();
    ws.deliver({ type: 'SYNC', transactions: [{ id: 'live' }], block: block(TIP + 1) });
    ws.deliver({ type: 'SYNC_CHECK_OK', block: block(TIP + 1), addresses: ['addr1'], utxos: [] });
    await settle();

    expect(onSync).toHaveBeenCalledTimes(1);
    expect(onSync.mock.calls[0][0]).toMatchObject({ historyBackfill: true, transactions: [{ id: 'live' }], addresses: ['addr1'] });
  });

  it('drops a replay cut short and resubscribes from the tip', async () => {
    const { ws, onSync } = open();
    webSocketService.backfillHistory();
    ws.deliver({ type: 'SYNC', transactions: [{ id: 'a' }], block: block(300), catch_up_total: 2, catch_up_sent: 1 });
    ws.readyState = FakeSocket.CLOSED;
    ws.onclose?.({ code: 1001, reason: '' });

    await vi.advanceTimersByTimeAsync(3_000);
    const next = FakeSocket.instances[FakeSocket.instances.length - 1];
    expect(next).not.toBe(ws);
    next.onopen?.();
    expect(subscribes(next).at(-1)).toMatchObject({ lastSyncedBlock: TIP });

    // Not held any more: the reconnect's gap and realtime blocks apply as they come.
    next.deliver({ type: 'SYNC', transactions: [{ id: 'live' }], block: block(TIP + 1) });
    await settle();
    expect(onSync).toHaveBeenCalledTimes(1);
    expect(onSync.mock.calls[0][0]).not.toHaveProperty('historyBackfill');
  });

  it('gives up on a replay that never answers and asks for the gap from the tip', async () => {
    const { ws, onSync } = open();
    webSocketService.backfillHistory();
    ws.deliver({ type: 'SYNC', transactions: [{ id: 'live' }], block: block(TIP + 1) });
    // An answer without a block cannot be taken as the cursor: it does not end the back-fill.
    ws.deliver({ type: 'SYNC_CHECK_OK', addresses: ['addr1'], utxos: [] });
    await settle();
    expect(onSync).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(300_000);
    expect(subscribes(ws).map((s) => s.lastSyncedBlock)).toEqual([TIP, 0, TIP]);
    ws.deliver({ type: 'SYNC', transactions: [{ id: 'live' }], block: block(TIP + 1) });
    await settle();
    expect(onSync).toHaveBeenCalledTimes(1);
    expect(onSync.mock.calls[0][0]).not.toHaveProperty('historyBackfill');
  });

  it('gives way to a manual rebuild, which runs as before', async () => {
    const { ws, onSync } = open();
    webSocketService.backfillHistory();
    ws.deliver({ type: 'SYNC', transactions: [{ id: 'held' }], block: block(300), catch_up_total: 2, catch_up_sent: 1 });

    const rebuilt = webSocketService.rebuildCardanoHistory();
    expect(subscribes(ws).at(-1)).toMatchObject({ lastSyncedBlock: 0 });
    ws.deliver({ type: 'SYNC', transactions: [{ id: 'all' }], block: block(300), catch_up_total: 1, catch_up_sent: 1 });
    ws.deliver({ type: 'CATCH_UP_COMPLETE', totalTransactions: 1, block: block(TIP + 1), addresses: ['addr1'], utxos: [] });
    await settle();
    await rebuilt;

    expect(onSync).toHaveBeenCalledTimes(1);
    expect(onSync.mock.calls[0][0]).toMatchObject({ transactions: [{ id: 'all' }] });
    expect(onSync.mock.calls[0][0]).not.toHaveProperty('historyBackfill');
    expect(onSync.mock.calls[0][1]).toEqual(expect.any(Function));

    // Nothing of the back-fill is left behind: a keep-alive is applied again.
    ws.deliver({ type: 'SYNC_CHECK_OK', block: block(TIP + 2) });
    await settle();
    expect(onSync).toHaveBeenCalledTimes(2);
  });

  it('is not started while a rebuild runs, twice, unconnected or off Cardano', () => {
    const { ws } = open();
    void webSocketService.rebuildCardanoHistory().catch(() => undefined);
    expect(webSocketService.backfillHistory()).toBe(false);
    webSocketService.close();

    open();
    expect(webSocketService.backfillHistory()).toBe(true);
    expect(webSocketService.backfillHistory()).toBe(false);

    open('BITCOIN');
    expect(webSocketService.backfillHistory()).toBe(false);

    const unconnected = open();
    unconnected.ws.readyState = FakeSocket.CLOSED;
    expect(webSocketService.backfillHistory()).toBe(false);
    expect(ws).toBeDefined();
  });

  it('tells whether a set differs from the one the socket subscribed with', () => {
    open();
    expect(webSocketService.subscriptionDiffers([], ['addr_p1'])).toBe(false);
    expect(webSocketService.subscriptionDiffers([], ['addr_p1', 'addr_p2'])).toBe(true);
    expect(webSocketService.subscriptionDiffers(['cred'], ['addr_p1'])).toBe(true);
  });
});
