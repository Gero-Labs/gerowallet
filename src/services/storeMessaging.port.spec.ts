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
