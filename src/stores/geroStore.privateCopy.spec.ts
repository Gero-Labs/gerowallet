// geroStore keeps two copies of the wallet list a page reads at start: the
// chrome.storage.local record, without account keys (a content script can read it),
// and the private copy in the extension's IndexedDB, with them (privateStore.ts).
// The private copy is written first, as StorePersister.write() does, and a failed
// write of it is tried again: a page prefers it over the chrome.storage list.
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

const env = vi.hoisted(() => {
  const data = new Map<string, unknown>();
  const privateData = new Map<string, unknown>();
  const log: string[] = [];
  const local = {
    get: (key: string | string[], cb?: (r: Record<string, unknown>) => void) => {
      const out: Record<string, unknown> = {};
      for (const k of typeof key === 'string' ? [key] : key) {
        if (data.has(k)) out[k] = JSON.parse(JSON.stringify(data.get(k)));
      }
      if (cb) cb(out);
      return Promise.resolve(out);
    },
    set: async (items: Record<string, unknown>) => {
      Object.entries(items).forEach(([k, v]) => {
        log.push(`chrome:${k}`);
        data.set(k, JSON.parse(JSON.stringify(v)));
      });
    },
  };
  (globalThis as unknown as { chrome: unknown }).chrome = { storage: { local }, runtime: {} };
  return {
    data,
    privateData,
    log,
    context: 'background' as 'background' | 'browser',
    failPrivateWrites: 0,
    failPrivateReads: false,
    /** Private writes that never settle until released: a hung IndexedDB. */
    hangPrivateWrites: 0,
    hung: [] as Array<() => void>,
    /** Private reads that do not settle until released: an IndexedDB that does not answer. */
    hangPrivateReads: false,
    hungReads: [] as Array<() => void>,
  };
});

vi.mock('@/utils/storageSync', () => ({ getContextType: () => env.context }));
vi.mock('@/chrome/storeMessagingBg', () => ({ default: { registerSnapshot: vi.fn(), registerBulkSnapshot: vi.fn(), broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/utils/privateStore', () => ({
  getPrivate: async (key: string) => {
    if (env.failPrivateReads) throw new Error('IndexedDB unavailable');
    if (env.hangPrivateReads) await new Promise<void>((resolve) => env.hungReads.push(resolve));
    return env.privateData.has(key) ? JSON.parse(JSON.stringify(env.privateData.get(key))) : undefined;
  },
  setPrivate: async (key: string, value: unknown) => {
    if (env.hangPrivateWrites > 0) {
      env.hangPrivateWrites--;
      const settled = JSON.parse(JSON.stringify(value));
      return new Promise<void>((resolve) => env.hung.push(() => {
        env.log.push(`private:${key}`);
        env.privateData.set(key, settled);
        resolve();
      }));
    }
    if (env.failPrivateWrites > 0) {
      env.failPrivateWrites--;
      throw new Error('IndexedDB unavailable');
    }
    env.log.push(`private:${key}`);
    env.privateData.set(key, JSON.parse(JSON.stringify(value)));
  },
}));

const OWN_WALLETS_KEY = 'store:geroStore.wallets';
const HARDWARE = {
  id: 2, name: 'Ledger', chain: 'Cardano', network: 'Preprod', type: 'Ledger', publicKey: 'xpub-hw',
  keys: [{ chainCode: 'cd'.repeat(32), path: "m/1852'/1815'/0'", publicKey: 'ab'.repeat(32) }],
};
const SOFTWARE = { id: 1, name: 'Main', chain: 'Cardano', network: 'Preprod', publicKey: 'xpub-real', encryptedPrivateKey: 'SEALED' };

/** A fresh module graph: a restarted worker, or a newly opened page. Timers are faked after the import. */
async function load(context: 'background' | 'browser') {
  vi.useRealTimers();
  env.context = context;
  vi.resetModules();
  const store = await import('./geroStore');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  return store;
}

// The first import transforms the store's whole module graph, which can outlast a test's timeout.
beforeAll(async () => {
  await import('./geroStore');
}, 120_000);

beforeEach(() => {
  env.data.clear();
  env.privateData.clear();
  env.log.length = 0;
  env.failPrivateWrites = 0;
  env.failPrivateReads = false;
  env.hangPrivateWrites = 0;
  env.hung.length = 0;
  env.hangPrivateReads = false;
  env.hungReads.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('geroStore private copy of the wallet list', () => {
  it('writes the private copy before the chrome.storage record that goes without the keys', async () => {
    const { default: GeroStore } = await load('background');
    GeroStore.setWallets({ 1: { ...SOFTWARE }, 2: { ...HARDWARE } } as never);
    await vi.advanceTimersByTimeAsync(0);

    expect(env.log).toEqual([`private:${OWN_WALLETS_KEY}`, 'chrome:geroStore']);
    expect(env.privateData.get(OWN_WALLETS_KEY)).toEqual({
      1: { id: 1, name: 'Main', chain: 'Cardano', network: 'Preprod', publicKey: 'xpub-real' },
      2: HARDWARE,
    });
    const record = env.data.get('geroStore') as { wallets: Record<string, Record<string, unknown>> };
    expect(record.wallets['2']).not.toHaveProperty('keys');
    expect(record.wallets['2']).not.toHaveProperty('publicKey');
  });

  it('tries a failed private write again, and still writes the record', async () => {
    env.failPrivateWrites = 2;
    const { default: GeroStore } = await load('background');
    GeroStore.setWallets({ 2: { ...HARDWARE } } as never);
    await vi.advanceTimersByTimeAsync(0);

    // The locale and the rest of config must persist whatever became of the private write.
    expect(env.data.get('geroStore')).toBeDefined();
    expect(env.privateData.has(OWN_WALLETS_KEY)).toBe(false);

    await vi.advanceTimersByTimeAsync(1000); // the first retry fails as well
    expect(env.privateData.has(OWN_WALLETS_KEY)).toBe(false);
    await vi.advanceTimersByTimeAsync(2000); // back-off doubled
    expect(env.privateData.get(OWN_WALLETS_KEY)).toEqual({ 2: HARDWARE });
  });

  it('a removed wallet leaves the private copy once a failed write is retried', async () => {
    const { default: GeroStore } = await load('background');
    GeroStore.setWallets({ 1: { ...SOFTWARE }, 2: { ...HARDWARE } } as never);
    await vi.advanceTimersByTimeAsync(0);

    env.failPrivateWrites = 1;
    GeroStore.setWallets({ 1: { ...SOFTWARE } } as never);
    await vi.advanceTimersByTimeAsync(300); // the debounced write
    expect(Object.keys((env.data.get('geroStore') as { wallets: object }).wallets)).toEqual(['1']);
    expect(Object.keys(env.privateData.get(OWN_WALLETS_KEY) as object)).toEqual(['1', '2']);

    await vi.advanceTimersByTimeAsync(1000);
    expect(Object.keys(env.privateData.get(OWN_WALLETS_KEY) as object)).toEqual(['1']);
  });

  it('a hung private write holds the record back for a few seconds at most', async () => {
    env.data.set('geroStore', { wallets: { 1: { ...SOFTWARE } }, config: { locale: 'us' } }); // an older release's
    env.hangPrivateWrites = 1;
    const { default: GeroStore, OWN_WALLETS_WRITE_TIMEOUT_MS } = await load('background');
    GeroStore.setWallets({ 1: { ...SOFTWARE }, 2: { ...HARDWARE } } as never);
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.stringify(env.data.get('geroStore'))).toContain('SEALED');

    await vi.advanceTimersByTimeAsync(OWN_WALLETS_WRITE_TIMEOUT_MS);
    expect(JSON.stringify(env.data.get('geroStore'))).not.toContain('SEALED');

    // While it hangs, a change reaches the record without waiting for the private store again.
    GeroStore.setWallets({ 1: { ...SOFTWARE } } as never);
    await vi.advanceTimersByTimeAsync(300);
    expect(Object.keys((env.data.get('geroStore') as { wallets: object }).wallets)).toEqual(['1']);
    expect(env.privateData.has(OWN_WALLETS_KEY)).toBe(false);

    // It lands with the older list, and the list is written again as the store holds it.
    env.hung.splice(0).forEach((land) => land());
    await vi.advanceTimersByTimeAsync(0);
    expect(Object.keys(env.privateData.get(OWN_WALLETS_KEY) as object)).toEqual(['1']);
    expect(env.log.filter((entry) => entry.startsWith('private:'))).toHaveLength(2);
  });

  it('a page whose private store cannot be read paints the chrome.storage list, without keys', async () => {
    const worker = await load('background');
    worker.default.setWallets({ 2: { ...HARDWARE } } as never);
    await vi.advanceTimersByTimeAsync(0);

    env.failPrivateReads = true;
    const { geroStore, hydrateGeroStore } = await load('browser');
    await hydrateGeroStore();
    expect(geroStore.wallets[2]).toMatchObject({ id: 2, name: 'Ledger', type: 'Ledger' });
    expect(geroStore.wallets[2]).not.toHaveProperty('keys');
    expect(geroStore.wallets[2]?.publicKey).toBeUndefined();
  });

  it('a page whose private store does not answer paints the chrome.storage list, then takes the private one', async () => {
    const worker = await load('background');
    worker.default.setWallets({ 2: { ...HARDWARE } } as never);
    await vi.advanceTimersByTimeAsync(0);

    env.hangPrivateReads = true;
    const { geroStore, hydrateGeroStore, OWN_WALLETS_READ_TIMEOUT_MS } = await load('browser');
    // The page's deadline was set while the module loaded, before the timers were faked.
    vi.useRealTimers();
    let hydrated = false;
    void hydrateGeroStore().then(() => { hydrated = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(hydrated).toBe(false);
    expect(Object.keys(geroStore.wallets)).toEqual([]);

    // The list it already has in hand, without keys, rather than none until the page's own deadline.
    await new Promise((resolve) => setTimeout(resolve, OWN_WALLETS_READ_TIMEOUT_MS + 50));
    expect(hydrated).toBe(true);
    expect(geroStore.wallets[2]).toMatchObject({ id: 2, name: 'Ledger', type: 'Ledger' });
    expect(geroStore.wallets[2]?.publicKey).toBeUndefined();

    // The private store answers after all: its list, with the keys, replaces the fallback.
    env.hungReads.splice(0).forEach((answer) => answer());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(geroStore.wallets[2]?.publicKey).toBe('xpub-hw');
  });

  it('a private list that answers late never replaces what the port delivered in the meantime', async () => {
    const worker = await load('background');
    worker.default.setWallets({ 2: { ...HARDWARE } } as never);
    await vi.advanceTimersByTimeAsync(0);

    env.hangPrivateReads = true;
    const { geroStore, hydrateGeroStore, OWN_WALLETS_READ_TIMEOUT_MS } = await load('browser');
    vi.useRealTimers();
    // The handler this page's store gave the port. The mock is shared by every page this file
    // loads, so it is the newest subscription: the only one when this test runs alone, the last
    // one after any others, in whatever order they ran.
    const { default: storeMessaging } = await import('@/services/storeMessaging.service');
    const subscribed = vi.mocked(storeMessaging.subscribe).mock.calls.filter(([name]) => name === 'geroStore').at(-1);
    const deliver = subscribed![1] as (updates: Record<string, unknown>) => void;

    await new Promise((resolve) => setTimeout(resolve, OWN_WALLETS_READ_TIMEOUT_MS + 50));
    await hydrateGeroStore();
    expect(Object.keys(geroStore.wallets)).toEqual(['2']);

    // The worker's current list arrives: the hardware wallet was removed, a software one added.
    deliver({ wallets: { 1: { ...SOFTWARE } } });
    expect(Object.keys(geroStore.wallets)).toEqual(['1']);

    // The stale private read lands after it and changes nothing.
    env.hungReads.splice(0).forEach((answer) => answer());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(Object.keys(geroStore.wallets)).toEqual(['1']);
    expect(geroStore.wallets[1]?.publicKey).toBe('xpub-real');
  });
});
