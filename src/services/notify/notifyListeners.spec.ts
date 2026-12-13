import { afterEach, describe, expect, it, vi } from 'vitest';
import { installNotifyHandlers, withinLimit, type NotifyListenerDeps } from './notifyListeners';

function deps(pushSupported: boolean) {
  const installed = new Map<string, (event: never) => Promise<unknown>>();
  const d = {
    setHandler: vi.fn((type: string, handler: (event: never) => Promise<unknown>) => { installed.set(type, handler); }),
    handlePush: vi.fn(async () => undefined),
    handleNotificationClick: vi.fn(async () => undefined),
    reassert: vi.fn(async () => undefined),
    pushSupported: () => pushSupported,
    scheduleDailyReassert: vi.fn(),
    log: vi.fn(),
  };
  return { d, installed, asDeps: d as unknown as NotifyListenerDeps };
}

describe('installNotifyHandlers', () => {
  it('installs the push, notificationclick and pushsubscriptionchange handlers and the daily alarm', async () => {
    const { d, installed, asDeps } = deps(true);
    installNotifyHandlers(asDeps);
    expect([...installed.keys()]).toEqual(['push', 'notificationclick', 'pushsubscriptionchange']);
    expect(d.scheduleDailyReassert).toHaveBeenCalledTimes(1);

    await installed.get('push')!({ data: { text: () => '{"v":1}' } } as never);
    expect(d.handlePush).toHaveBeenCalledWith('{"v":1}');
    await installed.get('push')!({ data: null } as never);
    expect(d.handlePush).toHaveBeenLastCalledWith(null);

    const notification = { tag: 't', close: vi.fn() };
    await installed.get('notificationclick')!({ notification } as never);
    expect(d.handleNotificationClick).toHaveBeenCalledWith(notification);

    await installed.get('pushsubscriptionchange')!({} as never);
    expect(d.reassert).toHaveBeenCalledTimes(1);
  });

  it('still installs all three handlers without a push registration, so the gate never holds an event for nothing, but sets no alarm', () => {
    const { d, installed, asDeps } = deps(false);
    installNotifyHandlers(asDeps);
    expect([...installed.keys()]).toEqual(['push', 'notificationclick', 'pushsubscriptionchange']);
    expect(d.scheduleDailyReassert).not.toHaveBeenCalled();
  });

  it('logs a failing push handler instead of rejecting the promise the event waits on', async () => {
    const { d, installed, asDeps } = deps(true);
    d.handlePush.mockRejectedValueOnce(new Error('boom'));
    installNotifyHandlers(asDeps);
    await expect(installed.get('push')!({ data: null } as never)).resolves.toBeUndefined();
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('push handler failed'));
  });
});

describe('withinLimit', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('passes the value through when it arrives in time', async () => {
    await expect(withinLimit(Promise.resolve(7), 1000, 'late')).resolves.toBe(7);
  });

  it('rejects once the limit passes first (a re-assert then changes nothing)', async () => {
    vi.useFakeTimers();
    const never = new Promise<void>(() => undefined);
    const result = withinLimit(never, 1000, 'wallets not loaded');
    vi.advanceTimersByTime(1000);
    await expect(result).rejects.toThrow('wallets not loaded');
  });
});
