import 'fake-indexeddb/auto';
import { gzipSync } from 'node:zlib';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WalletBg } from '@/chrome/walletBg';
import { UtxoProofGate } from '@/chrome/utxoProofGate';
import { Blockchain, Network, WalletType } from '@/models/types';
import WalletStore from '@/stores/walletStore';
import socketService from './websocket.service';
// Pallas 4b76c2e, test_data/dijkstra-indef-bytes2.tx. The w40a chain points and input value
// were independently resolved in Gero-Labs/gero-sync#136 on the archived musashi-w40 explorer.
import signedHex from './__tests__/fixtures/musashi-w40a-stake.tx?raw';

vi.mock('@/stores/midnightStore', () => ({ midnightStore: { chainIdentity: null, lastMidnightTxId: null } }));
vi.mock('@/services/crossDevice/proveProtocol', () => ({ PROVE_MESSAGE_TYPES: [] }));
vi.mock('@/utils/debug', () => ({ DEBUG_ENABLED: false, debugLog: () => undefined }));
vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));

const stake = 'stake_test1uq0vszfszkqgf66uwd0an0a3a3fm3dgqr39nn5evz945jggmcme72';
const parent = { height: 154340, slot: 3440116, hash: '6c44736d8218e97d6a8f547e2898989da7dff536dcda0daaf8834413e854a6f2' };
const certificate = { height: 154341, slot: 3440147, hash: '686800bc005044b15ce02c740f1a07a5db97596d238052c10ad858411b9be2bb' };
const tx = 'b026c42a9cf28aff7ce8624487f4d2b8f45df93454ac0ea2842408c1673cce5c';
const sync = { type: 'SYNC', block: certificate, transactions: [{ tx_hash: tx }] };
const rollback = { type: 'ROLLBACK', rollbackToHeight: parent.height, rollbackToSlot: parent.slot, rollbackToHash: parent.hash };

class Socket {
  static OPEN = 1;
  static current: Socket;
  readyState = Socket.OPEN;
  sent: { type: string; lastSyncedBlock?: number }[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string | ArrayBuffer }) => void;
  constructor() { Socket.current = this; }
  send(frame: string) { this.sent.push(JSON.parse(frame)); }
  close() { this.readyState = 3; }
  deliver(frame: unknown) { this.onmessage?.({ data: JSON.stringify(frame) }); }
  deliverGzip(frame: unknown) {
    this.onmessage?.({ data: new Uint8Array(gzipSync(JSON.stringify(frame))).buffer });
  }
}

beforeEach(() => { vi.stubGlobal('WebSocket', Socket); });
afterEach(() => { socketService.close(); vi.unstubAllGlobals(); });

it('delivers a replay of the same certificate once and requests its surviving wallet snapshot', async () => {
  const onSync = vi.fn(async () => {});
  const onRollback = vi.fn(async () => {});
  socketService.connect('CARDANO', 'MUSASHI', stake, parent.height, { onSync, onRollback });
  const socket = Socket.current;
  socket.onopen?.();
  socket.deliver(sync);
  socket.deliver(sync);
  await vi.waitFor(() => expect(onSync).toHaveBeenCalledTimes(1));
  socket.deliver(rollback);
  await vi.waitFor(() => expect(onRollback).toHaveBeenCalledTimes(1));
  socket.deliver(sync);
  socket.deliver(sync);
  await vi.waitFor(() => expect(onSync).toHaveBeenCalledTimes(2));
  expect(onSync).toHaveBeenLastCalledWith(sync);
  expect(socket.sent.filter(frame => frame.type === 'SUBSCRIBE').map(frame => frame.lastSyncedBlock))
    .toEqual([parent.height, parent.height]);
});

it('processes a gzip-compressed certification ahead of a later plaintext rollback', async () => {
  const delivered: string[] = [];
  socketService.connect('CARDANO', 'MUSASHI', stake, parent.height, {
    onSync: async frame => { delivered.push(frame.block!.hash); },
    onRollback: async () => { delivered.push(parent.hash); },
  });
  const socket = Socket.current;
  socket.onopen?.();
  socket.deliverGzip(sync);
  socket.deliver(rollback);
  socket.deliver(sync);
  await vi.waitFor(() => expect(delivered).toEqual([certificate.hash, parent.hash, certificate.hash]));
});

it('finishes the prior application and rollback before applying an immediate replacement', async () => {
  let finishWrite!: () => void;
  let finishRollback!: () => void;
  const firstWrite = new Promise<void>(resolve => { finishWrite = resolve; });
  const removing = new Promise<void>(resolve => { finishRollback = resolve; });
  const applied: string[] = [];
  const replacement = { ...certificate, hash: 'ac'.repeat(32), slot: certificate.slot + 1 };
  socketService.connect('CARDANO', 'MUSASHI', stake, parent.height, {
    onSync: async data => {
      if (data.block?.hash === certificate.hash) await firstWrite;
      applied.push(data.block!.hash);
    },
    onRollback: async () => { applied.push('rollback started'); await removing; applied.push('rollback finished'); },
  });
  const socket = Socket.current;
  socket.onopen?.();
  socket.deliver(sync);
  socket.deliver(rollback);
  socket.deliver({ ...sync, block: replacement });
  try {
    expect(applied).toEqual([]);
    finishWrite();
    await vi.waitFor(() => expect(applied).toEqual([certificate.hash, 'rollback started']));
    finishRollback();
    await vi.waitFor(() => expect(applied).toEqual([certificate.hash, 'rollback started', 'rollback finished', replacement.hash]));
  } finally {
    finishWrite();
    finishRollback();
  }
});

it('restores the w40a input and applies both certified outputs once on each adopted fork in IndexedDB', async () => {
  const cbor = signedHex.trim();
  const decoded = Serialization.TxCBOR.deserialize(Serialization.TxCBOR(cbor));
  expect(decoded.id).toBe(tx);
  const base = Cardano.Address.fromBech32(decoded.body.outputs[0].address).asBase()!;
  expect(Cardano.RewardAddress.fromCredentials(0, base.getStakeCredential()).toAddress().toBech32()).toBe(stake);
  vi.stubGlobal('chrome', {
    alarms: { getAll: (cb: (alarms: unknown[]) => void) => cb([]), clear: vi.fn(), create: vi.fn(),
      onAlarm: { addListener: vi.fn(), removeListener: vi.fn() } },
    storage: { local: { set: vi.fn(), get: vi.fn() } }, runtime: {},
  });
  WalletStore.clearForWalletSwitch();
  const wallet = new WalletBg({
    id: 954342, name: 'Musashi socket', chain: Blockchain.CARDANO, network: Network.PREPROD,
    type: WalletType.Watch, watchAddress: decoded.body.outputs[0].address,
  });
  // With no proof source these outputs stay spendable but marked as confirming (#2040).
  wallet.utxoProofGate = new UtxoProofGate({
    sources: () => [], store: { load: async () => [], save: async () => {} },
  });
  const db = await wallet.getDb();
  const service = wallet.syncService;
  vi.spyOn(service, 'syncAssets').mockResolvedValue(undefined);
  vi.spyOn(service, 'syncAccountRewards').mockResolvedValue(true);
  const input = { txHash: decoded.body.inputs[0].txId, txIndex: decoded.body.inputs[0].index,
    address: decoded.body.outputs[0].address, value: '1115040047' };
  const outputs = decoded.body.outputs.map((output, txIndex) => ({
    txHash: decoded.id, txIndex, address: output.address, value: output.value.coins.toString(),
  }));
  const adopted = outputs.reduce((total, output) => total + BigInt(output.value), 0n);
  expect(adopted - BigInt(input.value)).toBe(816195n);
  const snapshot = {
    type: 'SYNC_CHECK_OK', block: parent, addresses: [], utxos: [input],
    account: { controlled_amount: input.value, active: false },
  };
  const certification = (block: typeof certificate) => ({
    type: 'SYNC', block, utxos: outputs, account: { controlled_amount: adopted.toString(), active: false },
    transactions: [{ tx_hash: tx, block_hash: block.hash, block_height: block.height, absolute_slot: block.slot, cbor }],
  });
  async function expectState(block: typeof certificate, confirmed: boolean) {
    const expected = confirmed ? outputs : [input];
    await vi.waitFor(async () => {
      expect(await db.table('sync').get(1)).toMatchObject(block);
      const rows = await db.table('utxos').toArray();
      expect(rows.map(row => [row.txId, row.index, row.coins, row.partition]))
        .toEqual(expected.map(row => [row.txHash, row.txIndex, row.value, 'spendable']));
      expect(WalletStore.state.utxos).toMatchObject(expected.map(row => [
        { txId: row.txHash, index: row.txIndex }, { value: { coins: BigInt(row.value) } },
      ]));
      expect(WalletStore.state.unconfirmedFunds).toMatchObject({
        count: 0, lovelace: '0',
        confirming: { count: expected.length, lovelace: confirmed ? adopted.toString() : input.value },
      });
      expect(await wallet.getAccountInfo()).toMatchObject({ controlled_amount: confirmed ? adopted.toString() : input.value });
      const history = await db.table('transactions').toArray();
      expect(history).toHaveLength(confirmed ? 1 : 0);
      if (confirmed) expect(history[0]).toMatchObject({
        id: tx, cbor, block_hash: block.hash, absolute_slot: block.slot, block_height: block.height,
        body: { outputs: [{ value: { coins: 1114869252n } }, { value: { coins: 986990n } }] },
      });
    });
  }
  try {
    socketService.connect('CARDANO', 'MUSASHI', stake, parent.height, {
      onSync: data => service.setSync(data),
      onRollback: data => service.handleRollback(data['rollbackToSlot'] as number, data['rollbackToHeight'] as number),
    });
    const socket = Socket.current;
    socket.onopen?.();
    // The announcing parent contains no certified wallet transaction.
    socket.deliver(snapshot);
    await expectState(parent, false);
    // The live Preprod catch-up feed supplied a block hash and height but no usable slot.
    const withoutSlot = { ...certificate, slot: 0 };
    socket.deliver({ ...certification(withoutSlot), block: certificate });
    await vi.waitFor(async () => expect(await db.table('transactions').get(tx))
      .toMatchObject({ absolute_slot: 0, block_height: certificate.height }));
    socket.deliver(rollback);
    socket.deliver(snapshot);
    await expectState(parent, false);
    socket.deliver(certification(certificate));
    socket.deliver(certification(certificate));
    await expectState(certificate, true);
    socket.deliver(rollback);
    socket.deliver(snapshot);
    await expectState(parent, false);
    socket.deliver(certification(certificate));
    await expectState(certificate, true);
    socket.deliver(rollback);
    socket.deliver(snapshot);
    await expectState(parent, false);
    const replacement = { ...certificate, hash: 'ac'.repeat(32), slot: certificate.slot + 1 };
    socket.deliver(certification(replacement));
    await expectState(replacement, true);
    expect(socket.sent.filter(frame => frame.type === 'SUBSCRIBE').map(frame => frame.lastSyncedBlock))
      .toEqual([parent.height, parent.height, parent.height, parent.height]);
  } finally {
    await db.delete();
    vi.restoreAllMocks();
  }
});

it('drops queued writes for a wallet after switching sessions', async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const oldRollback = vi.fn(async () => {});
  const newSync = vi.fn(async () => {});
  socketService.connect('CARDANO', 'MUSASHI', stake, parent.height, {
    onSync: () => pending, onRollback: oldRollback,
  });
  Socket.current.onopen?.();
  Socket.current.deliver(sync);
  Socket.current.deliver(rollback);
  socketService.connect('CARDANO', 'MUSASHI', 'another-wallet', 0, { onSync: newSync });
  Socket.current.onopen?.();
  Socket.current.deliver(sync);
  release();
  await vi.waitFor(() => expect(newSync).toHaveBeenCalledTimes(1));
  expect(oldRollback).not.toHaveBeenCalled();
});
