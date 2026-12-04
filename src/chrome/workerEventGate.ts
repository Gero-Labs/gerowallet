/**
 * The worker's wake-up listeners, added in its FIRST evaluation.
 *
 * Chrome wakes a stopped MV3 worker for a push, a notification click, a push
 * subscription change or a page's `chrome.runtime.connect()`, and dispatches
 * the event once the script's first evaluation is over. Only listeners added
 * by then receive it.
 *
 * The background bundle is one iife that rollup-plugin-tla makes async, so its
 * first evaluation ends at the first top-level `await __vite__initWasm(...)`.
 * The modules that handle these events are placed after that await, so a
 * listener they add is too late:
 * - a push that woke the worker was dropped ("Event handler of 'push' event
 *   must be added on the initial evaluation of worker script");
 * - a page that connected while the worker was starting got a port that never
 *   reached its handler (`store-sync` left pages without store updates until a
 *   reload, issue seen on preprod and worked around page-side in #1802).
 *
 * This module imports nothing and is imported first by `background.ts`, so
 * Rollup emits it ahead of every wasm await. In the worker it adds the
 * listeners at once and holds what arrives early:
 * - a push event, inside `waitUntil`, until `notifyBackground.ts` installs its
 *   handler (`setWorkerEventHandler`);
 * - a port, with its messages buffered, until `background.ts` has registered
 *   every connect handler (`addWorkerConnectHandler`) and calls
 *   `openWorkerConnectGate()` at the end of its body. Each handler then gets the
 *   port, and the buffered messages are replayed, in order, to the listeners the
 *   handlers added to `port.onMessage`.
 * Nothing is held longer than `HOLD_LIMIT_MS`: if start-up never gets that far,
 * a held push is let go and a held port is disconnected (the page reconnects).
 *
 * `scripts/worker-listener-guard.mjs` fails the build if any of these
 * listeners is added later.
 */

/** How long an early event waits for its handler before it is let go. */
export const HOLD_LIMIT_MS = 60_000;

// ---------------------------------------------------------------- push events

export type GatedWorkerEvent = 'push' | 'notificationclick' | 'pushsubscriptionchange';

type ExtendableEvent = { waitUntil?: (p: Promise<unknown>) => void };

/** The real handler. Its promise is what the event waits for; it should not reject. */
export type GatedWorkerHandler = (event: never) => Promise<unknown>;

export interface WorkerEventGate {
  /** The listener to add for `type`. */
  listener(type: GatedWorkerEvent): (event: ExtendableEvent) => void;
  /** Installs the real handler and releases the events held for it. */
  setHandler(type: GatedWorkerEvent, handler: GatedWorkerHandler): void;
}

export function createWorkerEventGate(holdLimitMs = HOLD_LIMIT_MS): WorkerEventGate {
  const handlers = new Map<GatedWorkerEvent, GatedWorkerHandler>();
  const waiting = new Map<GatedWorkerEvent, Array<(handler: GatedWorkerHandler | null) => void>>();

  /** The handler once installed, or null when it is not within `holdLimitMs`. */
  const handlerFor = (type: GatedWorkerEvent): Promise<GatedWorkerHandler | null> => new Promise((resolve) => {
    const list = waiting.get(type) ?? [];
    const timer = setTimeout(() => {
      const i = list.indexOf(release);
      if (i >= 0) list.splice(i, 1);
      console.warn(`[workerEventGate] no ${type} handler after ${holdLimitMs} ms; the event is dropped`);
      resolve(null);
    }, holdLimitMs);
    const release = (handler: GatedWorkerHandler | null) => { clearTimeout(timer); resolve(handler); };
    list.push(release);
    waiting.set(type, list);
  });

  return {
    listener: (type) => (event) => {
      const ready = handlers.get(type);
      // Installed: start the work in this turn, as before (a synthetic PushEvent
      // has no usable waitUntil). Not yet: wait for it, kept alive by waitUntil.
      const work = ready
        ? ready(event as never)
        : handlerFor(type).then((handler) => handler?.(event as never));
      const settled = work.then(() => undefined, () => undefined);
      try { event.waitUntil?.(settled); } catch { /* synthetic or no longer extendable */ }
    },
    setHandler: (type, handler) => {
      handlers.set(type, handler);
      const held = waiting.get(type) ?? [];
      waiting.delete(type);
      for (const release of held) release(handler);
    },
  };
}

// --------------------------------------------------------------------- ports

type PortListener = (message: unknown, port: chrome.runtime.Port) => void;
export type WorkerConnectHandler = (port: chrome.runtime.Port) => void;

export interface WorkerConnectGate {
  /** The `chrome.runtime.onConnect` listener. */
  listener(port: chrome.runtime.Port): void;
  /** Adds a connect handler; returns its removal. */
  addHandler(handler: WorkerConnectHandler): () => void;
  /** Every start-up handler is registered: release the held ports, and pass the next ones straight on. */
  open(): void;
}

interface HeldPort {
  port: chrome.runtime.Port;
  messages: unknown[];
  stop(): void;
}

export function createWorkerConnectGate(holdLimitMs = HOLD_LIMIT_MS): WorkerConnectGate {
  const handlers = new Set<WorkerConnectHandler>();
  const held: HeldPort[] = [];
  let opened = false;

  const drop = (entry: HeldPort) => {
    const i = held.indexOf(entry);
    if (i >= 0) held.splice(i, 1);
    entry.stop();
  };

  /** Hands `port` to every handler, then replays `messages` to the onMessage listeners they added. */
  const deliver = (port: chrome.runtime.Port, messages: unknown[]) => {
    const added: PortListener[] = [];
    const onMessage = port.onMessage as unknown as { addListener: (l: PortListener) => void; hasListener?: (l: PortListener) => boolean };
    const hadOwn = Object.prototype.hasOwnProperty.call(onMessage, 'addListener');
    const original = onMessage.addListener;
    let wrapped = false;
    try {
      if (messages.length) {
        try {
          onMessage.addListener = (l: PortListener) => { added.push(l); original.call(onMessage, l); };
          wrapped = true;
        } catch (e) {
          // Never seen (Chrome's port events take the property), but if one refuses it the
          // port is still delivered; only its early messages are lost.
          console.warn(`[workerEventGate] cannot replay ${messages.length} early message(s) on port "${port.name}"`, e);
        }
      }
      for (const handler of [...handlers]) {
        try { handler(port); } catch (e) { console.error('[workerEventGate] connect handler failed', e); }
      }
    } finally {
      if (wrapped) {
        if (hadOwn) onMessage.addListener = original;
        else delete (onMessage as { addListener?: unknown }).addListener;
      }
    }
    for (const message of messages) {
      for (const l of added) {
        if (onMessage.hasListener && !onMessage.hasListener(l)) continue;
        try { l(message, port); } catch (e) { console.error('[workerEventGate] port listener failed', e); }
      }
    }
  };

  return {
    listener: (port) => {
      if (opened) { deliver(port, []); return; }
      const messages: unknown[] = [];
      const onMessage = (message: unknown) => { messages.push(message); };
      const onDisconnect = () => drop(entry);
      const timer = setTimeout(() => {
        console.warn(`[workerEventGate] port "${port.name}" not handled after ${holdLimitMs} ms; disconnected`);
        drop(entry);
        try { port.disconnect(); } catch { /* already gone */ }
      }, holdLimitMs);
      const entry: HeldPort = {
        port,
        messages,
        stop: () => {
          clearTimeout(timer);
          port.onMessage.removeListener(onMessage);
          port.onDisconnect.removeListener(onDisconnect);
        },
      };
      port.onMessage.addListener(onMessage);
      port.onDisconnect.addListener(onDisconnect);
      held.push(entry);
    },
    addHandler: (handler) => {
      handlers.add(handler);
      return () => { handlers.delete(handler); };
    },
    open: () => {
      if (opened) return;
      opened = true;
      for (const entry of held.splice(0)) {
        entry.stop();
        deliver(entry.port, entry.messages);
      }
    },
  };
}

// ------------------------------------------------------------------- install

const isServiceWorker = (() => {
  const scope = (globalThis as { ServiceWorkerGlobalScope?: abstract new () => unknown }).ServiceWorkerGlobalScope;
  return typeof scope === 'function' && globalThis instanceof scope;
})();

const gate = createWorkerEventGate();
const connectGate = createWorkerConnectGate();

export const setWorkerEventHandler: WorkerEventGate['setHandler'] = gate.setHandler;

/**
 * Registers a `chrome.runtime.onConnect` handler of the worker. In the worker it
 * goes through the gate; anywhere else (unit tests, a page importing a shared
 * module) it is a plain listener, so nothing there connects through the gate.
 */
export function addWorkerConnectHandler(handler: WorkerConnectHandler): () => void {
  if (isServiceWorker) return connectGate.addHandler(handler);
  // Not the worker, so not a wake-up listener: the guard only looks for
  // `….onConnect.addListener(` calls, and this one is deliberately not in that form.
  const onConnect = chrome.runtime.onConnect;
  onConnect.addListener(handler);
  return () => onConnect.removeListener(handler);
}

/** Called once by `background.ts`, after its last connect handler is registered. */
export function openWorkerConnectGate(): void {
  connectGate.open();
}

// Literal event names, at module top level: the build guard looks for exactly these calls.
if (isServiceWorker) {
  const worker = globalThis as unknown as { addEventListener: (type: string, listener: (event: never) => void) => void };
  worker.addEventListener('push', gate.listener('push') as (event: never) => void);
  worker.addEventListener('notificationclick', gate.listener('notificationclick') as (event: never) => void);
  worker.addEventListener('pushsubscriptionchange', gate.listener('pushsubscriptionchange') as (event: never) => void);
  chrome.runtime.onConnect.addListener(connectGate.listener);
}
