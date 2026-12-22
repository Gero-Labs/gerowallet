import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire: requireFrom } = await import('node:module');
  const { Buffer } = requireFrom(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});

import * as bitcoin from 'bitcoinjs-lib';
import { getPrivate, resetPrivateStoreForTest, setPrivate } from '@/utils/privateStore';
import { MAX_SEND_RECORDS, SEND_RECORD_TTL_MS, dropConfirmedSends, readSendRecords, recordSend } from './sendRecords';
import { removeBitcoinSendRecords, sendRecordsKey } from './sendRecordStorage';

// The private store keeps its data between tests: each test takes a wallet of its own
let WALLET = 0;
beforeEach(() => {
  resetPrivateStoreForTest();
  WALLET++;
});

function send(n: number, value = 1000) {
  const tx = new bitcoin.Transaction();
  tx.addInput(Buffer.alloc(32, 1), n);
  tx.addOutput(Buffer.from('0014' + '11'.repeat(20), 'hex'), value);
  return { txid: tx.getId(), network: 'Testnet', txHex: tx.toHex(), psbtHex: 'aabb', silentPayment: false };
}

describe('Bitcoin send records', () => {
  it('keeps a send under the id of its own bytes, newest first', async () => {
    await recordSend(WALLET, send(1), 10);
    await recordSend(WALLET, send(2), 20);
    expect(await readSendRecords(WALLET, 30)).toEqual([{ ...send(2), createdAt: 20 }, { ...send(1), createdAt: 10 }]);
  });

  it('drops the older record of a send that spent the same coin', async () => {
    await recordSend(WALLET, send(1), 10);
    await recordSend(WALLET, send(2), 15);
    await recordSend(WALLET, send(1, 900), 20);
    expect((await readSendRecords(WALLET, 30)).map((r) => r.txid)).toEqual([send(1, 900).txid, send(2).txid]);
  });

  it('loses none of two sends recorded at the same time', async () => {
    await Promise.all([recordSend(WALLET, send(1)), recordSend(WALLET, send(2))]);
    expect(await readSendRecords(WALLET)).toHaveLength(2);
  });

  it('forgets a confirmed send, an expired one, and everything with the wallet', async () => {
    await recordSend(WALLET, send(1), 10);
    await recordSend(WALLET, send(2), 20);
    await dropConfirmedSends(WALLET, (txid) => txid === send(1).txid, 30);
    expect((await readSendRecords(WALLET, 30)).map((r) => r.txid)).toEqual([send(2).txid]);
    expect(await readSendRecords(WALLET, 20 + SEND_RECORD_TTL_MS)).toEqual([]);
    await removeBitcoinSendRecords(WALLET);
    expect(await getPrivate(sendRecordsKey(WALLET))).toBeUndefined();
  });

  it('ignores a stored value that is not a record, and keeps at most the newest', async () => {
    await setPrivate(sendRecordsKey(WALLET), [{ txid: 'x' }, null, { ...send(1), createdAt: Date.now() }]);
    expect(await readSendRecords(WALLET)).toHaveLength(1);
    for (let i = 2; i < MAX_SEND_RECORDS + 5; i++) await recordSend(WALLET, send(i));
    const kept = await readSendRecords(WALLET);
    expect(kept).toHaveLength(MAX_SEND_RECORDS);
    expect(kept[0].txid).toBe(send(MAX_SEND_RECORDS + 4).txid);
  });
});
