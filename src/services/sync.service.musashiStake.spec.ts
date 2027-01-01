import 'fake-indexeddb/auto';
import { Serialization } from '@cardano-sdk/core';
import { afterEach, expect, it, vi } from 'vitest';
import { WalletBg } from '@/chrome/walletBg';
import { trustingProofGate } from '@/chrome/utxoProofGate.testing';
import { Blockchain, WalletType } from '@/models/types';
import WalletStore from '@/stores/walletStore';
import signedBytes from './__tests__/fixtures/musashi-w40a-stake.tx?raw';
import fixture from './__tests__/fixtures/musashi-w40a-stake.json';

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('restores the watched Musashi stake outpoints and balance after rollback, replay and replacement', async () => {
  vi.stubGlobal('chrome', {
    alarms: { getAll: (cb: (alarms: unknown[]) => void) => cb([]), clear: vi.fn(), create: vi.fn(),
      onAlarm: { addListener: vi.fn(), removeListener: vi.fn() } },
    storage: { local: { set: vi.fn(), get: vi.fn() } }, runtime: {},
  });
  WalletStore.clearForWalletSwitch();
  const bg = new WalletBg({ id: 954341, name: 'Musashi stake', chain: Blockchain.CARDANO,
    network: 'Preprod', type: WalletType.Watch, watchAddress: fixture.address });
  // These archived outputs are known. The live proof backend cannot resolve Musashi.
  bg.utxoProofGate = trustingProofGate();
  const db = await bg.getDb();
  const now = vi.spyOn(Date, 'now');
  vi.spyOn(bg.syncService, 'syncAssets').mockResolvedValue(undefined);
  vi.spyOn(bg.api, 'getAccountInfo').mockResolvedValue({ active: false });
  vi.spyOn(bg.api, 'getAccountRewards').mockResolvedValue([]);
  // This is the wallet-facing gero-backend response for the historical bytes.
  const wire = { ...fixture.backendResponse, cbor: signedBytes.trim() };
  const decoded = Serialization.TxCBOR.deserialize(Serialization.TxCBOR(wire.cbor));
  expect(decoded.id).toBe(fixture.transactionHash);
  expect(bg.stakeAddress).toBe(fixture.stakeAddress);
  const baseline = [{ txHash: fixture.inputHash, txIndex: 0, address: fixture.address, value: fixture.inputValue }];
  const adopted = decoded.body.outputs.map((out, txIndex) => ({
    txHash: decoded.id, txIndex, address: out.address, value: String(out.value.coins),
  }));
  const parent = { height: fixture.parentBlock, slot: fixture.parentSlot, hash: fixture.parentHash };
  const certified = { height: fixture.block, slot: fixture.slot, hash: fixture.blockHash };
  const replacement = { ...certified, hash: 'ab'.repeat(32), slot: fixture.slot + 1 };
  const thin = (block: typeof parent) => ({
    tx_hash: decoded.id, block_hash: block.hash, absolute_slot: block.slot, block_height: block.height,
  });
  let replies: Array<typeof wire> = [];
  const transport = vi.spyOn(bg.api.axiosInstance, 'post').mockImplementation(async () => ({ status: 200, data: replies }));
  let tick = Date.now();
  const frame = async (block: typeof parent, utxos: typeof baseline, includeTx: boolean) => {
    now.mockReturnValue(tick += 121_000);
    await bg.syncService.setSync({ type: 'SYNC', block, utxos, transactions: includeTx ? [thin(block)] : [] });
  };
  const state = async (rows: typeof baseline, n: number, value: string) => {
    const persisted = (await db.table('utxos').toArray()).map(r => [r.txId, r.index, String(r.coins)]);
    expect(persisted).toEqual(rows.map(r => [r.txHash, r.txIndex, r.value]));
    expect(await db.table('transactions').count()).toBe(n);
    expect((await bg.getAccountInfo()).controlled_amount).toBe(value);
    expect(WalletStore.state.utxos.map(u => [u[0].txId, u[0].index, String(u[1].value.coins)])).toEqual(persisted);
  };

  try {
    await frame(parent, baseline, false);
    await state(baseline, 0, '1115040047');
    await frame(parent, baseline, false); // The EB announcement leaves the baseline intact.
    await state(baseline, 0, '1115040047');

    for (const [i, block] of [certified, certified, replacement].entries()) {
      replies = i === 0 ? [] : [{ ...wire, block_hash: block.hash, absolute_slot: block.slot }];
      await frame(block, adopted, true);
      await state(adopted, 1, '1115856242');
      if (i === 0) {
        await vi.waitFor(() => expect(transport).toHaveBeenCalled());
        expect((await db.table('transactions').get(decoded.id)).cbor).toBeFalsy();
        replies = [wire];
        // An incomplete HTTP 200 is retried after the wallet's existing throttle.
        now.mockReturnValue(tick += 121_000);
        await bg.syncService.healMissingTxCbor();
      }
      await vi.waitFor(async () => expect(await db.table('transactions').get(decoded.id)).toMatchObject({
        cbor: wire.cbor, absolute_slot: block.slot, block_hash: block.hash,
        body: { fee: 183805n },
      }));
      if (i < 2) {
        replies = [];
        await bg.syncService.handleRollback(parent.slot);
        expect(await db.table('transactions').get(decoded.id)).toBeUndefined();
        // Gero Sync's reply to SUBSCRIBE carries the surviving UTxO snapshot.
        await frame(parent, baseline, false);
        await state(baseline, 0, '1115040047');
      }
    }
    // A subsequent complete snapshot can spend all remaining outputs. An omitted one carries no update.
    await bg.syncService.setSync({ type: 'SYNC', block: replacement });
    await state(adopted, 1, '1115856242');
    await frame({ ...replacement, height: replacement.height + 1, slot: replacement.slot + 1 }, [], false);
    await state([], 1, '0');
    expect(transport.mock.calls.every(([url, hashes]) =>
      url.startsWith('/api/transactions/cbor?') && JSON.stringify(hashes) === JSON.stringify([decoded.id]))).toBe(true);
  } finally {
    await db.delete();
  }
});
