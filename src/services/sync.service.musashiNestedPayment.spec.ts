import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { WalletBg } from '@/chrome/walletBg';
import { trustingProofGate } from '@/chrome/utxoProofGate.testing';
import { Blockchain, WalletType } from '@/models/types';
import WalletStore from '@/stores/walletStore';
import { decodeConfirmedTransaction } from '@/shared/utils/confirmedTransaction';
import fixture from './__tests__/fixtures/musashi-59625-nested-payment.json';

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps a supplied nested payment under the child outpoint across withdrawal and replay', async () => {
  vi.stubGlobal('chrome', {
    alarms: { getAll: (cb: (alarms: unknown[]) => void) => cb([]), clear: vi.fn(), create: vi.fn(),
      onAlarm: { addListener: vi.fn(), removeListener: vi.fn() } },
    storage: { local: { set: vi.fn(), get: vi.fn() } }, runtime: {},
  });
  WalletStore.clearForWalletSwitch();
  const { parent, child, previousBlock, block } = fixture;
  const wallet = new WalletBg({ id: 959625, name: 'Musashi nested payment', chain: Blockchain.CARDANO,
    network: 'Preprod', type: WalletType.Watch, watchAddress: child.address });
  // Isolate payment-credential filtering from proof availability on the archived network.
  wallet.utxoProofGate = trustingProofGate();
  const db = await wallet.getDb();
  vi.spyOn(wallet.syncService, 'syncAssets').mockResolvedValue(undefined);
  vi.spyOn(wallet.api, 'getAccountInfo').mockResolvedValue({ active: false });
  vi.spyOn(wallet.api, 'getAccountRewards').mockResolvedValue([]);
  const rows = [parent, child].map(({ txHash, cbor }) => ({
    tx_hash: txHash, cbor, block_hash: block.hash, block_height: block.height, absolute_slot: block.slot,
  }));
  const utxos = [parent, child].map(({ txHash, address, value, assetList }) => ({
    txHash, txIndex: 0, address, value, assetList,
  }));

  // The provider supplies the two confirmed outpoints. The parent pays a different payment address with the same stake credential.
  const adopt = async () => {
    await wallet.syncService.setSync({ type: 'SYNC', block, transactions: rows, utxos });
    expect(await db.table('transactions').count()).toBe(2);
    expect(await db.table('transactions').get(child.txHash)).toMatchObject({ cbor: child.cbor, block_hash: block.hash });
    expect(await db.table('utxos').count()).toBe(1);
    const payment = WalletStore.state.utxos.find(utxo => utxo?.[0]?.txId === child.txHash && utxo[0].index === 0);
    expect(payment?.[1].value.coins).toBe(74000000n);
    expect(payment?.[1].value.assets).toEqual(new Map(child.assetList.map(asset => [asset.policyId + asset.assetName, 1n])));
    expect((await wallet.getAccountInfo()).controlled_amount).toBe('74000000');
  };
  try {
    for (const row of rows) expect(decodeConfirmedTransaction(row.cbor, row.tx_hash).id).toBe(row.tx_hash);
    await adopt();
    await wallet.syncService.handleRollback(previousBlock.slot);
    await wallet.syncService.setSync({ type: 'SYNC', block: previousBlock, transactions: [], utxos: [] });
    expect(await db.table('transactions').count()).toBe(0);
    expect(await db.table('utxos').count()).toBe(0);
    expect((await wallet.getAccountInfo()).controlled_amount).toBe('0');
    await adopt();
    await adopt();
  } finally {
    await db.delete();
  }
});
