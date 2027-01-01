import 'fake-indexeddb/auto';
import type { Cardano } from '@cardano-sdk/core';
import { afterEach, expect, it, vi } from 'vitest';
import { WalletBg } from '@/chrome/walletBg';
import { Blockchain, Network, WalletType } from '@/models/types';
import WalletStore from '@/stores/walletStore';
import { musashiWatchOutput, readHistoryTx } from '@/utils/musashiHistory';
import fixture from './__fixtures__/musashi-w51-child-spend.json';

vi.hoisted(() => { vi.stubEnv('VITE_MUSASHI_ENABLED', 'true'); });
vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Public w51 bodies from blocks 4978 and 4980. Each child CBOR is a slice of its parent.
// The isolated watch snapshots below contain only the outputs in these two blocks.
const { receipt, spend, rollback } = fixture;
const policy = '09169bb6f5ff5b246d65d65935b2222cc53b5e677d7ed22771878972';
const address = 'addr_test1qpp5rpxdhdz75vcexcrpsfvz3sgx9nxy3wt309x3afnw7kmfhkfe92wf4rgl84nm9c7g5fl8t6t6cpsfm7uxgldw3s6st7sfzd';

function history({ block, parent, child }: typeof receipt) {
  return [child, parent].map(tx => ({
    ...tx, block_height: block.height, block_hash: block.hash, absolute_slot: block.slot,
    epoch_no: block.epoch, tx_timestamp: block.time, pending: false,
  }));
}

it('binds each Musashi output to its own body even when parent and child pay the same address', () => {
  for (const { parent, child } of [receipt, spend]) {
    expect(parent.cbor).toContain(child.cbor);
    expect(readHistoryTx(parent.cbor, parent.tx_hash, true).id).toBe(parent.tx_hash);
    expect(readHistoryTx(child.cbor, child.tx_hash, true).id).toBe(child.tx_hash);
    expect(musashiWatchOutput(parent.cbor, child.tx_hash, 0)).toBeNull();
    expect(musashiWatchOutput(child.cbor, parent.tx_hash, 1)).toBeNull();
    expect(musashiWatchOutput(parent.cbor, parent.tx_hash, 1)?.address).toBe(address);
    expect(musashiWatchOutput(child.cbor, child.tx_hash, 0)?.address).toBe(address);
  }
  const tx = readHistoryTx(spend.child.cbor, spend.child.tx_hash, true);
  expect(tx.body.inputs).toMatchObject([{ txId: receipt.child.tx_hash, index: 0 }]);
});

it('restores the spent child and both assets on rollback while preserving parent change', async () => {
  vi.stubGlobal('chrome', {
    alarms: { getAll: (cb: (alarms: unknown[]) => void) => cb([]), clear: vi.fn(), create: vi.fn(),
      onAlarm: { addListener: vi.fn(), removeListener: vi.fn() } },
    storage: { local: { set: vi.fn(), get: vi.fn() } }, runtime: {},
  });
  WalletStore.clearForWalletSwitch();
  const bg = new WalletBg({ id: 9954978, name: 'Musashi w51', chain: Blockchain.CARDANO,
    network: Network.MUSASHI, type: WalletType.Watch, watchAddress: address });
  const db = await bg.getDb();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  vi.spyOn(bg.syncService, 'syncAssets').mockResolvedValue(undefined);
  vi.spyOn(bg.api, 'getAccountInfo').mockResolvedValue({ active: false });
  vi.spyOn(bg.api, 'getAccountRewards').mockResolvedValue([]);

  const tokens = [
    { unit: policy + '424c5542', quantity: '10000' },
    { unit: policy + '4d4e474f', quantity: '4846926' },
  ];
  const change = { txHash: receipt.parent.tx_hash, txIndex: 1, address, value: '1941470' };
  const before = [
    change,
    { txHash: receipt.child.tx_hash, txIndex: 0, address, value: '52467735', assetList: tokens },
  ];
  const after = [
    change,
    { txHash: spend.parent.tx_hash, txIndex: 1, address, value: '1500000',
      assetList: [{ unit: policy + '4d494e54', quantity: '195413' }] },
    { txHash: spend.child.tx_hash, txIndex: 0, address, value: '44467735',
      assetList: [...tokens, { unit: policy + '4d494e54', quantity: '1758715' }] },
  ];
  const bytes = new Map([...history(receipt), ...history(spend)].map(tx => [tx.tx_hash, tx.cbor]));
  const check = async (spent: boolean) => {
    const rows = spent ? after : before;
    const hashes = spent ? [...bytes.keys()] : [receipt.parent.tx_hash, receipt.child.tx_hash];
    expect((await db.table('transactions').toArray()).map(r => r.id).sort()).toEqual(hashes.sort());
    const keys = rows.map(row => `${row.txHash}#${row.txIndex}`).sort();
    expect((await db.table('utxos').toArray()).map(row => `${row.txId}#${row.index}`).sort()).toEqual(keys);
    expect((await bg.getAccountInfo()).controlled_amount).toBe(spent ? '47909205' : '54409205');
    const utxos = WalletStore.state.utxos as Cardano.Utxo[];
    const child = spent ? spend.child : receipt.child;
    const output = utxos.find(([input]) => input.txId === child.tx_hash)?.[1];
    expect(output?.value.coins).toBe(spent ? 44467735n : 52467735n);
    expect(output?.value.assets?.size).toBe(spent ? 3 : 2);
    for (const token of tokens) {
      expect(output?.value.assets?.get(token.unit as Cardano.AssetId)).toBe(BigInt(token.quantity));
    }
    await bg.utxoProofGate.prove(utxos, [async () => bytes]);
    const verdict = bg.utxoProofGate.partition(utxos);
    expect(verdict.refused).toEqual([]);
    expect(verdict.proven).toHaveLength(rows.length);
  };
  const apply = async () => {
    await bg.syncService.setSync({ type: 'SYNC', block: spend.block, transactions: history(spend), utxos: after });
    await check(true);
  };
  try {
    await bg.syncService.setSync({ type: 'SYNC', block: receipt.block, transactions: history(receipt), utxos: before });
    await check(false);
    await apply();
    await apply();
    await bg.syncService.handleRollback(rollback.slot);
    expect(await db.table('transactions').count()).toBe(2);
    await bg.syncService.setSync({ type: 'SYNC', block: rollback, transactions: [], utxos: before });
    await check(false);
    await apply();
  } finally {
    await db.delete();
    WalletStore.clearForWalletSwitch();
  }
});
