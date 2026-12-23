// src/chrome/credentialRangePersistence.spec.ts
//
// A wallet whose used addresses reach past the starting credential range (20 keys per
// chain). gero-sync names those addresses in its answer to every SUBSCRIBE, and the wallet
// grows its range to cover them. The range used to live in worker memory only, so every
// service-worker start began at 20 again, saw the same addresses, grew again and
// re-subscribed from block 0: a full history read on the server, about every two minutes,
// for as long as the worker kept being restarted (gero-sync OOM, 2026-12-20).
//
// Drives a real WalletBg against a real Dexie (fake-indexeddb), the real SyncService and the
// real websocket.service over a socket the test controls. A "worker start" is what
// walletManager.login does for a Cardano wallet: a fresh WalletBg for the same wallet record,
// loadCredentialRange(), then connect() with the stored cursor, subscriptionCredentials() and
// programmableSubscriptionAddresses().
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));
vi.mock('@/api/cip113-registry-api', () => ({ fetchAllPolicyAssets: vi.fn(async () => []) }));
vi.mock('@/services/crossDevice/proveProtocol', () => ({ PROVE_MESSAGE_TYPES: [] }));

/** A socket the test drives by hand: open, deliver frames, drop. */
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
  /** The worker went away under it (Chrome's 1001 "going away"). */
  drop() {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code: 1001, reason: '' });
  }
}
vi.stubGlobal('WebSocket', FakeSocket);

import { WalletBg, PROGRAMMABLE_SUBSCRIPTION_ADDRESS_CAP } from './walletBg';
import { trustingProofGate } from '@/chrome/utxoProofGate.testing';
import WalletStore from '@/stores/walletStore';
import webSocketService, { type WsSyncMessage } from '@/services/websocket.service';
import { getAddress, getRewardAddress } from './serialization';
import { Blockchain } from '@/models/types';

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

// A real CIP-1852 account xpub, so key derivation behaves as it does for a user's wallet.
const XPUB = 'acct_xvk14hczmhwlqeadp0f3m7vzgda9suxdpl73hvwzk9jhmfm3kzv05hwhyxdd40a0hac6u39ws58ek3y0kkcvwx08ds6s80qhasqqgmtgyzcreur64';
// Preview: CIP-113 is live there, so the SUBSCRIBE sends no credentials and names the
// payment-key-owned programmable addresses instead, as on mainnet.
const NETWORK = 'Preview';
const STAKE = getRewardAddress(XPUB, Blockchain.CARDANO, NETWORK).toBech32();
/** A used address far past the starting range (external key #100). */
const FAR = getAddress(XPUB, Blockchain.CARDANO, NETWORK, 100).toBech32();
const NEAR = getAddress(XPUB, Blockchain.CARDANO, NETWORK, 0).toBech32();

const MINUTE = 60_000;
const block = (height: number) => ({ hash: `h${height}`, height, slot: height * 20, epoch: 900, epoch_slot: 1, time: 1_700_000_000 + height });

let walletSeq = 0;
let walletId = 0;

/** The wallet record a worker start builds its WalletBg from. */
function walletRecord() {
  return { id: walletId, name: `range-${walletId}`, chain: Blockchain.CARDANO, network: NETWORK, publicKey: XPUB };
}

function bootWallet(): WalletBg {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test fixture stands in for the persisted Wallet record
  const bg = new WalletBg(walletRecord() as any);
  bg.syncService.syncAssets = vi.fn().mockResolvedValue(undefined);
  bg.utxoProofGate = trustingProofGate();
  // Network reads the SUBSCRIBE path starts on the side; none of them is under test.
  const service = bg.syncService as unknown as Record<string, unknown>;
  service['refreshAccountRewards'] = vi.fn(async () => undefined);
  service['repairStakeAccountInfo'] = vi.fn();
  service['healMissingTxCbor'] = vi.fn(async () => undefined);
  return bg;
}

/** What walletManager.login does for a Cardano wallet, up to the SUBSCRIBE. */
async function startWorker() {
  const bg = bootWallet();
  await bg.loadCredentialRange();
  const cursor = (await bg.getLastSyncInfo())?.height || 0;
  webSocketService.connect('CARDANO', NETWORK, STAKE, cursor, {
    onSync: (data: WsSyncMessage) => bg.syncService.setSync(data),
  }, bg.subscriptionCredentials(), undefined, undefined, bg.programmableSubscriptionAddresses());
  const ws = FakeSocket.instances[FakeSocket.instances.length - 1];
  ws.onopen?.();
  return { bg, ws };
}

type Subscribe = { lastSyncedBlock: number; credentials: string[] | null; programmableAddresses?: string[] };
const subscribes = (ws: FakeSocket): Subscribe[] =>
  ws.sent.map((s) => JSON.parse(s)).filter((m) => m.type === 'SUBSCRIBE');

/** gero-sync's answer to a SUBSCRIBE whose cursor is already at the tip ("sending UTxOs only"). */
const alreadySynced = (height: number, addresses = [NEAR, FAR]) =>
  ({ type: 'SYNC_CHECK_OK', block: block(height), addresses, utxos: [], account: null });

/** Lets the handler chain of every delivered frame commit (Dexie runs on macrotasks). */
const settle = () => new Promise((r) => setTimeout(r, 30));

/** The SUBSCRIBE answer sends a cheap re-SUBSCRIBE with the grown set, and its answer the back-fill. */
async function growAndStartBackfill(ws: FakeSocket, tip: number) {
  ws.deliver(alreadySynced(tip));
  await vi.waitFor(() => expect(subscribes(ws)).toHaveLength(2));
  ws.deliver(alreadySynced(tip));
  await vi.waitFor(() => expect(subscribes(ws)).toHaveLength(3));
}

describe('credential range across service-worker starts', () => {
  beforeEach(async () => {
    walletSeq += 1;
    walletId = 940_000 + walletSeq;
    FakeSocket.instances = [];
    WalletStore.clearForWalletSwitch();
    vi.setSystemTime(new Date('2026-12-21T00:00:00Z'));
    // The cursor a previous session left: the wallet is at the tip.
    await (await bootWallet().getDb()).table('sync').put({ id: 1, ...block(1000) });
  });

  afterEach(async () => {
    webSocketService.close();
    vi.useRealTimers();
    await settle();
  });

  it('grows once, straight to a range covering the highest key gero-sync reported', () => {
    const bg = bootWallet();

    expect(bg.expandCredentialsIfNeeded([FAR])).not.toBeNull();
    // Covered now: the same answer on the next SUBSCRIBE grows nothing.
    expect(bg.expandCredentialsIfNeeded([FAR])).toBeNull();
    expect(bg.programmableSubscriptionAddresses()).toHaveLength(PROGRAMMABLE_SUBSCRIPTION_ADDRESS_CAP);
  });

  // (a) The range and the owed back-fill are the wallet's, not the worker's.
  it('keeps the grown range and the owed back-fill across a restart', async () => {
    const first = bootWallet();
    first.expandCredentialsIfNeeded([FAR]);
    await first.saveCredentialRange(true);

    const restarted = bootWallet();
    expect(restarted.programmableSubscriptionAddresses()).toHaveLength(40); // nothing loaded yet
    await restarted.loadCredentialRange();

    expect(restarted.expandCredentialsIfNeeded([FAR])).toBeNull();
    expect(restarted.programmableSubscriptionAddresses()).toEqual(first.programmableSubscriptionAddresses());
    expect(restarted.historyBackfillDue()).toBe(true);
  });

  it('does not commit a grown range alone when the back-fill marker cannot be written', async () => {
    const first = bootWallet();
    first.expandCredentialsIfNeeded([FAR]);
    const config = (await first.getDb()).table('config');
    const failMarker = (_key: unknown, row: { key: string }) => {
      if (row.key === 'cardanoHistoryBackfill') throw new Error('Interrupted marker write');
    };
    config.hook('creating', failMarker);
    try {
      await first.saveCredentialRange(true);
    } finally {
      config.hook('creating').unsubscribe(failMarker);
    }
    expect(first.historyBackfillDue()).toBe(true);
    const restarted = bootWallet();
    await restarted.loadCredentialRange();
    expect(restarted.expandCredentialsIfNeeded([FAR])).not.toBeNull();
  });

  it('retries a back-fill after a failed transaction write, including after a restart', async () => {
    const first = bootWallet();
    first.expandCredentialsIfNeeded([FAR]);
    await first.saveCredentialRange(true);
    await first.noteHistoryBackfillStarted();
    const transactions = (await first.getDb()).table('transactions');
    const failWrite = vi.fn(() => { throw new Error('Interrupted history write'); });
    transactions.hook('creating', failWrite);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await first.syncService.setSync({
        type: 'SYNC', historyBackfill: true, block: block(1001),
        transactions: [{ id: 'tx1', utxo: { inputs: [], outputs: [] } }],
      });
    } finally {
      transactions.hook('creating').unsubscribe(failWrite);
      log.mockRestore();
    }
    expect(failWrite).toHaveBeenCalled();
    const restarted = bootWallet();
    await restarted.loadCredentialRange();
    expect(restarted.historyBackfillDue()).toBe(false);
    expect(restarted.historyBackfillDue(Date.now() + 15 * MINUTE)).toBe(true);

    await restarted.syncService.setSync({
      type: 'SYNC', historyBackfill: true, block: block(1001),
      transactions: [{ id: 'tx1', utxo: { inputs: [], outputs: [] } }],
    });
    expect(await transactions.get('tx1')).toBeDefined();
    const done = bootWallet();
    await done.loadCredentialRange();
    expect(done.historyBackfillDue(Date.now() + 15 * MINUTE)).toBe(false);
  });

  it('keeps the owed back-fill until it completes, backing off between attempts', async () => {
    const first = bootWallet();
    first.expandCredentialsIfNeeded([FAR]);
    await first.saveCredentialRange(true);
    await first.noteHistoryBackfillStarted();

    const t0 = Date.now();
    const second = bootWallet();
    await second.loadCredentialRange();
    expect(second.historyBackfillDue(t0 + MINUTE)).toBe(false);
    expect(second.historyBackfillDue(t0 + 15 * MINUTE)).toBe(true);

    vi.setSystemTime(t0 + 15 * MINUTE);
    await second.noteHistoryBackfillStarted();
    const third = bootWallet();
    await third.loadCredentialRange();
    // Doubling: the third attempt waits twice as long as the second did.
    expect(third.historyBackfillDue(t0 + 30 * MINUTE)).toBe(false);
    expect(third.historyBackfillDue(t0 + 45 * MINUTE)).toBe(true);

    await third.completeHistoryBackfill();
    const fourth = bootWallet();
    await fourth.loadCredentialRange();
    expect(fourth.historyBackfillDue(t0 + 48 * 60 * MINUTE)).toBe(false);
  });

  it('never loads a range below the one it starts with, or past the cap', async () => {
    const bg = bootWallet();
    const db = await bg.getDb();
    await db.table('config').put({ key: 'cardanoCredentialRange', value: '5' });
    await bg.loadCredentialRange();
    expect(bg.programmableSubscriptionAddresses()).toHaveLength(40);

    await db.table('config').where({ key: 'cardanoCredentialRange' }).modify({ value: '100000' });
    const other = bootWallet();
    await other.loadCredentialRange();
    // At the cap: a key past it is reported, nothing grows, nothing re-subscribes.
    expect(other.expandCredentialsIfNeeded([getAddress(XPUB, Blockchain.CARDANO, NETWORK, 900).toBech32()])).toBeNull();
  });

  it('is loaded by login before the SUBSCRIBE is built', () => {
    const source = readFileSync(resolve(__dirname, '../services/walletManager.service.ts'), 'utf8');
    const loaded = source.indexOf('walletBg.loadCredentialRange()');
    expect(loaded).toBeGreaterThan(-1);
    expect(loaded).toBeLessThan(source.indexOf('walletBg.programmableSubscriptionAddresses()'));
    expect(loaded).toBeLessThan(source.indexOf('walletBg.loadCachedUtxos()'));
  });

  // (b) The loop: every start used to grow from 20 again and re-subscribe from block 0.
  it('sends no SUBSCRIBE from block 0 on a later start once the range is stored', async () => {
    const start1 = await startWorker();
    expect(subscribes(start1.ws)[0]).toMatchObject({ lastSyncedBlock: 1000, credentials: [] });
    expect(subscribes(start1.ws)[0].programmableAddresses).toHaveLength(40);

    start1.ws.deliver(alreadySynced(1000));
    await vi.waitFor(() => expect(subscribes(start1.ws)).toHaveLength(2));
    // The grown set first, from the same cursor: gero-sync answers it with UTxOs, cheaply.
    expect(subscribes(start1.ws)[1].lastSyncedBlock).toBe(1000);
    expect(subscribes(start1.ws)[1].programmableAddresses).toHaveLength(PROGRAMMABLE_SUBSCRIPTION_ADDRESS_CAP);

    // Its answer starts the one back-fill the added addresses owe.
    start1.ws.deliver(alreadySynced(1000));
    await vi.waitFor(() => expect(subscribes(start1.ws)).toHaveLength(3));
    expect(subscribes(start1.ws)[2].lastSyncedBlock).toBe(0);
    start1.ws.deliver({ type: 'SYNC', transactions: [], block: block(400), catch_up_total: 2, catch_up_sent: 1 });
    start1.ws.deliver({ type: 'CATCH_UP_COMPLETE', totalTransactions: 0, block: block(1001), addresses: [NEAR, FAR], utxos: [], account: null });
    await vi.waitFor(async () => expect((await bootWallet().getLastSyncInfo())?.height).toBe(1001));
    await settle();

    for (const minutes of [2, 4, 6]) {
      vi.setSystemTime(new Date(Date.parse('2026-12-21T00:00:00Z') + minutes * MINUTE));
      const next = await startWorker();
      expect(subscribes(next.ws)).toHaveLength(1);
      expect(subscribes(next.ws)[0].lastSyncedBlock).toBe(1001);
      expect(subscribes(next.ws)[0].programmableAddresses).toHaveLength(PROGRAMMABLE_SUBSCRIPTION_ADDRESS_CAP);
      next.ws.deliver(alreadySynced(1001));
      await settle();
      expect(subscribes(next.ws)).toHaveLength(1);
    }
  });

  // (c) The worker dies while gero-sync is still replaying the history.
  it('keeps an interrupted back-fill owed and its cursor at the tip', async () => {
    const start1 = await startWorker();
    await growAndStartBackfill(start1.ws, 1000);

    // Catch-up batches carry the block of their last transaction, deep in history.
    start1.ws.deliver({ type: 'SYNC', transactions: [], block: block(300), catch_up_total: 3, catch_up_sent: 1 });
    start1.ws.deliver({ type: 'SYNC', transactions: [], block: block(600), catch_up_total: 3, catch_up_sent: 2 });
    // A keep-alive answer stamped with the tip while the replay is still held.
    start1.ws.deliver({ type: 'SYNC_CHECK_OK', block: block(1003) });
    await settle();
    // The 25 s keep-alive asks from the tip cursor, never from 0 (a full read on gero-sync).
    expect(webSocketService.getLastSyncedBlock()).toBe(1000);
    start1.ws.drop();
    await settle();

    expect((await bootWallet().getLastSyncInfo())?.height).toBe(1000);

    // Restarted at once: the back-fill is still owed but backing off, so no replay.
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    const start2 = await startWorker();
    start2.ws.deliver(alreadySynced(1000));
    await settle();
    expect(subscribes(start2.ws).map((s) => s.lastSyncedBlock)).toEqual([1000]);

    // Once the back-off has passed, a start asks for the history again.
    vi.setSystemTime(Date.now() + 15 * MINUTE);
    const start3 = await startWorker();
    expect(subscribes(start3.ws)[0].lastSyncedBlock).toBe(1000);
    start3.ws.deliver(alreadySynced(1000));
    await vi.waitFor(() => expect(subscribes(start3.ws).map((s) => s.lastSyncedBlock)).toEqual([1000, 0]));
    start3.ws.deliver({ type: 'CATCH_UP_COMPLETE', totalTransactions: 0, block: block(1004), addresses: [NEAR, FAR], utxos: [], account: null });
    await vi.waitFor(async () => expect((await bootWallet().getLastSyncInfo())?.height).toBe(1004));
    await settle();

    const done = bootWallet();
    await done.loadCredentialRange();
    expect(done.historyBackfillDue(Date.now() + 48 * 60 * MINUTE)).toBe(false);
  });
});
