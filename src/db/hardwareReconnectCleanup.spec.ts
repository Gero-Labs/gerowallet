// 2.8.3 kept a hardware wallet's "reconnect later" reminder in the app database's `config`
// table: names, device, network and public account keys read from an imported backup file.
// From 2.8.4 nothing read from an imported file is kept, and every open deletes what an
// earlier version left. Runs against a real (in-memory) IndexedDB.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, expect, it, vi } from 'vitest';
import { geroDBSchema, geroDBVersion, geroWalletDbName } from '@/db/schema';

const REMINDER = 'gero.hardwareReconnect.v1';
const reminder = {
  key: REMINDER,
  value: {
    id: 7,
    name: 'Offline Ledger',
    chain: 'Cardano',
    network: 'Mainnet',
    type: 'Ledger',
    kind: 'hardware',
    accounts: [{ id: 7, name: 'Offline Ledger', accountIndex: 0, publicKey: 'xpub1synthetic' }],
  },
};

async function seed(rows: object[]): Promise<void> {
  const db = new Dexie(geroWalletDbName);
  db.version(geroDBVersion).stores(geroDBSchema);
  await db.open();
  await db.table('config').bulkAdd(rows);
  db.close();
}

async function openFresh() {
  vi.resetModules(); // a fresh getDb(): a new open of the same database
  return (await import('@/db/gero-db')).getDb();
}

describe('hardware reconnect reminders from 2.8.3', () => {
  it('are deleted when the database opens; other settings stay', async () => {
    await seed([reminder, { ...reminder }, { key: 'walletListBalances', value: false }]);
    const db = await openFresh();
    expect(await db.table('config').where('key').equals(REMINDER).count()).toBe(0);
    expect((await db.table('config').where('key').equals('walletListBalances').first())?.value).toBe(false);
  });

  it('written later by an older context are deleted on the next open', async () => {
    const db = await openFresh();
    await db.table('config').add(reminder);
    expect(await db.table('config').where('key').equals(REMINDER).count()).toBe(1);
    const reopened = await openFresh();
    expect(await reopened.table('config').where('key').equals(REMINDER).count()).toBe(0);
  });
});
