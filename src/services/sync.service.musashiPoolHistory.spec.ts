import 'fake-indexeddb/auto';
import { Serialization } from '@cardano-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WalletBg } from '@/chrome/walletBg';
import { Blockchain, WalletType } from '@/models/types';
import { decodeConfirmedTransaction } from '@/shared/utils/confirmedTransaction';
import bytes from './__tests__/fixtures/musashi-w42-9872.tx?raw';

const cbor = bytes.trim();
const txHash = '03d82d7ec17a251eb73f1653005e03d5b64dfc03ef8dd307facfc914599ba14a';
const blockHash = 'a9915f64b666a70f3ebb390c09b938d3447ad6312bee7dbdba295667d528e5d2';
const address = 'addr_test1qpzd5fwqca7arcnucvkpz42cmq0whl763uvw4lnh4rv3wsdcav3fykvehsmepyegthf3uyqygj5n4rmgnh0mu380fh6s9z0qj6';

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('confirmed Musashi w42 pool registration', () => {
  it('binds the signed envelope to the original body hash', () => {
    expect(cbor.length).toBe(932 * 2);
    expect(decodeConfirmedTransaction(cbor, txHash).id).toBe(txHash);
    expect(() => decodeConfirmedTransaction(cbor, 'ff'.repeat(32))).toThrow();
    expect(() => decodeConfirmedTransaction(cbor.slice(0, -2), txHash)).toThrow();
    expect(() => decodeConfirmedTransaction(cbor + '00', txHash)).toThrow();
    const frame = new Serialization.CborReader(Serialization.TxCBOR(cbor));
    frame.readStartArray();
    const body = Buffer.from(frame.readEncodedValue()).toString('hex');
    expect(() => decodeConfirmedTransaction(body, txHash)).toThrow();
    expect(() => decodeConfirmedTransaction('83' + body + '01f6', txHash)).toThrow();
  });

  it('preserves the signed bytes and provider UTxO through wallet history repair and rollback', async () => {
    vi.stubGlobal('chrome', {
      alarms: { getAll: (cb: (rows: unknown[]) => void) => cb([]), clear: vi.fn(), create: vi.fn(),
        onAlarm: { addListener: vi.fn(), removeListener: vi.fn() } },
      storage: { local: { set: vi.fn(), get: vi.fn() } }, runtime: {},
    });
    const wallet = new WalletBg({ id: 987286, name: 'W42 watch', chain: Blockchain.CARDANO,
      network: 'Preprod', type: WalletType.Watch, watchAddress: address });
    const db = await wallet.getDb();
    try {
      const placement = { id: txHash, tx_hash: txHash, block_hash: blockHash, absolute_slot: 201628, block_height: 9872 };
      const utxo = { inputs: [], outputs: [{ address, output_index: 0, amount: [{ unit: 'lovelace', quantity: '9497790279' }] }] };
      await db.table('transactions').put(placement);
      vi.spyOn(wallet.api.axiosInstance, 'post').mockResolvedValue({ status: 200, data: [{ ...placement, cbor, utxo }] });
      await wallet.syncService.healMissingTxCbor();
      expect(await db.table('transactions').get(txHash)).toMatchObject({ ...placement, cbor, utxo });
      await wallet.syncService.handleRollback(201610);
      expect(await db.table('transactions').get(txHash)).toBeUndefined();
    } finally {
      await db.delete();
    }
  });
});
