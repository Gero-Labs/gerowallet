import 'fake-indexeddb/auto';
import type { Cardano } from '@cardano-sdk/core';
import { afterEach, expect, it, vi } from 'vitest';
import { WalletBg } from '@/chrome/walletBg';
import { Blockchain, Network, WalletType } from '@/models/types';
import WalletStore from '@/stores/walletStore';
import { readHistoryTx, musashiWatchOutput } from '@/utils/musashiHistory';
import { previous, sync, rollback } from './__fixtures__/musashi-16080.json';

vi.hoisted(() => { vi.stubEnv('VITE_MUSASHI_ENABLED', 'true'); });
vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Public Musashi w50 block 16080. The previous output is from the same wallet at 15909.
it('keeps only the change at index 2 across a repeated block, parent rollback and replay', async () => {
  const old = previous.transactions[0];
  const wire = sync.transactions[0];
  const address = previous.utxos[0].address;
  const spend = readHistoryTx(wire.cbor, wire.tx_hash, true);
  expect(spend.id).toBe(wire.tx_hash);
  expect(spend.body.inputs).toMatchObject([{ txId: old.tx_hash, index: 0 }]);
  const outputs = spend.body.outputs;
  expect(outputs.map(o => o.value.coins)).toEqual([2000000000n, 2000000000n, 5497422713n]);
  expect(new Set(outputs.map(o => o.address)).size).toBe(3);
  expect(outputs[2].address).toBe(address);
  expect(spend.body.fee).toBe(175577n);
  expect(musashiWatchOutput(wire.cbor, wire.tx_hash, 2)?.value.coins).toBe(5497422713n);
  expect(musashiWatchOutput(wire.cbor, old.tx_hash, 2)).toBeNull();

  vi.stubGlobal('chrome', {
    alarms: { getAll: (cb: (alarms: unknown[]) => void) => cb([]), clear: vi.fn(), create: vi.fn(),
      onAlarm: { addListener: vi.fn(), removeListener: vi.fn() } },
    storage: { local: { set: vi.fn(), get: vi.fn() } }, runtime: {},
  });
  WalletStore.clearForWalletSwitch();
  const bg = new WalletBg({ id: 9900000 + sync.block.height, name: 'Musashi stake', chain: Blockchain.CARDANO,
    network: Network.MUSASHI, type: WalletType.Watch, watchAddress: address });
  const db = await bg.getDb();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  vi.spyOn(bg.syncService, 'syncAssets').mockResolvedValue(undefined);
  vi.spyOn(bg.api, 'getAccountInfo').mockResolvedValue({ active: false });
  vi.spyOn(bg.api, 'getAccountRewards').mockResolvedValue([]);
  const proofSource = async () => new Map([[old.tx_hash, old.cbor], [wire.tx_hash, wire.cbor]]);
  const check = async (txId: string, index: number, coins: string, history: string[]) => {
    expect((await db.table('transactions').toArray()).map(r => r.id).sort()).toEqual(history.sort());
    expect(await db.table('utxos').toArray()).toMatchObject([{ txId, index, address }]);
    expect((await bg.getAccountInfo()).controlled_amount).toBe(coins);
    const utxos = WalletStore.state.utxos as Cardano.Utxo[];
    expect(utxos.map(([input, out]) => [input.txId, input.index, String(out.value.coins)]))
      .toEqual([[txId, index, coins]]);
    await bg.utxoProofGate.prove(utxos, [proofSource]);
    const verdict = bg.utxoProofGate.partition(utxos);
    expect(verdict.proven).toHaveLength(1);
    expect(verdict.refused).toEqual([]);
  };
  const restore = async () => {
    await bg.syncService.setSync(previous);
    await check(old.tx_hash, 0, '9497598290', [old.tx_hash]);
  };
  const apply = async () => {
    await bg.syncService.setSync(sync);
    await check(wire.tx_hash, 2, '5497422713', [old.tx_hash, wire.tx_hash]);
    expect(await db.table('transactions').get(wire.tx_hash)).toMatchObject({
      cbor: wire.cbor, absolute_slot: 337415,
    });
  };
  try {
    await restore();
    await apply();
    await apply();
    await bg.syncService.handleRollback(rollback.rollbackToSlot);
    expect(await db.table('transactions').get(wire.tx_hash)).toBeUndefined();
    await restore();
    await apply();
  } finally {
    await db.delete();
    WalletStore.clearForWalletSwitch();
  }
});
