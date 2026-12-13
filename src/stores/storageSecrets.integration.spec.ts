// No secrets in chrome.storage.local, and no trust in what comes back from it,
// driven through the real walletStore and geroStore modules.
//
// Every content script can read and rewrite chrome.storage.local: Gero's own, in
// every frame of every tab, and the third-party Bring SDK inside it. So the encrypted
// root keys, recovery phrases, PassKey/MPC blobs and unlock hashes stay out of it,
// the extension's pages still get them (port snapshot, private IndexedDB copy), and
// the worker never logs in, unlocks or answers a dApp from a value planted there.
//
// The account key (`publicKey`) stays out of it too. It derives every address of the
// account, used or not, and no content script needs it.
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';

const env = vi.hoisted(() => {
  const data = new Map<string, unknown>();
  const pendingGets: Array<() => void> = [];
  const local = {
    holdGets: false,
    get: (key: string | string[], cb?: (r: Record<string, unknown>) => void) => {
      const read = () => {
        const out: Record<string, unknown> = {};
        for (const k of typeof key === 'string' ? [key] : key) {
          if (data.has(k)) out[k] = JSON.parse(JSON.stringify(data.get(k)));
        }
        return out;
      };
      if (cb) {
        if (local.holdGets) pendingGets.push(() => cb(read()));
        else cb(read());
        return undefined;
      }
      return Promise.resolve(read());
    },
    set: async (items: Record<string, unknown>) => {
      Object.entries(items).forEach(([k, v]) => data.set(k, JSON.parse(JSON.stringify(v))));
    },
    remove: async () => undefined,
  };
  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: { local },
    alarms: { getAll: (cb: (a: unknown[]) => void) => cb([]), clear: () => {} },
    runtime: {},
  };
  return {
    data,
    local,
    pendingGets,
    context: 'background' as 'background' | 'browser',
    snapshots: new Map<string, () => Record<string, unknown>>(),
    subscribers: new Map<string, (u: Record<string, unknown>) => void>(),
  };
});

vi.mock('@/utils/storageSync', () => ({ getContextType: () => env.context }));
vi.mock('@/chrome/storeMessagingBg', () => ({
  default: {
    registerSnapshot: (store: string, read: () => Record<string, unknown>) => env.snapshots.set(store, read),
    hasConnections: () => true, registerBulkSnapshot: (store: string, read: () => { updates: Record<string, unknown> }) => env.snapshots.set(store, () => read().updates),
    broadcastUpdate: () => undefined,
  },
}));
vi.mock('@/services/storeMessaging.service', () => ({
  default: {
    subscribe: (store: string, cb: (u: Record<string, unknown>) => void) => {
      env.subscribers.set(store, cb);
      return () => env.subscribers.delete(store);
    },
  },
}));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: () => Promise.resolve(), disconnect: () => {} } }));

const SEALED = {
  encryptedPrivateKey: 'SEALED-root-key',
  encryptedMnemonic: 'SEALED-mnemonic',
  prfEncryptedPrivateKey: 'SEALED-prf-key',
  prfEncryptedMnemonic: 'SEALED-prf-mnemonic',
  prfSpendingPassword: 'SEALED-prf-hash',
  mpcDeviceShare: 'SEALED-share',
};
const WALLET = { id: 1, name: 'Main', chain: 'Cardano', network: 'Preprod', publicKey: 'xpub-real', encryptionMethod: 'prf', webAuthnCredentialId: 'cred', ...SEALED };
// A paired Ledger account (walletAccount.accountXpub): the device's key a second time, as
// public key + chain code, which is the same extended public key.
const HW_PUBLIC_KEY = 'ab'.repeat(32);
const HW_CHAIN_CODE = 'cd'.repeat(32);
const HARDWARE = {
  id: 2, name: 'Ledger', chain: 'Cardano', network: 'Preprod', type: 'Ledger', publicKey: 'xpub-hw',
  keys: [{ chainCode: HW_CHAIN_CODE, path: "m/1852'/1815'/0'", publicKey: HW_PUBLIC_KEY }],
};
const SECRET_CONFIG = { pinHash: 'SEALED-pin', encryptedPatternHash: 'SEALED-pattern', lockPasswordHash: 'SEALED-lock', encryptedTotpSecret: 'SEALED-totp', passKeyEncryptedSpendingPassword: 'SEALED-pw' };

const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));

function deleteDatabase(name: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

/** A profile an older release ran on: nothing in this release's private store. */
async function wipePrivateStore() {
  (await import('@/utils/privateStore')).resetPrivateStoreForTest();
  await deleteDatabase('gero-private-store');
}

/** A fresh module graph = a restarted worker (or a newly opened page) over the same storage. */
async function start(context: 'background' | 'browser') {
  env.context = context;
  vi.resetModules();
  return import('./walletStore');
}

beforeEach(async () => {
  (await import('@/utils/storeCache')).resetStoreCacheForTest();
  await deleteDatabase('gero-store-cache');
  await wipePrivateStore();
  env.data.clear();
  env.snapshots.clear();
  env.subscribers.clear();
  env.local.holdGets = false;
  env.pendingGets.length = 0;
});

describe('walletStore and chrome.storage.local', () => {
  it('persists the logged wallet and config without their secrets, while the pages still get them', async () => {
    const w = await start('background');
    await w.hydrateWalletStore();
    w.default.setLoggedWallet({ ...WALLET });
    w.default.setConfig({ currency: 'usd', ...SECRET_CONFIG });
    await settle();
    await w.flushWalletStorePersistence();

    const record = JSON.stringify(env.data.get('walletStore'));
    expect(record).not.toContain('SEALED');
    expect(record).not.toContain('xpub-real');
    expect((env.data.get('walletStore') as { loggedWallet: unknown }).loggedWallet).toMatchObject({ id: 1, name: 'Main', webAuthnCredentialId: 'cred' });
    // The extension's pages: the port snapshot carries the full record.
    expect(env.snapshots.get('walletStore')!()['loggedWallet']).toMatchObject({ publicKey: 'xpub-real', ...SEALED });

    // A page with no port (the PassKey popup) gets it from the private copy.
    const page = await start('browser');
    await page.hydrateWalletStore();
    expect(page.walletStore.loggedWallet).toMatchObject({ id: 1, publicKey: 'xpub-real', ...SEALED });
  });

  it('keeps the secret config rows out of the store altogether (ConfigLoader)', async () => {
    const { configRowsToMap } = await import('@/db/loaders/walletLoader');
    const rows = Object.entries({ currency: 'usd', ...SECRET_CONFIG, spo_nodes: '[{"authToken":"SEALED"}]', submitApiAuth: 'SEALED' })
      .map(([key, value]) => ({ key, value }));
    expect(configRowsToMap(rows)).toEqual({ currency: 'usd' });
  });

  it('rewrites a record an older release left with the secrets or the account key in it', async () => {
    env.data.set('walletStore', { loggedWallet: { ...WALLET }, isLocked: true, config: { currency: 'eur', ...SECRET_CONFIG }, connectedDapps: [] });
    const w = await start('background');
    await w.hydrateWalletStore();
    expect(w.walletStore.loggedWallet).toMatchObject({ publicKey: 'xpub-real', ...SEALED }); // still usable this session
    await settle();
    await w.flushWalletStorePersistence();

    const record = env.data.get('walletStore') as { loggedWallet: unknown; isLocked: boolean; config: Record<string, unknown> };
    expect(JSON.stringify(record)).not.toContain('SEALED');
    expect(JSON.stringify(record)).not.toContain('xpub-real');
    expect(record.isLocked).toBe(true);
    expect(record.config['currency']).toBe('eur');
  });

  it('rewrites a record that held only the account key (the release before this one)', async () => {
    // That release already kept the secrets out, so the key is the only thing to take out.
    const { encryptedPrivateKey: _k, encryptedMnemonic: _m, prfEncryptedPrivateKey: _pk, prfEncryptedMnemonic: _pm, prfSpendingPassword: _h, mpcDeviceShare: _s, ...withKey } = WALLET;
    env.data.set('walletStore', { loggedWallet: withKey, isLocked: false, config: { currency: 'eur' }, connectedDapps: [] });
    const w = await start('background');
    await w.hydrateWalletStore();
    await settle();
    await w.flushWalletStorePersistence();

    expect(JSON.stringify(env.data.get('walletStore'))).not.toContain('xpub-real');
    expect((env.data.get('walletStore') as { loggedWallet: unknown }).loggedWallet).toMatchObject({ id: 1, name: 'Main' });
  });

  it('keeps the key a hardware wallet exported out of the record, old records included', async () => {
    env.data.set('walletStore', { loggedWallet: { ...HARDWARE }, isLocked: false, config: { currency: 'eur' }, connectedDapps: [] });
    const w = await start('background');
    await w.hydrateWalletStore();
    await settle();
    await w.flushWalletStorePersistence();

    const record = JSON.stringify(env.data.get('walletStore'));
    expect(record).not.toContain(HW_CHAIN_CODE);
    expect(record).not.toContain(HW_PUBLIC_KEY);
    expect(record).not.toContain('xpub-hw');
    expect((env.data.get('walletStore') as { loggedWallet: unknown }).loggedWallet).toMatchObject({ id: 2, name: 'Ledger', type: 'Ledger' });

    const page = await start('browser');
    await page.hydrateWalletStore();
    expect(page.walletStore.loggedWallet).toMatchObject({ id: 2, publicKey: 'xpub-hw', keys: HARDWARE.keys });
  });

  it('a restarted worker ignores a logged wallet or lock state planted in chrome.storage', async () => {
    const w = await start('background');
    await w.hydrateWalletStore();
    w.default.setLoggedWallet({ ...WALLET });
    w.default.setLocked(true);
    await settle();
    await w.flushWalletStorePersistence();

    // A content script points the record at another key and unlocks it.
    const record = env.data.get('walletStore') as Record<string, unknown>;
    env.data.set('walletStore', { ...record, loggedWallet: { id: 1, name: 'Main', chain: 'Cardano', publicKey: 'xpub-PLANTED', baseAddress: 'addr_PLANTED' }, isLocked: false });

    const restarted = await start('background');
    await restarted.hydrateWalletStore();
    expect(restarted.walletStore.loggedWallet).toMatchObject({ publicKey: 'xpub-real', ...SEALED });
    expect(restarted.walletStore.loggedWallet.baseAddress).toBeUndefined();
    expect(restarted.walletStore.isLocked).toBe(true);
  });

  it('a restarted worker answers dApps from the wallet database, not a whitelist planted in chrome.storage', async () => {
    const { addConnectedDapp } = await import('@/db/wallet-db');
    await addConnectedDapp(1, 'https://good.example');
    const w = await start('background');
    await w.hydrateWalletStore();
    w.default.setLoggedWallet({ ...WALLET });
    await settle();
    await w.flushWalletStorePersistence();
    const record = env.data.get('walletStore') as Record<string, unknown>;
    env.data.set('walletStore', { ...record, connectedDapps: [{ id: 99, domain: 'https://evil.example' }] });

    const restarted = await start('background');
    await restarted.hydrateWalletStore();
    expect(restarted.default.isWhitelisted('https://evil.example')).toBe(false);
    expect(restarted.default.isWhitelisted('https://good.example')).toBe(true);
  });
});

describe('geroStore and chrome.storage.local', () => {
  async function workerWithWallet(...more: Array<Record<string, unknown>>) {
    const { getDb } = await import('@/db/gero-db');
    await (await getDb()).table('wallets').bulkPut([{ ...WALLET }, ...more]);
    env.context = 'background';
    vi.resetModules();
    const { loadWallets } = await import('@/plugins/geroLoader');
    await loadWallets();
    await settle(600);
  }

  beforeEach(async () => {
    await deleteDatabase('GeroWalletDatabase');
  });

  /** A newly opened page over the same storage, before the port has delivered anything. */
  async function page() {
    env.context = 'browser';
    vi.resetModules();
    return import('./geroStore');
  }

  it('persists the wallet list without secrets or account keys, and hands the full records to the pages', async () => {
    await workerWithWallet();

    const record = env.data.get('geroStore') as { wallets: Record<string, Record<string, unknown>> };
    expect(JSON.stringify(record)).not.toContain('SEALED');
    expect(JSON.stringify(record)).not.toContain('xpub-real');
    expect(record.wallets['1']).toMatchObject({ id: 1, name: 'Main', chain: 'Cardano', network: 'Preprod', webAuthnCredentialId: 'cred' });
    const snapshot = env.snapshots.get('geroStore')!() as { wallets: Record<string, unknown> };
    expect(snapshot.wallets['1']).toMatchObject({ publicKey: 'xpub-real', ...SEALED });
  });

  it('persists a hardware wallet without the key its device exported, and the pages still get it', async () => {
    await workerWithWallet({ ...HARDWARE });

    const record = env.data.get('geroStore') as { wallets: Record<string, Record<string, unknown>> };
    for (const value of [HW_CHAIN_CODE, HW_PUBLIC_KEY, 'xpub-hw']) expect(JSON.stringify(record)).not.toContain(value);
    expect(record.wallets['2']).toEqual(expect.objectContaining({ id: 2, name: 'Ledger', type: 'Ledger' }));
    expect(record.wallets['2']).not.toHaveProperty('keys');

    const { geroStore, hydrateGeroStore } = await page();
    await hydrateGeroStore();
    expect(geroStore.wallets[2]).toMatchObject({ publicKey: 'xpub-hw', keys: HARDWARE.keys });
  });

  it('replaces a record an older release wrote with the secrets or the account key in it', async () => {
    env.data.set('geroStore', { wallets: { 1: { ...WALLET } }, config: { locale: 'us' } });
    await workerWithWallet();
    expect(JSON.stringify(env.data.get('geroStore'))).not.toContain('SEALED');
    expect(JSON.stringify(env.data.get('geroStore'))).not.toContain('xpub-real');
  });

  it('a page paints the wallet list, account keys included, before the port delivers', async () => {
    await workerWithWallet();

    const { geroStore, hydrateGeroStore } = await page();
    await hydrateGeroStore();

    // From the copy only the extension can read: the keys, and still no secrets.
    expect(geroStore.wallets[1]).toMatchObject({ id: 1, name: 'Main', publicKey: 'xpub-real', webAuthnCredentialId: 'cred' });
    expect(JSON.stringify(geroStore.wallets)).not.toContain('SEALED');
  });

  it('a page takes the wallet list from the extension\'s own copy, not one planted in chrome.storage', async () => {
    await workerWithWallet();
    const record = env.data.get('geroStore') as Record<string, unknown>;
    env.data.set('geroStore', {
      ...record,
      wallets: { 1: { id: 1, name: 'Main', chain: 'Cardano', publicKey: 'xpub-PLANTED' }, 9: { id: 9, name: 'Planted', chain: 'Cardano' } },
    });

    const { geroStore, hydrateGeroStore } = await page();
    await hydrateGeroStore();

    expect(geroStore.wallets[1]?.publicKey).toBe('xpub-real');
    expect(geroStore.wallets[9]).toBeUndefined();
  });

  it('a page still lists the wallets on a profile this release\'s worker has not written yet', async () => {
    // Only what an older release left in chrome.storage; nothing in the private store.
    env.data.set('geroStore', { wallets: { 1: { id: 1, name: 'Main', chain: 'Cardano', network: 'Preprod', publicKey: 'xpub-real' } }, config: { locale: 'de' } });

    const { geroStore, hydrateGeroStore } = await page();
    await hydrateGeroStore();

    expect(geroStore.wallets[1]).toMatchObject({ id: 1, name: 'Main' });
    expect(geroStore.config.locale).toBe('de');
  });

  it('a page keeps the full records the port delivered over both stored copies', async () => {
    await workerWithWallet();
    env.local.holdGets = true;
    const { geroStore, hydrateGeroStore } = await page();

    env.subscribers.get('geroStore')!({ wallets: { 1: { ...WALLET } } });
    env.pendingGets.splice(0).forEach((deliver) => deliver());
    await hydrateGeroStore();

    expect(geroStore.wallets[1]).toMatchObject({ publicKey: 'xpub-real', ...SEALED });
  });

  it('the extension\'s own copy follows the wallet list', async () => {
    await workerWithWallet();
    const { default: GeroStore } = await import('./geroStore');
    GeroStore.setWallets({});
    await settle(600);

    const { geroStore, hydrateGeroStore } = await page();
    await hydrateGeroStore();
    expect(Object.keys(geroStore.wallets)).toEqual([]);
  });
});
