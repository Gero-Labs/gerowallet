// Deleting a wallet must leave nothing of it on this device, including the
// data kept outside its `wallets` row and `wallet-{id}` database: the
// encrypted Strike API key and the cached display state in gero-store-cache.
// Real (in-memory) IndexedDB, because deleteWallet lives next to the other
// gero-db functions it calls.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Blockchain, Network, Theme } from '@/models/types';
import { createNewWallet, deleteWallet } from '@/db/gero-db';
import { getPrivate, setPrivate } from '@/utils/privateStore';
import { readStoreCache, writeStoreCache } from '@/utils/storeCache';

// Fixed test vector, never used to hold funds.
const MNEMONIC = 'test walk nut penalty hip pave soap entry language right filter choice';
const PASSWORD = 'Test-Password-1!';

let local: Record<string, unknown>;

beforeEach(() => {
  local = {};
  vi.stubGlobal('chrome', {
    runtime: { id: 'test-ext' },
    storage: {
      local: {
        get: async (key: string) => ({ [key]: local[key] }),
        set: async (items: Record<string, unknown>) => { Object.assign(local, items); },
        remove: async (key: string | string[]) => { for (const k of [key].flat()) delete local[k]; },
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('deleteWallet leftovers', () => {
  it("removes the wallet's Strike key and its cached store fields, and nobody else's", async () => {
    const id = await createNewWallet('Doomed', 'icon', Theme.GERO, MNEMONIC, PASSWORD, Blockchain.CARDANO, Network.MAINNET);
    const other = id + 1000;
    local[`strike_keys_${id}`] = { publicKey: 'pk', privateKeyEncrypted: 'blob' };
    local[`strike_keys_${other}`] = { publicKey: 'pk2', privateKeyEncrypted: 'blob2' };
    await writeStoreCache([
      { key: 'walletStore.transactions', scope: String(id), json: '[1]', savedAt: 1 },
      { key: 'walletStore.utxos', scope: String(id), json: '[2]', savedAt: 1 },
      { key: 'networkStore.assets', scope: String(other), json: '[3]', savedAt: 1 },
    ]);

    await deleteWallet(id);

    expect(local[`strike_keys_${id}`]).toBeUndefined();
    expect(local[`strike_keys_${other}`]).toBeDefined();
    const left = await readStoreCache(['walletStore.transactions', 'walletStore.utxos', 'networkStore.assets']);
    expect([...left.keys()]).toEqual(['networkStore.assets']);
  });

  // The connector is told of a deletion by a message (AGENT_WALLET_REMOVED), which can be lost.
  // A wallet id comes back for the next PassKey wallet, so what is kept under the id must go with
  // the record whether or not that message arrived.
  it("removes the wallet's assistant records and preserves every other wallet's records", async () => {
    const id = await createNewWallet('Doomed', 'icon', Theme.GERO, MNEMONIC, PASSWORD, Blockchain.CARDANO, Network.PREPROD);
    const other = id + 1000;
    await setPrivate('agentPairing:deadbeef', { walletIds: [id] });
    await setPrivate('agentActivity:deadbeef', []);
    await setPrivate('agentPairing:cafecafe', { walletIds: [other] });
    await setPrivate('agentActivity:cafecafe', []);
    await setPrivate('agentAccess:lock', { walletId: other });
    for (const wallet of [id, other]) {
      await setPrivate(`agentAccess:purchase:${wallet}`, { txId: 'ab'.repeat(32), merchant: 'merchant.example', state: 'settled' });
      await setPrivate(`agentAccess:purchaseLimit:${wallet}`, '5000000');
      // What is on record about the wallet's stored history (historyCheckpoint.ts).
      await setPrivate(`historyCheckpoint:${wallet}`, 'broken');
    }

    await deleteWallet(id);

    expect(await getPrivate(`agentAccess:purchase:${id}`)).toBeUndefined();
    expect(await getPrivate(`agentAccess:purchaseLimit:${id}`)).toBeUndefined();
    expect(await getPrivate(`agentAccess:purchase:${other}`)).toBeDefined();
    expect(await getPrivate(`agentAccess:purchaseLimit:${other}`)).toBe('5000000');
    // The next wallet to take this id starts with no hole on record.
    expect(await getPrivate(`historyCheckpoint:${id}`)).toBeUndefined();
    expect(await getPrivate(`historyCheckpoint:${other}`)).toBe('broken');
    expect(await getPrivate('agentPairing:deadbeef')).toBeUndefined();
    expect(await getPrivate('agentActivity:deadbeef')).toBeUndefined();
    expect(await getPrivate('agentPairing:cafecafe')).toEqual({ walletIds: [other] });
    expect(await getPrivate('agentActivity:cafecafe')).toEqual([]);
    expect(await getPrivate('agentAccess:lock')).toEqual({ walletId: other });
  });

  it("removes the wallet's silent payment scan key and found outputs, and nobody else's", async () => {
    const id = await createNewWallet('Doomed BTC', 'icon', Theme.GERO, MNEMONIC, PASSWORD, Blockchain.BITCOIN, Network.TESTNET);
    const other = id + 1000;
    for (const wallet of [id, other]) {
      await setPrivate(`btcSilentPayments:${wallet}`, { scanKey: '01'.repeat(32) });
      await setPrivate(`btcSilentPayments:${wallet}:outputs`, [{ tweak: '02'.repeat(32) }]);
    }

    await deleteWallet(id);

    expect(await getPrivate(`btcSilentPayments:${id}`)).toBeUndefined();
    expect(await getPrivate(`btcSilentPayments:${id}:outputs`)).toBeUndefined();
    expect(await getPrivate(`btcSilentPayments:${other}`)).toBeDefined();
    expect(await getPrivate(`btcSilentPayments:${other}:outputs`)).toBeDefined();
  });
});
