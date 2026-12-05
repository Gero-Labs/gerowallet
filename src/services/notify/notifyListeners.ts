import type { GatedWorkerEvent, GatedWorkerHandler } from '@/chrome/workerEventGate';

/**
 * What `installNotifyListeners()` (notifyBackground.ts) wires into the worker's
 * event gate. Kept apart from notifyBackground so it can be tested without that
 * module's whole dependency graph.
 */
export interface NotifyListenerDeps {
  setHandler: (type: GatedWorkerEvent, handler: GatedWorkerHandler) => void;
  handlePush: (text: string | null) => Promise<unknown>;
  handleNotificationClick: (notification: { data?: unknown; tag?: string; close(): void }) => Promise<unknown>;
  reassert: () => Promise<unknown>;
  /** Whether the worker has a push registration (feature detection). */
  pushSupported: () => boolean;
  /** Creates the daily re-assert alarm. */
  scheduleDailyReassert: () => void;
  log: (message: string) => void;
}

/**
 * Installs the push, notificationclick and pushsubscriptionchange handlers.
 * The listeners themselves are added by `src/chrome/workerEventGate.ts` in the
 * worker's first evaluation (notifyBackground runs after the wasm awaits, too
 * late for an event that wakes the worker); the gate holds such an event until
 * now. All three are installed even without a push registration, so the gate
 * never holds an event for a handler that would not come; only the alarm is
 * feature-detected. `push` starts its work BEFORE waitUntil (a synthetic
 * PushEvent has no usable one).
 */
export function installNotifyHandlers(deps: NotifyListenerDeps): void {
  deps.setHandler('push', ((event: { data?: { text(): string } | null }) =>
    deps.handlePush(event.data ? event.data.text() : null).then(() => undefined, (e) => deps.log(`push handler failed: ${String(e)}`))) as GatedWorkerHandler);
  deps.setHandler('notificationclick', ((event: { notification: { data?: unknown; tag?: string; close(): void } }) =>
    deps.handleNotificationClick(event.notification).then(() => undefined, (e) => deps.log(`notificationclick failed: ${String(e)}`))) as GatedWorkerHandler);
  deps.setHandler('pushsubscriptionchange', (() => deps.reassert()) as GatedWorkerHandler);
  if (!deps.pushSupported()) return;
  deps.scheduleDailyReassert();
}

/** How long a re-assert waits for the worker's wallet list before it gives up (and changes nothing). */
export const WALLETS_LOAD_LIMIT_MS = 60_000;

/** `p`, or a rejection with `message` once `ms` have passed first. */
export function withinLimit<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    p.then((value) => { clearTimeout(timer); resolve(value); }, (e) => { clearTimeout(timer); reject(e); });
  });
}
