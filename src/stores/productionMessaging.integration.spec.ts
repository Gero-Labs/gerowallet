import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isProxy, reactive, watch } from 'vue';

const env = vi.hoisted(() => ({
  context: 'background' as 'background' | 'browser',
  data: new Map<string, unknown>(),
  connect: undefined as undefined | ((port: chrome.runtime.Port) => void),
  disconnects: [] as (() => void)[],
  wire: [] as Record<string, unknown>[],
}));

vi.mock('@/utils/storageSync', () => ({ getContextType: () => env.context }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: async () => {}, disconnect: () => {} } }));
vi.mock('@/utils/debug', () => ({ debugLog: () => {} }));

/** Only Chrome's transport is simulated. Production stores, serializers,
 * subscriptions and persistence execute unchanged; no published-state replay,
 * store-message mock or direct assignment to the observed UI store is used. */
function connectPorts(): chrome.runtime.Port {
  const toWorker: ((message: unknown) => void)[] = [];
  const toPage: ((message: unknown) => void)[] = [];
  const onClose: (() => void)[] = [];
  let closed = false;
  const disconnect = () => {
    if (closed) return;
    closed = true;
    onClose.forEach(callback => callback());
  };
  const send = (listeners: ((message: unknown) => void)[], message: Record<string, unknown>) => {
    if (closed) throw new Error('Port disconnected');
    // Deliberately reject Vue proxies; JSON and chunk branches must both yield
    // detached data before crossing the transport boundary.
    const copy = structuredClone(message);
    env.wire.push(copy);
    listeners.forEach(callback => callback(copy));
  };
  const common = { name: 'store-sync', disconnect, onDisconnect: { addListener: (fn: () => void) => onClose.push(fn) } };
  const workerPort = {
    ...common,
    sender: { id: 'wallet-extension', url: 'chrome-extension://wallet-extension/index.html' },
    onMessage: { addListener: (fn: (m: unknown) => void) => toWorker.push(fn) },
    postMessage: (m: Record<string, unknown>) => send(toPage, m),
  } as unknown as chrome.runtime.Port;
  const pagePort = {
    ...common,
    onMessage: { addListener: (fn: (m: unknown) => void) => toPage.push(fn) },
    postMessage: (m: Record<string, unknown>) => send(toWorker, m),
  } as unknown as chrome.runtime.Port;
  env.disconnects.push(disconnect);
  env.connect?.(workerPort);
  return pagePort;
}

interface Graph {
  wallet: typeof import('./walletStore');
  messaging: typeof import('@/services/storeMessaging.service')['default'];
  background: typeof import('@/chrome/storeMessagingBg')['default'];
  cache: typeof import('@/utils/storeCache');
}
const graphs: Graph[] = [];
async function loadContext(context: typeof env.context) {
  env.context = context;
  vi.resetModules();
  const wallet = await import('./walletStore');
  const messaging = (await import('@/services/storeMessaging.service')).default;
  const background = (await import('@/chrome/storeMessagingBg')).default;
  const cache = await import('@/utils/storeCache');
  await wallet.hydrateWalletStore();
  const graph = { wallet, messaging, background, cache };
  graphs.push(graph);
  return graph;
}

beforeEach(() => {
  env.data.clear();
  env.wire.length = 0;
  env.disconnects.length = 0;
  env.connect = undefined;
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'wallet-extension', getURL: (path: string) => `chrome-extension://wallet-extension/${path}`,
      onConnect: { addListener: (fn: typeof env.connect) => { env.connect = fn; } },
      connect: connectPorts,
    },
    storage: { local: {
      get: async (keys: string | string[], callback?: (items: Record<string, unknown>) => void) => {
        const items = Object.fromEntries((Array.isArray(keys) ? keys : [keys])
          .filter(key => env.data.has(key)).map(key => [key, structuredClone(env.data.get(key))]));
        callback?.(items);
        return items;
      },
      set: async (items: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(structuredClone(items))) env.data.set(key, value);
      },
    } },
    alarms: { getAll: (callback: (alarms: unknown[]) => void) => callback([]), clear: () => {} },
  });
});

afterEach(async () => {
  for (const graph of graphs) graph.messaging.destroy();
  for (const graph of graphs) {
    await graph.wallet.flushWalletStorePersistence();
    graph.cache.resetStoreCacheForTest();
  }
  graphs.length = 0;
  await new Promise<void>(resolve => {
    const request = indexedDB.deleteDatabase('gero-store-cache');
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });
  vi.unstubAllGlobals();
});

describe('Vue3 production store and port synchronization', () => {
  it('broadcasts login/lock and wallet replacement to two contexts, then persists a restart', async () => {
    const worker = await loadContext('background');
    const options = await loadContext('browser');
    const sidepanel = await loadContext('browser');
    const surfaces = [options, sidepanel];
    await vi.waitFor(() => expect(worker.background.getConnectionCount()).toBe(2));
    const changes: unknown[] = [];
    const stop = watch(() => (options.wallet.walletStore.tokens as Record<string, unknown>)['asset'], value => changes.push(value), { flush: 'sync' });

    worker.wallet.default.setLoggedWallet({ id: 1, chain: 'Cardano', network: 'Preprod' });
    worker.wallet.default.setLocked(false);
    worker.wallet.default.setTokens({ asset: { quantity: '10' } });
    worker.wallet.default.setTransactions([{ tx_hash: 'wallet-one-history' }]);
    await vi.waitFor(() => {
      for (const surface of surfaces) {
        expect(surface.wallet.walletStore.loggedWallet.id).toBe(1);
        expect(surface.wallet.walletStore.tokens).toEqual({ asset: { quantity: '10' } });
      }
    });
    expect(changes.length).toBeGreaterThan(0);
    worker.wallet.default.setLocked(true);
    for (const surface of surfaces) expect(surface.wallet.walletStore.isLocked).toBe(true);

    worker.wallet.default.clearForWalletSwitch();
    worker.wallet.default.setLoggedWallet({ id: 2, chain: 'Bitcoin', network: 'Testnet' });
    for (const surface of surfaces) {
      expect(surface.wallet.walletStore.loggedWallet.id).toBe(2);
      expect(surface.wallet.walletStore.loggedWallet.network).toBe('Testnet');
      expect(surface.wallet.walletStore.transactions).toEqual([]);
      expect(surface.wallet.walletStore.tokens).toEqual({});
    }
    await worker.wallet.flushWalletStorePersistence();
    surfaces.forEach(surface => surface.messaging.destroy());
    worker.messaging.destroy();
    const restarted = await loadContext('background');
    const reopened = await loadContext('browser');
    expect(restarted.wallet.walletStore.loggedWallet.id).toBe(2);
    expect(restarted.wallet.walletStore.isLocked).toBe(true);
    await vi.waitFor(() => expect(reopened.wallet.walletStore.loggedWallet.id).toBe(2));
    expect(reopened.wallet.walletStore.isLocked).toBe(true);
    expect(reopened.wallet.walletStore.transactions).toEqual([]);
    expect(reopened.wallet.walletStore.tokens).toEqual({});
    stop();
  });

  it('detaches nested proxies before actual port delivery and never recreates a destroyed subscription', async () => {
    const worker = await loadContext('background');
    const browser = await loadContext('browser');
    const received: Record<string, unknown>[] = [];
    browser.messaging.subscribe('proxy-check', update => received.push(update));
    await vi.waitFor(() => expect(worker.background.getConnectionCount()).toBe(1));
    const update = reactive({ entries: [{ amount: '2', bytes: new Uint8Array([1, 2]) }] });
    worker.background.broadcastUpdate('proxy-check', update);
    expect(received).toHaveLength(1);
    expect(isProxy(received[0])).toBe(false);
    expect(isProxy((received[0]['entries'] as unknown[])[0])).toBe(false);
    update.entries[0].amount = '3';
    expect((received[0]['entries'] as { amount: string }[])[0].amount).toBe('2');
    browser.messaging.destroy();
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(worker.background.getConnectionCount()).toBe(0);
    worker.background.broadcastUpdate('proxy-check', { entries: [] });
    expect(received).toHaveLength(1);
  });
});

/** What the worker sent a page for walletStore: values by field, and the fields named by reference. */
function walletStoreToPage() {
  const values: string[] = [];
  const refs: string[] = [];
  for (const message of env.wire) {
    if (message['storeName'] !== 'walletStore') continue;
    if (message['type'] === 'STORE_UPDATE') values.push(...Object.keys(message['updates'] as object));
    if (message['type'] === 'STORE_REFS') refs.push(...Object.keys(message['refs'] as object));
  }
  return { values, refs };
}

describe('walletStore bulk fields over the port', () => {
  it('clears a restored balance on a connected page when the resumed account has no database row', async () => {
    const before = await loadContext('background');
    before.wallet.default.setLoggedWallet({ id: 1, chain: 'Cardano', network: 'Preprod' });
    before.wallet.default.setAccount({
      id: 1, walletId: 1, active: true, active_epoch: 1, controlled_amount: '5000000',
      drep_id: '', pool_id: '', reserves_sum: '0', rewards_sum: '0', treasury_sum: '0',
      withdrawable_amount: '0', withdrawals_sum: '0',
    });
    await before.wallet.flushWalletStorePersistence();

    const worker = await loadContext('background');
    const { AccountLoader } = await import('@/db/loaders/walletLoader');
    const { default: Dexie } = await import('dexie');
    const db = new Dexie('resumed-account-spec');
    db.version(1).stores({ account: 'id, walletId' });
    const loader = new AccountLoader(async () => db, 1);
    try {
      const page = await loadContext('browser');
      await vi.waitFor(() => expect(page.wallet.walletStore.account?.controlled_amount).toBe('5000000'));
      worker.wallet.default.resumeRestoredWallet();
      await loader.load();
      expect(page.wallet.walletStore.account).toBeNull();
      expect(worker.wallet.walletStore.account).toBeNull();
    } finally {
      loader.unsubscribe();
      await db.delete();
    }
  });

  it('a page that opens on a running worker reads them from the store cache, not the port', async () => {
    const worker = await loadContext('background');
    worker.wallet.default.setLoggedWallet({ id: 1, chain: 'Cardano', network: 'Preprod' });
    worker.wallet.default.setTransactions([{ tx_hash: 'a' }, { tx_hash: 'b' }]);
    worker.wallet.default.setTokens({ asset: { quantity: '10' } });
    await worker.wallet.flushWalletStorePersistence();
    env.wire.length = 0;

    const page = await loadContext('browser');
    await vi.waitFor(() => expect(walletStoreToPage().refs).toEqual(expect.arrayContaining(['transactions', 'tokens'])));
    expect(page.wallet.walletStore.transactions).toEqual([{ tx_hash: 'a' }, { tx_hash: 'b' }]);
    expect(page.wallet.walletStore.tokens).toEqual({ asset: { quantity: '10' } });
    expect(page.wallet.walletStore.loggedWallet.id).toBe(1);
    const { values } = walletStoreToPage();
    expect(values).toContain('loggedWallet');
    expect(values).not.toContain('transactions');
    expect(values).not.toContain('tokens');
  });

  it('a value not written to the cache yet goes over the port', async () => {
    const worker = await loadContext('background');
    worker.wallet.default.setLoggedWallet({ id: 1, chain: 'Cardano', network: 'Preprod' });
    worker.wallet.default.setTransactions([{ tx_hash: 'pending-write' }]);
    env.wire.length = 0;

    const page = await loadContext('browser');
    await vi.waitFor(() => expect(page.wallet.walletStore.transactions).toEqual([{ tx_hash: 'pending-write' }]));
    expect(walletStoreToPage().values).toContain('transactions');
    expect(walletStoreToPage().refs).not.toContain('transactions');
  });

  it('a page whose cache cannot give the named copy asks the worker for it', async () => {
    const worker = await loadContext('background');
    worker.wallet.default.setLoggedWallet({ id: 1, chain: 'Cardano', network: 'Preprod' });
    worker.wallet.default.setTransactions([{ tx_hash: 'cached' }]);
    await worker.wallet.flushWalletStorePersistence();
    await worker.cache.deleteStoreCacheScope('1');
    env.wire.length = 0;

    const page = await loadContext('browser');
    await vi.waitFor(() => expect(page.wallet.walletStore.transactions).toEqual([{ tx_hash: 'cached' }]));
    expect(env.wire).toContainEqual(expect.objectContaining({ type: 'STORE_FETCH', storeName: 'walletStore', fields: expect.arrayContaining(['transactions']) }));
  });

  it('a bulk field set again with the same content is not sent again; small fields always are', async () => {
    const worker = await loadContext('background');
    const page = await loadContext('browser');
    await vi.waitFor(() => expect(worker.background.getConnectionCount()).toBe(1));
    worker.wallet.default.setLoggedWallet({ id: 1, chain: 'Cardano', network: 'Preprod' });
    env.wire.length = 0;

    worker.wallet.default.setTokens({ asset: { quantity: '10' } });
    worker.wallet.default.setTokens({ asset: { quantity: '10' } });
    worker.wallet.default.setSyncing(false);
    worker.wallet.default.setSyncing(false);
    expect(walletStoreToPage().values.filter(field => field === 'tokens')).toHaveLength(1);
    expect(walletStoreToPage().values.filter(field => field === 'isSyncing')).toHaveLength(2);

    worker.wallet.default.setTokens({ asset: { quantity: '11' } });
    expect(walletStoreToPage().values.filter(field => field === 'tokens')).toHaveLength(2);
    expect(page.wallet.walletStore.tokens).toEqual({ asset: { quantity: '11' } });
  });

  it('a page that opens just after login set the same data again still reads it from the cache', async () => {
    const worker = await loadContext('background');
    worker.wallet.default.setLoggedWallet({ id: 1, chain: 'Cardano', network: 'Preprod' });
    worker.wallet.default.setTransactions([{ tx_hash: 'a' }]);
    await worker.wallet.flushWalletStorePersistence();
    worker.wallet.default.setTransactions([{ tx_hash: 'a' }]);
    env.wire.length = 0;

    const page = await loadContext('browser');
    await vi.waitFor(() => expect(walletStoreToPage().refs).toContain('transactions'));
    expect(walletStoreToPage().values).not.toContain('transactions');
    expect(page.wallet.walletStore.transactions).toEqual([{ tx_hash: 'a' }]);
  });

  it('a restarted worker logging the same wallet back in does not resend what it restored', async () => {
    const before = await loadContext('background');
    before.wallet.default.setLoggedWallet({ id: 1, chain: 'Cardano', network: 'Preprod' });
    before.wallet.default.setTransactions([{ tx_hash: 'a' }]);
    before.wallet.default.setTokens({ asset: { quantity: '10' } });
    await before.wallet.flushWalletStorePersistence();

    const restarted = await loadContext('background');
    const page = await loadContext('browser');
    await vi.waitFor(() => expect(page.wallet.walletStore.transactions).toEqual([{ tx_hash: 'a' }]));
    env.wire.length = 0;

    // Login reads the same history and holdings back from the wallet's database.
    restarted.wallet.default.resumeRestoredWallet();
    restarted.wallet.default.setTransactions([{ tx_hash: 'a' }]);
    restarted.wallet.default.setTokens({ asset: { quantity: '10' } });
    expect(walletStoreToPage().values).toEqual([]);
    expect(page.wallet.walletStore.transactions).toEqual([{ tx_hash: 'a' }]);

    restarted.wallet.default.setTransactions([{ tx_hash: 'a' }, { tx_hash: 'b' }]);
    expect(walletStoreToPage().values).toEqual(['transactions']);
    expect(page.wallet.walletStore.transactions).toEqual([{ tx_hash: 'a' }, { tx_hash: 'b' }]);
  });

  it('a resumed Cardano login empties another chain\'s fields read back from chrome.storage.local', async () => {
    const before = await loadContext('background');
    before.wallet.default.setLoggedWallet({ id: 1, chain: 'Cardano', network: 'Preprod' });
    before.wallet.default.setTransactions([{ tx_hash: 'a' }]);
    await before.wallet.flushWalletStorePersistence();
    // A content script rewrote the compact record while the worker was down.
    const record = env.data.get('walletStore') as Record<string, unknown>;
    env.data.set('walletStore', { ...record, bitcoinBalance: { available: '5', total: '5', locked: '0' } });

    const restarted = await loadContext('background');
    expect(restarted.wallet.walletStore.bitcoinBalance).toEqual({ available: '5', total: '5', locked: '0' });
    restarted.wallet.default.resumeRestoredWallet();
    expect(restarted.wallet.walletStore.bitcoinBalance).toEqual({ available: 0n, total: 0n, locked: 0n });
    expect(restarted.wallet.walletStore.transactions).toEqual([{ tx_hash: 'a' }]);
  });

  it('a page that missed a wallet switch never shows the new wallet with the old wallet\'s data', async () => {
    const worker = await loadContext('background');
    worker.wallet.default.setLoggedWallet({ id: 1, chain: 'Cardano', network: 'Preprod' });
    worker.wallet.default.setTransactions([{ tx_hash: 'wallet-1' }]);
    worker.wallet.default.setTokens({ 'asset-1': { quantity: '1' } });
    await worker.wallet.flushWalletStorePersistence();
    const page = await loadContext('browser');
    await vi.waitFor(() => expect(page.wallet.walletStore.transactions).toEqual([{ tx_hash: 'wallet-1' }]));

    // The page's port drops (the worker restarted, or the page slept) while the worker switches wallet.
    env.disconnects.forEach(disconnect => disconnect());
    worker.wallet.default.clearForWalletSwitch();
    worker.wallet.default.setLoggedWallet({ id: 2, chain: 'Cardano', network: 'Preprod' });
    worker.wallet.default.setTransactions([{ tx_hash: 'wallet-2' }]);
    worker.wallet.default.setTokens({ 'asset-2': { quantity: '2' } });
    await worker.wallet.flushWalletStorePersistence();

    const mixed: string[] = [];
    watch(
      () => [page.wallet.walletStore.loggedWallet?.id, page.wallet.walletStore.transactions, page.wallet.walletStore.tokens] as const,
      ([id, transactions, tokens]) => {
        if (id !== 2) return;
        if (JSON.stringify(transactions).includes('wallet-1')) mixed.push('transactions');
        if (JSON.stringify(tokens).includes('asset-1')) mixed.push('tokens');
      },
      { flush: 'sync', deep: true },
    );
    env.wire.length = 0;
    await page.messaging.reconnect();
    await vi.waitFor(() => expect(page.wallet.walletStore.transactions).toEqual([{ tx_hash: 'wallet-2' }]));
    expect(page.wallet.walletStore.tokens).toEqual({ 'asset-2': { quantity: '2' } });
    expect(walletStoreToPage().refs).toEqual(expect.arrayContaining(['transactions', 'tokens']));
    expect(mixed).toEqual([]);
  });
});

function historyFixture() {
  return Array.from({ length: 5000 }, (_, i) => ({
    id: i.toString(16).padStart(64, '0'), tx_timestamp: 1700000000 + i,
    cbor: 'ff'.repeat(256), pending: false, ada: i, assets: [{ unit: 'lovelace', quantity: BigInt(i) }],
    utxo: { inputs: [{ index: i, address: 'a'.repeat(56) }], outputs: [
      { address: 'b'.repeat(56), amount: [{ unit: 'lovelace', quantity: '10' }] },
    ] },
    body: { fee: 170000n, outputs: [{ value: { assets: new Map([['abc', BigInt(i)]]) } }] },
  }));
}

// Count the synchronous delivery work only. Persistence has a separate debounce and flush.
function conversionsDuring(send: () => void) {
  const encode = vi.spyOn(JSON, 'stringify');
  const decode = vi.spyOn(JSON, 'parse');
  try {
    send();
    return { stringify: encode.mock.calls.length, parse: decode.mock.calls.length };
  } finally {
    encode.mockRestore();
    decode.mockRestore();
  }
}

describe('store encoding costs', () => {
  it.each([0, 1, 3])('encodes a 5 MB history once for %i connected pages and never for none', async count => {
    const worker = await loadContext('background');
    worker.wallet.default.setLoggedWallet({ id: 1, chain: 'Cardano', network: 'Preprod' });
    await worker.wallet.flushWalletStorePersistence();
    const rows = historyFixture();
    const expected = JSON.stringify({ transactions: rows }, worker.wallet.serializeValue);
    expect(expected).toHaveLength(5015578);
    // Even connected pages without a subscription still hear live broadcasts.
    for (let i = 0; i < count; i++) connectPorts();
    const costs = conversionsDuring(() => worker.wallet.default.setTransactions(rows));
    expect(costs).toEqual({ stringify: count ? 1 : 0, parse: count ? 1 : 0 });
    const messages = env.wire.filter(m => m['type'] === 'STORE_UPDATE');
    expect(messages).toHaveLength(count);
    for (const message of messages) expect(JSON.stringify(message['updates'])).toBe(expected);
    await worker.wallet.flushWalletStorePersistence();
    if (!count) {
      expect(conversionsDuring(() => worker.wallet.default.setTransactions([{ id: 'latest' }]))).toEqual({ stringify: 0, parse: 0 });
      await worker.wallet.flushWalletStorePersistence();
      const page = await loadContext('browser');
      await vi.waitFor(() => expect(page.wallet.walletStore.transactions).toEqual([{ id: 'latest' }]));
    }
  });

  it('uses the same detached JSON boundary for reactive collections and chunked history', async () => {
    const worker = await loadContext('background');
    connectPorts();
    const record = reactive({ holdings: new Map([['a', 19n]]), tags: new Set(['one', 'two']) });
    worker.wallet.default.setTokens({ record });
    record.holdings.set('a', 99n);
    expect(env.wire.at(-1)?.['updates']).toEqual({ tokens: { record: { holdings: { a: '19' }, tags: ['one', 'two'] } } });
    env.wire.length = 0;
    const huge = [{ id: 'chunk', value: 11n, body: 'a'.repeat(16 * 1024 * 1024) }];
    const costs = conversionsDuring(() => worker.wallet.default.setTransactions(huge));
    expect(costs).toEqual({ stringify: 1, parse: 0 });
    expect(env.wire.map(m => m['chunkIndex'])).toEqual([0, 1, 2]);
    expect(new Set(env.wire.map(m => m['updateId'])).size).toBe(1);
    const combined = env.wire.map(m => m['data']).join('');
    expect(combined).toBe(JSON.stringify({ transactions: huge }, worker.wallet.serializeValue));
  });

  it('keeps ordinary fields alongside encoded bulk data and sends them even when the bulk value repeats', async () => {
    const worker = await loadContext('background');
    connectPorts();
    const programmableTokens = { 'asset"1': { quantity: 23n } };
    worker.wallet.default.setProgrammableTokens(programmableTokens, '900', '20');
    worker.wallet.default.setProgrammableTokens(programmableTokens, '800', '10');
    const updates = env.wire.map(m => m['updates'] as Record<string, unknown>).filter(m => 'programmableLockedLovelace' in m);
    expect(updates).toEqual([
      { programmableTokens: { 'asset"1': { quantity: '23' } }, programmableLockedLovelace: '900', programmableLockedLovelaceOutsideStake: '20' },
      { programmableLockedLovelace: '800', programmableLockedLovelaceOutsideStake: '10' },
    ]);
  });

  it('delivers an older value again after a disconnected update and a new snapshot', async () => {
    const worker = await loadContext('background');
    const connection = connectPorts();
    worker.wallet.default.setTokens({ first: 1 });
    connection.disconnect();
    worker.wallet.default.setTokens({ second: 2 });
    const page = await loadContext('browser');
    await vi.waitFor(() => expect(page.wallet.walletStore.tokens).toEqual({ second: 2 }));
    worker.wallet.default.setTokens({ first: 1 });
    expect(page.wallet.walletStore.tokens).toEqual({ first: 1 });
  });
});
