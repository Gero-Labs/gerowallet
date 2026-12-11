// Locking the wallet ends the Gero Card session. The card store used to learn of the lock through its
// own store-sync subscription to walletStore, and each subscription made the worker send the page the
// whole walletStore again (a second 26M-code-unit copy on every dashboard open for a large wallet). It
// reads the page's walletStore instead, which the worker keeps current.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

const env = vi.hoisted(() => ({ subscribed: [] as string[] }));
const wallet = vi.hoisted(() => ({ state: null as null | { isLocked: boolean; loggedWallet: unknown } }));

vi.mock('@/stores/walletStore', async () => {
  const { reactive: makeReactive } = await import('vue');
  wallet.state = makeReactive({ isLocked: false, loggedWallet: { baseAddress: 'addr1' } });
  return { walletStore: wallet.state };
});
vi.mock('@/services/storeMessaging.service', () => {
  const service = { subscribe: (store: string) => { env.subscribed.push(store); return () => undefined; } };
  return { default: service, storeMessaging: service };
});
vi.mock('./cardSession', () => ({ endProviderSession: vi.fn(async () => undefined) }));

type CardStoreModule = typeof import('./card')['default'];
let store: CardStoreModule;

describe('card session on wallet lock', () => {
  beforeAll(async () => {
    vi.stubGlobal('chrome', {
      cookies: { get: async () => null, remove: async () => undefined },
      storage: { local: { get: (_key: string, callback: (items: Record<string, unknown>) => void) => callback({}), set: async () => undefined, remove: async () => undefined } },
    });
    store = (await import('./card')).default;
    await new Promise(resolve => setTimeout(resolve, 0)); // let initCardStore() settle
  });

  afterAll(() => vi.unstubAllGlobals());

  it('ends the card session when the wallet locks, without a store-sync subscription of its own', async () => {
    store.state.accessToken = 'token';
    wallet.state!.isLocked = true;
    await nextTick();
    await vi.waitFor(() => expect(store.state.accessToken).toBeNull());
    expect(env.subscribed).not.toContain('walletStore');
  });

  it('leaves the session alone while the wallet stays unlocked', async () => {
    wallet.state!.isLocked = false;
    await nextTick();
    store.state.accessToken = 'token';
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(store.state.accessToken).toBe('token');
  });
});
