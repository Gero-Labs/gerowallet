import { debugLog } from '@/utils/debug';
import { usageEndpoint } from './usageSwitch';

/** The backend accepts 1-25 events per request. */
const MAX_BATCH = 25;
const QUIET_MS = 2000;

export interface BeaconQueue<T> {
  push(event: T): void;
  flush(): void;
}

function inPage(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined' && typeof navigator !== 'undefined' && typeof fetch === 'function';
}

function send(url: string, events: unknown[]): void {
  try {
    void Promise.resolve(fetch(url, {
      method: 'POST', keepalive: true, credentials: 'omit',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events }),
    })).catch(() => { debugLog('usage beacon: batch not delivered'); });
  } catch { debugLog('usage beacon: batch not sent'); }
}

/**
 * A fire-and-forget batching sender for anonymous counters: 25 events per request, a flush after 2 s
 * of quiet and whenever the page is hidden. Nothing here throws, retries or persists. At a flush the
 * queue is emptied FIRST and `allowed()` is asked after, so a switch turned off with events queued
 * drops them instead of sending them later.
 */
export function createBeaconQueue<T>(opts: { path: string; allowed: () => Promise<boolean> }): BeaconQueue<T> {
  const queue: T[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let listening = false;

  function flush(): void {
    clearTimeout(timer);
    timer = undefined;
    const events = queue.splice(0, queue.length);
    if (!events.length) return;
    try {
      const url = inPage() ? usageEndpoint(opts.path) : null;
      if (!url) return;
      void opts.allowed().then((allowed) => {
        if (!allowed) return;
        for (let start = 0; start < events.length; start += MAX_BATCH) send(url, events.slice(start, start + MAX_BATCH));
      }).catch(() => { debugLog('usage beacon: flush failed'); });
    } catch { debugLog('usage beacon: flush failed'); }
  }

  function flushWhenHidden(): void {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') flush();
  }

  function listen(): void {
    if (listening) return;
    listening = true;
    document.addEventListener('visibilitychange', flushWhenHidden);
    window.addEventListener('pagehide', flush);
  }

  function push(event: T): void {
    try {
      if (!inPage()) return;
      queue.push(event);
      listen();
      clearTimeout(timer);
      if (queue.length >= MAX_BATCH) flush();
      else timer = setTimeout(flush, QUIET_MS);
    } catch { debugLog('usage beacon: event dropped'); }
  }

  return { push, flush };
}
