import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Serialization } from '@cardano-sdk/core';
import { Ed25519PrivateKey, ready } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { WalletBg } from '@/chrome/walletBg';
import { walletDBSchema } from '@/db/schema';
import { Blockchain } from '@/models/types';
import { SyncService } from './sync.service';
import reference from './__tests__/fixtures/musashi-w40a-stake.json';
import signedHex from './__tests__/fixtures/musashi-w40a-stake.tx?raw';

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));

const first = {
  tx_hash: reference.transactionHash, cbor: signedHex.trim(), block_hash: reference.blockHash,
  absolute_slot: reference.slot, block_height: reference.block, tx_timestamp: 1800000000,
};
// Only the first inclusion is historical. The later block repeats its body with an extra witness.
const later = { ...first, block_hash: 'ab'.repeat(32), absolute_slot: first.absolute_slot + 1,
  block_height: first.block_height + 1, tx_timestamp: first.tx_timestamp + 1 };
const getTransactionsCbor = vi.fn();
let db: Dexie;
let wallet: WalletBg;
let service: SyncService;

beforeAll(async () => {
  await ready();
  const tx = Serialization.Transaction.fromCbor(Serialization.TxCBOR(first.cbor));
  const key = Ed25519PrivateKey.fromNormalBytes(new Uint8Array(32).fill(68));
  const witnesses = tx.witnessSet().toCore();
  witnesses.signatures.set(key.toPublic().hex(), key.sign(HexBlob(tx.getId())).hex());
  tx.setWitnessSet(Serialization.TransactionWitnessSet.fromCore(witnesses));
  later.cbor = tx.toCbor();
  expect(Serialization.Transaction.fromCbor(Serialization.TxCBOR(later.cbor)).getId()).toBe(first.tx_hash);
  expect(later.cbor).not.toBe(first.cbor);
});

beforeEach(() => {
  db = new Dexie('test-repeated-cardano-confirmation');
  db.version(1).stores(walletDBSchema);
  getTransactionsCbor.mockReset();
  wallet = {
    chain: Blockchain.CARDANO, getDb: async () => db, api: { getTransactionsCbor },
    getLastSyncInfo: WalletBg.prototype.getLastSyncInfo, setAccountTransactions: WalletBg.prototype.setAccountTransactions,
  } as unknown as WalletBg;
  service = new SyncService(wallet);
});

afterEach(async () => { vi.restoreAllMocks(); await db.delete(); });

it('keeps the signed first confirmation when only the later inclusion is withdrawn', async () => {
  await wallet.setAccountTransactions([first]);
  await wallet.setAccountTransactions([later]);
  expect(await db.table('transactions').get(first.tx_hash)).toMatchObject(first);
  await service.handleRollback(first.absolute_slot);
  expect(await db.table('transactions').get(first.tx_hash)).toMatchObject(first);
  expect(await db.table('transactions').count()).toBe(1);
});

it('handles reversed batch order and accepts a genuine adoption after withdrawing both placements', async () => {
  await wallet.setAccountTransactions([later, { ...first, cbor: undefined }]);
  const thin = await db.table('transactions').get(first.tx_hash);
  expect(thin.block_hash).toBe(first.block_hash);
  expect(thin.cbor).toBeFalsy();
  getTransactionsCbor.mockResolvedValueOnce({ status: 200, data: [first] });
  await service.healMissingTxCbor();
  expect(await db.table('transactions').get(first.tx_hash)).toMatchObject(first);
  await service.handleRollback(first.absolute_slot - 1);
  expect(await db.table('transactions').count()).toBe(0);
  await wallet.setAccountTransactions([later]);
  expect(await db.table('transactions').get(first.tx_hash)).toMatchObject(later);
});

it('can correct an old fork after reconnect when the backend confirms the later placement', async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  await wallet.setAccountTransactions([first, later]);
  getTransactionsCbor.mockResolvedValueOnce({ status: 200, data: [] })
    .mockResolvedValueOnce({ status: 200, data: [later] });
  await service.healMissingTxCbor();
  expect(await db.table('transactions').get(first.tx_hash)).toMatchObject(first);
  clock.mockReturnValue(now + 121000);
  await service.healMissingTxCbor();
  expect(await db.table('transactions').get(first.tx_hash)).toMatchObject(later);
  expect(getTransactionsCbor.mock.calls).toEqual([[[first.tx_hash]], [[first.tx_hash]]]);
});

it('ignores a verification response for the second inclusion after it has been withdrawn', async () => {
  await wallet.setAccountTransactions([first, later]);
  let finish!: (response: unknown) => void;
  getTransactionsCbor.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const verification = service.healMissingTxCbor();
  await vi.waitFor(() => expect(getTransactionsCbor).toHaveBeenCalledWith([first.tx_hash]));
  await service.handleRollback(first.absolute_slot);
  finish({ status: 200, data: [later] });
  await verification;
  expect(await db.table('transactions').get(first.tx_hash)).toMatchObject(first);
});

it('retains every surviving candidate when a third inclusion is withdrawn during verification', async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const third = { ...later, block_hash: 'cd'.repeat(32), absolute_slot: later.absolute_slot + 1,
    block_height: later.block_height + 1 };
  await wallet.setAccountTransactions([first, later, third]);
  let finish!: (response: unknown) => void;
  getTransactionsCbor.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const verification = service.healMissingTxCbor();
  await vi.waitFor(() => expect(getTransactionsCbor).toHaveBeenCalledOnce());
  await service.handleRollback(later.absolute_slot);
  finish({ status: 200, data: [third] });
  await verification;
  expect(await db.table('transactions').get(first.tx_hash)).toMatchObject(first);
  clock.mockReturnValue(now + 121000);
  getTransactionsCbor.mockResolvedValueOnce({ status: 200, data: [third] });
  await service.healMissingTxCbor();
  expect(await db.table('transactions').get(first.tx_hash)).toMatchObject(first);
  clock.mockReturnValue(now + 242000);
  getTransactionsCbor.mockResolvedValueOnce({ status: 200, data: [later] });
  await service.healMissingTxCbor();
  expect(await db.table('transactions').get(first.tx_hash)).toMatchObject(later);
});

it('keeps original witnesses during a thin same-block refresh and an incomplete canonical reply', async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  await wallet.setAccountTransactions([first, later, { ...first, cbor: undefined, tx_timestamp: first.tx_timestamp + 2 }]);
  expect(await db.table('transactions').get(first.tx_hash)).toMatchObject(first);
  getTransactionsCbor.mockResolvedValueOnce({ status: 200, data: [{ ...later, absolute_slot: undefined }] });
  await service.healMissingTxCbor();
  expect(await db.table('transactions').get(first.tx_hash)).toMatchObject(first);
  clock.mockReturnValue(now + 121000);
  getTransactionsCbor.mockResolvedValueOnce({ status: 200, data: [first] });
  await service.healMissingTxCbor();
  expect(await db.table('transactions').get(first.tx_hash)).toMatchObject(first);
  clock.mockReturnValue(now + 242000);
  await service.healMissingTxCbor();
  expect(getTransactionsCbor).toHaveBeenCalledTimes(2);
});

it('resolves two offline fork blocks at the same slot from the canonical reply', async () => {
  const fork = { ...later, block_height: first.block_height, absolute_slot: first.absolute_slot,
    tx_timestamp: first.tx_timestamp };
  await wallet.setAccountTransactions([first, fork]);
  expect(await db.table('transactions').get(first.tx_hash)).toMatchObject(first);
  getTransactionsCbor.mockResolvedValueOnce({ status: 200, data: [fork] });
  await service.healMissingTxCbor();
  expect(await db.table('transactions').get(first.tx_hash)).toMatchObject(fork);
});
