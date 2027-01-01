import { describe, expect, it, vi } from 'vitest';
import { refreshAfterSend, startAfterSendRefresh } from './afterSendRefresh';

describe('startAfterSendRefresh', () => {
  it('returns at once, without waiting for the refresh', () => {
    const refresh = vi.fn(() => new Promise<void>(() => undefined));
    expect(startAfterSendRefresh(refresh)).toBeUndefined();
  });

  it('runs the refresh', async () => {
    const refresh = vi.fn(async () => undefined);
    startAfterSendRefresh(refresh);
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  });

  it('only logs a failed refresh, never rejects', async () => {
    const log = vi.fn();
    startAfterSendRefresh(async () => { throw new Error('timeout of 30000ms exceeded'); }, log);
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith('Bitcoin refresh after send failed: timeout of 30000ms exceeded'));
  });

  it('also catches a refresh that throws before returning a promise', async () => {
    const log = vi.fn();
    startAfterSendRefresh(() => { throw new Error('no wallet'); }, log);
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith('Bitcoin refresh after send failed: no wallet'));
  });
});

describe('refreshAfterSend', () => {
  const io = (pushed: boolean) => ({ pushed, ask: vi.fn(), poll: vi.fn(async () => undefined) });

  it('asks Gero Sync once, and never reads address by address, while it pushes the wallet', async () => {
    const pushed = io(true);
    await refreshAfterSend(pushed, 0);
    expect(pushed.ask).toHaveBeenCalledTimes(1);
    expect(pushed.poll).not.toHaveBeenCalled();
  });

  it('polls when Gero Sync is off', async () => {
    const polled = io(false);
    await refreshAfterSend(polled, 0);
    expect(polled.poll).toHaveBeenCalledTimes(1);
    expect(polled.ask).not.toHaveBeenCalled();
  });
});
