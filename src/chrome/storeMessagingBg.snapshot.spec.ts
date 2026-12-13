import { beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ connect: null as null | ((port: chrome.runtime.Port) => void) }));
vi.mock('@/utils/storageSync', () => ({ getContextType: () => 'background' }));
vi.mock('@/utils/debug', () => ({ debugLog: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('chrome', { runtime: { id: 'wallet-extension', getURL: (path: string) => `chrome-extension://wallet-extension/${path}`, onConnect: { addListener: (fn: typeof env.connect) => { env.connect = fn; } } } });
});

function port(sender: chrome.runtime.MessageSender = { id: 'wallet-extension', url: 'chrome-extension://wallet-extension/index.html' }) {
  let receive: (message: unknown) => void = () => undefined;
  let disconnect = () => undefined;
  const send = vi.fn();
  // The worker answers every subscription at once (STORE_SUBSCRIBED); counted apart, so `send` holds
  // the store data only (user-approved 30 Nov 2026).
  const acks = vi.fn();
  const value = {
    name: 'store-sync', sender, postMessage: (message: { type?: string }) => (message?.type === 'STORE_SUBSCRIBED' ? acks(message) : send(message)),
    onMessage: { addListener: (fn: typeof receive) => { receive = fn; } },
    onDisconnect: { addListener: (fn: typeof disconnect) => { disconnect = fn; } },
  } as unknown as chrome.runtime.Port;
  env.connect!(value);
  return {
    send, acks,
    subscribe: () => receive({ type: 'STORE_SUBSCRIBE', storeName: 'walletStore' }),
    fetch: (fields: unknown, storeName = 'walletStore') => receive({ type: 'STORE_FETCH', storeName, fields }),
    disconnect: () => disconnect(),
  };
}

describe('live state on subscription', () => {
  it('uses the store conversion when a page subscribes after a disconnected update', async () => {
    const { default: bg } = await import('./storeMessagingBg');
    const convert = (_key: string, value: unknown) => typeof value === 'bigint' ? value.toString() : value;
    const state = { balance: 17n };
    bg.registerSnapshot('walletStore', () => ({ ...state }), Promise.resolve(), convert);
    state.balance = 18n;
    bg.broadcastUpdate('walletStore', state, convert);
    const page = port();
    page.subscribe();
    await Promise.resolve();
    expect(page.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'STORE_UPDATE', updates: { balance: '18' } }));
  });

  it('skips conversion without pages and does it once for multiple listeners', async () => {
    const { default: bg } = await import('./storeMessagingBg');
    const convert = vi.fn((_key: string, value: unknown) => typeof value === 'bigint' ? value.toString() : value);
    bg.broadcastUpdate('networkStore', { tip: 17n }, convert);
    expect(convert).not.toHaveBeenCalled();
    const pages = [port(), port()];
    bg.broadcastUpdate('networkStore', { tip: 18n }, convert);
    expect(convert.mock.calls.filter(([key]) => key === 'tip')).toHaveLength(1);
    for (const page of pages) {
      expect(page.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'STORE_UPDATE', updates: { tip: '18' } }));
    }
  });

  it('does not send wallet data to a content-script port', async () => {
    const { default: bg } = await import('./storeMessagingBg');
    bg.registerSnapshot('walletStore', () => ({ loggedWallet: { id: 1 } }), Promise.resolve());
    const content = port({ id: 'wallet-extension', url: 'https://example.com' });
    content.subscribe();
    bg.broadcastUpdate('walletStore', { isSyncing: false });
    await Promise.resolve();
    expect(content.send).not.toHaveBeenCalled();
    expect(bg.getConnectionCount()).toBe(0);
  });

  it('takes a fresh snapshot for a reconnected page', async () => {
    const { default: bg } = await import('./storeMessagingBg');
    const state = { loggedWallet: { id: 1 }, isLocked: false };
    bg.registerSnapshot('walletStore', () => ({ ...state }), Promise.resolve());
    const first = port();
    first.subscribe();
    await Promise.resolve();
    first.disconnect();
    state.loggedWallet = { id: 2 };
    state.isLocked = true;
    const reconnected = port();
    reconnected.subscribe();
    await Promise.resolve();
    expect(reconnected.send).toHaveBeenLastCalledWith(expect.objectContaining({ updates: state }));
  });

  it('serves subscriptions made before the store registers during worker boot', async () => {
    const { default: bg } = await import('./storeMessagingBg');
    const page = port();
    page.subscribe();
    bg.registerSnapshot('walletStore', () => ({ isSyncing: false }), Promise.resolve());
    await Promise.resolve();
    expect(page.send).toHaveBeenCalledWith(expect.objectContaining({ updates: { isSyncing: false } }));
  });

  it('repairs a page that missed the sync-finished broadcast', async () => {
    const { default: bg } = await import('./storeMessagingBg');
    const state = { isSyncing: false, loggedWallet: { id: 1 } };
    bg.registerSnapshot('walletStore', () => ({ ...state }), Promise.resolve());
    bg.broadcastUpdate('walletStore', { isSyncing: false });
    const page = port();
    page.subscribe();
    await Promise.resolve();
    expect(page.send).toHaveBeenCalledWith(expect.objectContaining({ storeName: 'walletStore', updates: state }));
  });

  it('takes the snapshot after hydration and includes updates made while waiting', async () => {
    const { default: bg } = await import('./storeMessagingBg');
    let ready!: () => void;
    const hydration = new Promise<void>(resolve => { ready = resolve; });
    const state = { isSyncing: true, loggedWallet: null as null | { id: number } };
    bg.registerSnapshot('walletStore', () => ({ ...state }), hydration);
    const page = port();
    page.subscribe();
    expect(page.send).not.toHaveBeenCalled();
    state.isSyncing = false;
    state.loggedWallet = { id: 2 };
    ready();
    await hydration;
    expect(page.send).toHaveBeenLastCalledWith(expect.objectContaining({ updates: state }));
  });

  it('sends the snapshot only to the joining context', async () => {
    const { default: bg } = await import('./storeMessagingBg');
    bg.registerSnapshot('walletStore', () => ({ isSyncing: false }), Promise.resolve());
    const existing = port();
    const joining = port();
    joining.subscribe();
    await Promise.resolve();
    expect(existing.send).not.toHaveBeenCalled();
    expect(joining.send).toHaveBeenCalledTimes(1);
  });

  it('does not send a deferred snapshot to a closed page', async () => {
    const { default: bg } = await import('./storeMessagingBg');
    let ready!: () => void;
    const hydration = new Promise<void>(resolve => { ready = resolve; });
    bg.registerSnapshot('walletStore', () => ({ isSyncing: false }), hydration);
    const page = port();
    page.subscribe();
    page.disconnect();
    ready();
    await hydration;
    expect(page.send).not.toHaveBeenCalled();
  });
});

describe('the answer to a subscription', () => {
  it('is sent at once, before the snapshot is ready, and only to an own page', async () => {
    const { default: bg } = await import('./storeMessagingBg');
    bg.registerSnapshot('walletStore', () => ({ isSyncing: false }), new Promise<void>(() => undefined));
    const page = port();
    page.subscribe();
    expect(page.acks).toHaveBeenCalledWith({ type: 'STORE_SUBSCRIBED', storeName: 'walletStore' });
    expect(page.send).not.toHaveBeenCalled();
    const content = port({ id: 'wallet-extension', url: 'https://example.com' });
    content.subscribe();
    expect(content.acks).not.toHaveBeenCalled();
  });
});

// The whole walletStore went to every page that opened (26M code units for a large wallet). Bulk fields
// whose cached copy is the worker's value now go by reference; the page reads them from the cache.
describe('a snapshot with bulk fields by reference', () => {
  it('sends the values, then the references on the same port', async () => {
    const { default: bg } = await import('./storeMessagingBg');
    bg.registerBulkSnapshot('walletStore', () => ({ updates: { isLocked: false }, refs: { transactions: '1|9|42' } }), Promise.resolve());
    const page = port();
    page.subscribe();
    await Promise.resolve();
    expect(page.send.mock.calls.map(([m]) => m)).toEqual([
      expect.objectContaining({ type: 'STORE_UPDATE', updates: { isLocked: false } }),
      expect.objectContaining({ type: 'STORE_REFS', storeName: 'walletStore', refs: { transactions: '1|9|42' } }),
    ]);
  });

  it('sends no references when every field goes as a value', async () => {
    const { default: bg } = await import('./storeMessagingBg');
    bg.registerBulkSnapshot('walletStore', () => ({ updates: { transactions: [] }, refs: {} }), Promise.resolve());
    const page = port();
    page.subscribe();
    await Promise.resolve();
    expect(page.send).toHaveBeenCalledTimes(1);
    expect(page.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'STORE_UPDATE', updates: { transactions: [] } }));
  });

  it('applies the store conversion to both the first snapshot and a later cache miss', async () => {
    const { default: bg } = await import('./storeMessagingBg');
    const convert = (_key: string, value: unknown) => typeof value === 'bigint' ? value.toString() : value;
    bg.registerBulkSnapshot('walletStore', () => ({ updates: { balance: 17n }, refs: { transactions: 'a' } }),
      Promise.resolve(), () => ({ transactions: [{ amount: 12n }] }), convert);
    const page = port();
    page.subscribe();
    await Promise.resolve();
    expect(page.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'STORE_UPDATE', updates: { balance: '17' } }));
    page.fetch(['transactions']);
    await Promise.resolve();
    expect(page.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'STORE_UPDATE', updates: { transactions: [{ amount: '12' }] } }));
  });

  it('answers a fetch with the current values, to the asking page only', async () => {
    const { default: bg } = await import('./storeMessagingBg');
    const fetch = vi.fn((fields: readonly string[]) => Object.fromEntries(fields.map(f => [f, [f]])));
    bg.registerBulkSnapshot('walletStore', () => ({ updates: {}, refs: { transactions: 'a' } }), Promise.resolve(), fetch);
    const asking = port();
    const other = port();
    asking.subscribe();
    other.subscribe();
    await Promise.resolve();
    asking.send.mockClear();
    other.send.mockClear();
    asking.fetch(['transactions']);
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledWith(['transactions']);
    expect(asking.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'STORE_UPDATE', updates: { transactions: ['transactions'] } }));
    expect(other.send).not.toHaveBeenCalled();
  });

  it('ignores a malformed fetch, one from a page that did not subscribe, and one for a store with no fetch', async () => {
    const { default: bg } = await import('./storeMessagingBg');
    const fetch = vi.fn(() => ({ transactions: [] }));
    bg.registerBulkSnapshot('walletStore', () => ({ updates: {}, refs: {} }), Promise.resolve(), fetch);
    bg.registerSnapshot('geroStore', () => ({}), Promise.resolve());
    const page = port();
    const stranger = port();
    page.subscribe();
    await Promise.resolve();
    page.send.mockClear();
    page.fetch('transactions');
    page.fetch([]);
    page.fetch([1, 2]);
    page.fetch(Array.from({ length: 65 }, (_, i) => `f${i}`));
    page.fetch(['wallets'], 'geroStore');
    stranger.fetch(['transactions']);
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
    expect(page.send).not.toHaveBeenCalled();
    expect(stranger.send).not.toHaveBeenCalled();
  });
});
