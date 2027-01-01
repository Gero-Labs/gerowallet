import 'fake-indexeddb/auto';
import type { Cardano } from '@cardano-sdk/core';
import { afterEach, expect, it, vi } from 'vitest';
import { WalletBg } from '@/chrome/walletBg';
import { Blockchain, Network, WalletType } from '@/models/types';
import WalletStore from '@/stores/walletStore';
import { readHistoryTx, musashiWatchOutput } from '@/utils/musashiHistory';
import { provenOutput } from '@/shared/utils/provenInputs';
import registration from './__fixtures__/musashi-10991.json';
import certified from './__fixtures__/musashi-14706.json';

vi.hoisted(() => { vi.stubEnv('VITE_MUSASHI_ENABLED', 'true'); });

// Public w50 samples, including a certification at index 1176 of 1534.
// Gero Sync emitted the frames. The rollback to each parent was controlled.
const cases = [
  {
    ...registration,
    stakeAddress: 'stake_test1uzvr8zvzp4suknf383rccddhauxfecyc8u6s9vg8qayhhtg3j0ce5',
    transactionHash: '3babbde0188ad769c03117f0ef41f616c4d197311659e6b4897ad179e54ffc82',
    coins: '9499782139', height: 10991, slot: 221859,
  },
  {
    ...certified,
    stakeAddress: 'stake_test1uqu8gnsdfc3j90eke7ehqeaf3a3jrn8etw5tay8njjcu4nseknwlp',
    transactionHash: 'f5c25638e27b8168c51b144179399db8ebbd16af65bf5d6f7ea65a4bf598a0a6',
    coins: '10000000000', height: 14706, slot: 308099,
  },
];

it('checks the original body and confines the registration reader to Musashi', () => {
  const wire = registration.sync.transactions[0];
  expect(() => readHistoryTx(wire.cbor, wire.tx_hash, false)).toThrow();
  expect(provenOutput(wire.cbor, wire.tx_hash, 0)).toBeNull();
  expect(musashiWatchOutput(wire.cbor, '00'.repeat(32), 0)).toBeNull();
  expect(musashiWatchOutput(wire.cbor, wire.tx_hash, 1)).toBeNull();
  expect(musashiWatchOutput(wire.cbor + 'ff', wire.tx_hash, 0)).toBeNull();
  const altered = wire.cbor.replace('8258c0', '8258bf');
  expect(altered).not.toBe(wire.cbor);
  expect(musashiWatchOutput(altered, wire.tx_hash, 0)).toBeNull();
});

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(cases)('restores Musashi block $height across duplicate delivery, rollback and replay', async fixture => {
  const { sync, rollback, coins, slot, height } = fixture;
  const wire = sync.transactions[0];
  const address = sync.utxos[0].address;
  vi.stubGlobal('chrome', {
    alarms: { getAll: (cb: (alarms: unknown[]) => void) => cb([]), clear: vi.fn(), create: vi.fn(),
      onAlarm: { addListener: vi.fn(), removeListener: vi.fn() } },
    storage: { local: { set: vi.fn(), get: vi.fn() } }, runtime: {},
  });
  WalletStore.clearForWalletSwitch();
  const bg = new WalletBg({ id: 9900000 + height, name: 'Musashi stake', chain: Blockchain.CARDANO,
    network: Network.MUSASHI, type: WalletType.Watch, watchAddress: address });
  const db = await bg.getDb();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  vi.spyOn(bg.syncService, 'syncAssets').mockResolvedValue(undefined);
  vi.spyOn(bg.api, 'getAccountInfo').mockResolvedValue({ active: false });
  vi.spyOn(bg.api, 'getAccountRewards').mockResolvedValue([]);
  const decoded = readHistoryTx(wire.cbor, wire.tx_hash, true);
  expect(decoded.id).toBe(fixture.transactionHash);
  expect(bg.stakeAddress).toBe(fixture.stakeAddress);
  // Controlled empty watch wallet. The funding input belongs to another address.
  const baseline: Array<{ txHash: string; txIndex: number; address: string; value: string }> = [];
  expect(decoded.body.outputs).toHaveLength(1);
  expect(decoded.body.outputs[0].address).toBe(address);
  expect(decoded.body.outputs[0].value.coins).toBe(BigInt(coins));
  const adopted = decoded.body.outputs.map((out, txIndex) => ({
    txHash: decoded.id, txIndex, address: out.address, value: String(out.value.coins),
  }));
  const parent = { height: height - 1, slot: rollback.rollbackToSlot, hash: rollback.rollbackToHash };
  const proofSource = async () => new Map([[wire.tx_hash, wire.cbor]]);
  const state = async (rows: typeof baseline, n: number, value: string) => {
    const persisted = (await db.table('utxos').toArray()).map(r => [r.txId, r.index, String(r.coins)]);
    expect(persisted).toEqual(rows.map(r => [r.txHash, r.txIndex, r.value]));
    expect(await db.table('transactions').count()).toBe(n);
    expect((await bg.getAccountInfo()).controlled_amount).toBe(value);
    expect(WalletStore.state.utxos.map(u => [u[0].txId, u[0].index, String(u[1].value.coins)])).toEqual(persisted);
  };
  const parentSnapshot = { type: 'SYNC', block: parent, utxos: baseline, transactions: [] };
  try {
    await bg.syncService.setSync(parentSnapshot);
    await state(baseline, 0, '0');
    expect(bg.api.network).toBe('MUSASHI');
    expect(bg.api.provider).toBe('NEXUS');
    const apply = async () => {
      await bg.syncService.setSync(sync);
      await state(adopted, 1, coins);
      expect(await db.table('transactions').get(decoded.id)).toMatchObject({
        id: decoded.id, cbor: wire.cbor, absolute_slot: slot,
      });
      const utxos = WalletStore.state.utxos as Cardano.Utxo[];
      await bg.utxoProofGate.prove(utxos, [proofSource]);
      const verdict = bg.utxoProofGate.partition(utxos);
      expect(verdict.proven).toHaveLength(1);
      expect(verdict.refused).toEqual([]);
    };
    await apply();
    await apply();
    await bg.syncService.handleRollback(rollback.rollbackToSlot);
    expect(await db.table('transactions').count()).toBe(0);
    await bg.syncService.setSync(parentSnapshot);
    await state(baseline, 0, '0');
    await apply();
  } finally {
    await db.delete();
    WalletStore.clearForWalletSwitch();
  }
});
