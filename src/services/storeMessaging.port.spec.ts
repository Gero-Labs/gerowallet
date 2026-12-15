// A page whose store-sync port never reached the worker's handler (it connected while the worker was
// still starting) drops it and connects again, instead of never hearing another store update.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/storageSync', () => ({ getContextType: () => 'browser' }));

type Listener = (message: unknown) => void;

function fakePort(answers: boolean) {
  const onMessage: Listener[] = [];
  const port = {
    name: 'store-sync',
    sent: [] as unknown[],
    deliver: (message: unknown) => onMessage.forEach(l => l(message)),
    postMessage: vi.fn((message: { type: string; storeName: string }) => {
      port.sent.push(message);
      if (answers && message.type === 'STORE_SUBSCRIBE') setTimeout(() => port.deliver({ type: 'STORE_SUBSCRIBED', storeName: message.storeName }), 10);
    }),
    onMessage: { addListener: (l: Listener) => { onMessage.push(l); } },
    onDisconnect: { addListener: vi.fn() },
    disconnect: vi.fn(),
  };
  return port;
}

let ports: ReturnType<typeof fakePort>[];
let plan: boolean[];

beforeEach(() => {
  vi.useFakeTimers();
  ports = [];
  plan = [];
  (globalThis as { chrome?: unknown }).chrome = {
    runtime: {
      lastError: undefined,
      connect: vi.fn(() => {
        const port = fakePort(plan.shift() ?? true);
        ports.push(port);
        return port;
      }),
    },
  };
});

afterEach(() => {
  vi.useRealTimers();
});

describe('store messaging: a port that never answers', () => {
  it('is dropped after SUBSCRIBE_ACK_MS and replaced, and updates then arrive', async () => {
    const { StoreMessagingService, SUBSCRIBE_ACK_MS } = await import('./storeMessaging.service');
    plan = [false, true];
    const service = new StoreMessagingService();
    const updates: unknown[] = [];
    service.subscribe('networkStore', u => updates.push(u));
    const first = ports.at(-1)!;
    await vi.advanceTimersByTimeAsync(10);
    expect(first.sent).toContainEqual({ type: 'STORE_SUBSCRIBE', storeName: 'networkStore' });

    await vi.advanceTimersByTimeAsync(SUBSCRIBE_ACK_MS);
    expect(first.disconnect).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    const second = ports.at(-1)!;
    expect(second).not.toBe(first);
    expect(second.sent).toContainEqual({ type: 'STORE_SUBSCRIBE', storeName: 'networkStore' });

    second.deliver({ type: 'STORE_UPDATE', storeName: 'networkStore', updates: { tip: { blockNo: 7 } }, timestamp: 1 });
    expect(updates).toEqual([{ tip: { blockNo: 7 } }]);
    await vi.advanceTimersByTimeAsync(SUBSCRIBE_ACK_MS * 3);
    expect(second.disconnect).not.toHaveBeenCalled();
    service.destroy();
  });

  it('keeps a port the worker answered', async () => {
    const { StoreMessagingService, SUBSCRIBE_ACK_MS } = await import('./storeMessaging.service');
    plan = [true];
    const service = new StoreMessagingService();
    service.subscribe('networkStore', () => undefined);
    const port = ports.at(-1)!;
    await vi.advanceTimersByTimeAsync(SUBSCRIBE_ACK_MS * 3);
    expect(port.disconnect).not.toHaveBeenCalled();
    service.destroy();
  });
});

// Each STORE_SUBSCRIBE makes the worker send its whole startup snapshot. A page with two subscribers
// to walletStore (card.ts had one beside the store's own) was sent the whole store twice on every open.
describe('store messaging: one subscription per store and port', () => {
  it('sends STORE_SUBSCRIBE once for a store with two subscribers, and both hear updates', async () => {
    const { StoreMessagingService } = await import('./storeMessaging.service');
    const service = new StoreMessagingService();
    const first: unknown[] = [];
    const second: unknown[] = [];
    service.subscribe('walletStore', u => first.push(u));
    service.subscribe('walletStore', u => second.push(u));
    await vi.advanceTimersByTimeAsync(20);
    const port = ports.at(-1)!;
    expect(port.sent.filter(m => (m as { type: string }).type === 'STORE_SUBSCRIBE')).toEqual([{ type: 'STORE_SUBSCRIBE', storeName: 'walletStore' }]);

    port.deliver({ type: 'STORE_UPDATE', storeName: 'walletStore', updates: { isLocked: true }, timestamp: 1 });
    expect(first).toEqual([{ isLocked: true }]);
    expect(second).toEqual([{ isLocked: true }]);
    service.destroy();
  });

  it('can request a fresh snapshot after a lost reply even when the existing port stays open', async () => {
    const { StoreMessagingService } = await import('./storeMessaging.service');
    const service = new StoreMessagingService();
    const mirror = vi.fn();
    service.subscribe('walletStore', mirror);
    await vi.advanceTimersByTimeAsync(20);
    const port = ports.at(-1)!;
    const recovered = vi.fn();
    const leave = service.subscribe('walletStore', recovered, { refresh: true });
    await vi.advanceTimersByTimeAsync(20);
    expect(port.sent).toEqual([
      { type: 'STORE_SUBSCRIBE', storeName: 'walletStore' },
      { type: 'STORE_SUBSCRIBE', storeName: 'walletStore' },
    ]);
    const snapshot = { loggedWallet: { id: 7 }, isLocked: false };
    port.deliver({ type: 'STORE_UPDATE', storeName: 'walletStore', updates: snapshot });
    expect(recovered).toHaveBeenCalledWith(snapshot);
    leave();
    port.deliver({ type: 'STORE_UPDATE', storeName: 'walletStore', updates: { isLocked: true } });
    expect(recovered).toHaveBeenCalledTimes(1);
    expect(mirror).toHaveBeenCalledTimes(2);
    expect(port.disconnect).not.toHaveBeenCalled();
    service.destroy();
  });

  it('subscribes again once every subscriber of a store has left and a new one comes', async () => {
    const { StoreMessagingService } = await import('./storeMessaging.service');
    const service = new StoreMessagingService();
    const leave = service.subscribe('walletStore', () => undefined);
    await vi.advanceTimersByTimeAsync(20);
    leave();
    service.subscribe('walletStore', () => undefined);
    await vi.advanceTimersByTimeAsync(20);
    expect(ports.at(-1)!.sent.filter(m => (m as { type: string }).type === 'STORE_SUBSCRIBE')).toHaveLength(2);
    service.destroy();
  });
});

describe('store messaging: bulk fields by reference', () => {
  it('hands STORE_REFS to the store that asked for them, and asks for fields it could not read', async () => {
    const { StoreMessagingService } = await import('./storeMessaging.service');
    const service = new StoreMessagingService();
    const refs: unknown[] = [];
    service.subscribe('walletStore', () => undefined, { onRefs: r => refs.push(r) });
    service.subscribe('walletStore', () => undefined);
    await vi.advanceTimersByTimeAsync(20);
    const port = ports.at(-1)!;
    port.deliver({ type: 'STORE_REFS', storeName: 'walletStore', refs: { transactions: '7|1|2' } });
    port.deliver({ type: 'STORE_REFS', storeName: 'networkStore', refs: { assets: '1|1|1' } });
    expect(refs).toEqual([{ transactions: '7|1|2' }]);

    service.fetchFields('walletStore', ['transactions']);
    service.fetchFields('walletStore', []);
    expect(port.sent.filter(m => (m as { type: string }).type === 'STORE_FETCH')).toEqual([
      { type: 'STORE_FETCH', storeName: 'walletStore', fields: ['transactions'] },
    ]);
    service.destroy();
  });
});
