import { describe, expect, it, vi } from 'vitest';
import { startAfterSendRefresh } from './afterSendRefresh';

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
