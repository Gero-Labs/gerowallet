// The toast model behind every `snackbar.*` call: at most three on screen, the rest waiting with
// their clocks stopped, clocks paused while the stack is in use or the page is hidden, updates in
// place, and a pending toast that becomes the result of its promise.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import snackbar, {
  DEFAULT_TOAST_MS,
  MAX_VISIBLE_TOASTS,
  dismissToast,
  setToastsPaused,
  toastMessages,
  type ToastPauseReason,
} from './snackbar';

const texts = () => toastMessages.map((toast) => toast.text);
const REASONS: ToastPauseReason[] = ['pointer', 'focus', 'hidden'];

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers();
  snackbar.setTimeout(DEFAULT_TOAST_MS);
});

afterEach(() => {
  for (const toast of [...toastMessages]) dismissToast(toast.id);
  for (const reason of REASONS) setToastsPaused(reason, false);
  Reflect.deleteProperty(document, 'hidden');
  vi.useRealTimers();
});

describe('setError / fireSuccess (the existing call sites)', () => {
  it('shows an error and a success toast for the default 7 s', () => {
    expect(DEFAULT_TOAST_MS).toBe(7000);
    const error = snackbar.setError('Failed');
    const success = snackbar.fireSuccess('Saved');
    expect(toastMessages).toEqual([
      { id: error, text: 'Failed', theme: 'error' },
      { id: success, text: 'Saved', theme: 'success' },
    ]);
    vi.advanceTimersByTime(6999);
    expect(texts()).toEqual(['Failed', 'Saved']);
    vi.advanceTimersByTime(1);
    expect(toastMessages).toHaveLength(0);
  });

  it('uses the duration set with setTimeout for the toasts that follow', () => {
    snackbar.setTimeout(2000);
    snackbar.setError('Short');
    vi.advanceTimersByTime(1999);
    expect(texts()).toEqual(['Short']);
    vi.advanceTimersByTime(1);
    expect(texts()).toEqual([]);
  });

  it('closes a toast through dismissToast and the plugin alike', () => {
    const first = snackbar.setError('One');
    const second = snackbar.fireSuccess('Two');
    dismissToast(first);
    expect(texts()).toEqual(['Two']);
    snackbar.dismiss(second);
    expect(texts()).toEqual([]);
  });
});

describe('the queue', () => {
  it('shows at most three; a fourth waits with its clock stopped until a place frees', () => {
    expect(MAX_VISIBLE_TOASTS).toBe(3);
    const first = snackbar.show({ text: 'A', theme: 'info' });
    snackbar.show({ text: 'B', theme: 'info' });
    snackbar.show({ text: 'C', theme: 'info' });
    snackbar.show({ text: 'D', theme: 'info', duration: 1000 });

    // D's second passes while it waits: it is not on screen, so it does not count down.
    vi.advanceTimersByTime(2000);
    expect(texts()).toEqual(['A', 'B', 'C', 'D']);

    dismissToast(first);
    vi.advanceTimersByTime(999);
    expect(texts()).toEqual(['B', 'C', 'D']);
    vi.advanceTimersByTime(1);
    expect(texts()).toEqual(['B', 'C']);
  });

  it('starts the waiting toasts in arrival order as the first ones time out', () => {
    for (const text of ['A', 'B', 'C', 'D', 'E']) snackbar.fireSuccess(text);
    vi.advanceTimersByTime(DEFAULT_TOAST_MS);
    expect(texts()).toEqual(['D', 'E']);
    vi.advanceTimersByTime(DEFAULT_TOAST_MS - 1);
    expect(texts()).toEqual(['D', 'E']);
    vi.advanceTimersByTime(1);
    expect(texts()).toEqual([]);
  });
});

describe('pausing', () => {
  it('stops the clocks while the pointer is inside the stack and resumes with the time left', () => {
    snackbar.setError('Read me');
    vi.advanceTimersByTime(3000);
    setToastsPaused('pointer', true);
    vi.advanceTimersByTime(60_000);
    expect(texts()).toEqual(['Read me']);
    setToastsPaused('pointer', false);
    vi.advanceTimersByTime(3999);
    expect(texts()).toEqual(['Read me']);
    vi.advanceTimersByTime(1);
    expect(texts()).toEqual([]);
  });

  it('stays paused until every reason is gone', () => {
    snackbar.fireSuccess('Saved');
    setToastsPaused('pointer', true);
    setToastsPaused('focus', true);
    setToastsPaused('pointer', false);
    vi.advanceTimersByTime(60_000);
    expect(texts()).toEqual(['Saved']);
    setToastsPaused('focus', false);
    vi.advanceTimersByTime(DEFAULT_TOAST_MS);
    expect(texts()).toEqual([]);
  });

  it('pauses while the page is hidden', () => {
    snackbar.fireSuccess('Saved');
    vi.advanceTimersByTime(1000);
    setHidden(true);
    vi.advanceTimersByTime(60_000);
    expect(texts()).toEqual(['Saved']);
    setHidden(false);
    vi.advanceTimersByTime(DEFAULT_TOAST_MS - 1001);
    expect(texts()).toEqual(['Saved']);
    vi.advanceTimersByTime(1);
    expect(texts()).toEqual([]);
  });
});

describe('show with an id and update', () => {
  it('updates a showing toast in place and restarts its countdown', () => {
    snackbar.fireSuccess('Before');
    const id = snackbar.show({ id: 'copy', text: 'Copied', theme: 'success' });
    snackbar.fireSuccess('After');
    vi.advanceTimersByTime(5000);

    expect(snackbar.show({ id: 'copy', text: 'Copied again', theme: 'info' })).toBe(id);
    expect(toastMessages[1]).toEqual({ id: 'copy', text: 'Copied again', theme: 'info' });
    expect(texts()).toEqual(['Before', 'Copied again', 'After']);

    vi.advanceTimersByTime(2000);
    expect(texts()).toEqual(['Copied again']);
    vi.advanceTimersByTime(DEFAULT_TOAST_MS - 2000);
    expect(texts()).toEqual([]);
  });

  it('updates a waiting toast without moving it ahead', () => {
    for (const text of ['A', 'B', 'C']) snackbar.fireSuccess(text);
    snackbar.show({ id: 'later', text: 'D', theme: 'info' });
    snackbar.show({ id: 'later', text: 'D2', theme: 'info' });
    expect(texts()).toEqual(['A', 'B', 'C', 'D2']);
  });

  it('adds a new toast when the id is no longer showing', () => {
    snackbar.show({ id: 7, text: 'Once', theme: 'info', duration: 100 });
    vi.advanceTimersByTime(100);
    expect(texts()).toEqual([]);
    snackbar.show({ id: 7, text: 'Twice', theme: 'info' });
    expect(texts()).toEqual(['Twice']);
  });

  it('keeps a toast with an infinite duration until it is dismissed', () => {
    const id = snackbar.show({ text: 'Sticky', theme: 'info', duration: Infinity });
    vi.advanceTimersByTime(10 * 60_000);
    expect(texts()).toEqual(['Sticky']);
    snackbar.dismiss(id);
    expect(texts()).toEqual([]);
  });

  it('changes text, theme and duration through update, and refuses an unknown id', () => {
    const id = snackbar.show({ text: 'Sending', theme: 'pending' });
    vi.advanceTimersByTime(60_000);
    expect(toastMessages[0]?.theme).toBe('pending');

    expect(snackbar.update(id, { text: 'Sent', theme: 'success', duration: 1500 })).toBe(true);
    expect(toastMessages[0]).toEqual({ id, text: 'Sent', theme: 'success' });
    vi.advanceTimersByTime(1499);
    expect(texts()).toEqual(['Sent']);
    vi.advanceTimersByTime(1);
    expect(texts()).toEqual([]);

    expect(snackbar.update(id, { text: 'Gone' })).toBe(false);
    expect(texts()).toEqual([]);
  });

  it('keeps a duration the caller asked for when a later update names none', () => {
    const id = snackbar.show({ text: 'Copied', theme: 'success', duration: 1000 });
    snackbar.update(id, { text: 'Copied twice' });
    vi.advanceTimersByTime(1000);
    expect(texts()).toEqual([]);
  });
});

describe('promise', () => {
  it('shows a pending toast with no timeout and turns the same toast into the success', async () => {
    let resolve!: (value: number) => void;
    const work = new Promise<number>((done) => { resolve = done; });
    const returned = snackbar.promise(work, { pending: 'Sending', success: (n) => `Sent ${n}`, error: 'Failed' });
    expect(returned).toBe(work);

    const [pending] = toastMessages;
    expect(pending).toMatchObject({ text: 'Sending', theme: 'pending' });
    vi.advanceTimersByTime(10 * 60_000);
    expect(texts()).toEqual(['Sending']);

    resolve(3);
    await expect(returned).resolves.toBe(3);
    expect(toastMessages).toEqual([{ id: pending!.id, text: 'Sent 3', theme: 'success' }]);
    vi.advanceTimersByTime(DEFAULT_TOAST_MS);
    expect(texts()).toEqual([]);
  });

  it('turns the same toast into the error and still rejects for the caller', async () => {
    let reject!: (error: Error) => void;
    const work = new Promise<void>((_, fail) => { reject = fail; });
    const returned = snackbar.promise(work, { pending: 'Sending', success: 'Sent', error: (e) => `Failed: ${(e as Error).message}` });
    const id = toastMessages[0]!.id;

    reject(new Error('timeout'));
    await expect(returned).rejects.toThrow('timeout');
    expect(toastMessages).toEqual([{ id, text: 'Failed: timeout', theme: 'error' }]);
  });

  it('shows the result again when the pending toast was closed meanwhile', async () => {
    const work = Promise.reject(new Error('no'));
    snackbar.promise(work, { pending: 'Sending', success: 'Sent', error: 'Failed' }).catch(() => undefined);
    dismissToast(toastMessages[0]!.id);
    await work.catch(() => undefined);
    expect(toastMessages).toMatchObject([{ text: 'Failed', theme: 'error' }]);
  });
});
