/**
 * The worker's wake-up listeners, added in its FIRST evaluation.
 *
 * Chrome wakes a stopped MV3 worker for a push, a notification click, a push
 * subscription change, a page's `chrome.runtime.connect()` or its
 * `chrome.runtime.sendMessage()`, and dispatches
 * the event once the script's first evaluation is over. Only listeners added
 * by then receive it. `chrome.runtime.onInstalled` (install, update) is
 * dispatched the same way, once, right after the first evaluation.
 *
 * The background bundle is one iife that rollup-plugin-tla makes async, so its
 * first evaluation ends at the first top-level `await __vite__initWasm(...)`.
 * The modules that handle these events are placed after that await, so a
 * listener they add is too late:
 * - a push that woke the worker was dropped ("Event handler of 'push' event
 *   must be added on the initial evaluation of worker script");
 * - a page that connected while the worker was starting got a port that never
 *   reached its handler (`store-sync` left pages without store updates until a
 *   reload, issue seen on preprod and worked around page-side in #1802);
 * - a request that woke the worker failed with "Could not establish connection.
 *   Receiving end does not exist." (only unlock retried, unlockTransport.ts);
 * - `onInstalled` never ran: no update notification, no install language, and
 *   the usage counters never saw an install.
 *
 * This module imports nothing and is imported first by `background.ts`, so
 * Rollup emits it ahead of every wasm await. In the worker it adds the
 * listeners at once and holds what arrives early:
 * - a push event, inside `waitUntil`, until `notifyBackground.ts` installs its
 *   handler (`setWorkerEventHandler`);
 * - a port, with its messages buffered, until `background.ts` has registered
 *   every connect handler (`addWorkerConnectHandler`) and calls
 *   `openWorkerGates()` at the end of its body. Each handler then gets the
 *   port, and the buffered messages are replayed, in order, to the listeners the
 *   handlers added to `port.onMessage`;
 * - a request for the worker (`sender` webpage or options, with a `method`),
 *   its channel kept open, until the same point (`addWorkerMessageListener`,
 *   `openWorkerGates()`). It then goes to the listeners with its own
 *   `sendResponse`, as Chrome would have delivered it;
 * - an install or update, kept for the life of the worker, and handed to each
 *   handler as it registers (`addWorkerInstalledHandler`).
 * Nothing is held longer than `HOLD_LIMIT_MS`: if start-up never gets that far,
 * a held push is let go, a held port is disconnected (the page reconnects) and a
 * held request is answered with an error.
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

// ------------------------------------------------------------------ messages

/** Chrome's own onMessage callback type: return true to answer later through sendResponse. */
export type WorkerMessageListener = Parameters<typeof chrome.runtime.onMessage.addListener>[0];

/**
 * Requests only the worker answers: what `BackgroundController` dispatches
 * (messaging.ts: `sender` is SENDER.webpage or SENDER.options and there is a
 * `method`). Anything else (Bring's `from: 'bringweb3'`, a broadcast meant for
 * pages) is never held, so the gate never answers in another listener's place.
 */
export function isWorkerRequest(message: unknown): boolean {
  if (typeof message !== 'object' || message === null) return false;
  const m = message as { sender?: unknown; method?: unknown };
  return (m.sender === 'webpage' || m.sender === 'options') && typeof m.method === 'string' && m.method.length > 0;
}

/** What a request still held after `HOLD_LIMIT_MS` is answered (the `{ error }` shape senders already handle). */
export const WORKER_NOT_READY = 'The wallet did not finish starting. Try again.';

/**
 * What a released request no listener answers gets: the text of Chrome's own
 * lastError in that case, in the `{ error }` shape `Messaging.sendTo*` resolve with,
 * so the sender sees what it would have seen from an awake worker.
 */
export const NO_RESPONSE = 'The message port closed before a response was received.';

/** At most this many requests are held while the worker starts; the next ones get WORKER_NOT_READY at once. */
export const MAX_HELD_MESSAGES = 500;

export interface WorkerMessageGate {
  /** The `chrome.runtime.onMessage` listener. */
  listener: WorkerMessageListener;
  /** Adds a message listener; returns its removal. */
  addListener(listener: WorkerMessageListener): () => void;
  /** Every listener is registered: answer the held requests, and pass the next ones straight on. */
  open(): void;
}

interface HeldMessage {
  message: unknown;
  sender: chrome.runtime.MessageSender;
  sendResponse: (response?: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function createWorkerMessageGate(holdLimitMs = HOLD_LIMIT_MS): WorkerMessageGate {
  const listeners = new Set<WorkerMessageListener>();
  const held: HeldMessage[] = [];
  let opened = false;

  /** Chrome's rule over every listener: the channel stays open when one returns true. */
  const dispatch = (message: unknown, sender: chrome.runtime.MessageSender, sendResponse: (response?: unknown) => void): boolean => {
    let keepOpen = false;
    for (const l of [...listeners]) {
      try {
        // Chrome's type says void, but its contract is `return true` to answer later.
        const result: unknown = l(message, sender, sendResponse);
        if (result === true) keepOpen = true;
      } catch (e) { console.error('[workerEventGate] message listener failed', e); }
    }
    return keepOpen;
  };

  return {
    listener: (message, sender, sendResponse) => {
      if (opened) return dispatch(message, sender, sendResponse) || undefined;
      if (!isWorkerRequest(message)) return undefined;
      if (held.length >= MAX_HELD_MESSAGES) {
        sendResponse({ error: WORKER_NOT_READY });
        return undefined;
      }
      const entry: HeldMessage = {
        message,
        sender,
        sendResponse,
        timer: setTimeout(() => {
          const i = held.indexOf(entry);
          if (i >= 0) held.splice(i, 1);
          console.warn(`[workerEventGate] request not handled after ${holdLimitMs} ms; answered with an error`);
          try { sendResponse({ error: WORKER_NOT_READY }); } catch { /* the sender is gone */ }
        }, holdLimitMs),
      };
      held.push(entry);
      return true; // keeps the channel open until the request is released
    },
    addListener: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    open: () => {
      if (opened) return;
      opened = true;
      for (const entry of held.splice(0)) {
        clearTimeout(entry.timer);
        let answered = false;
        const sendResponse = (response?: unknown) => { answered = true; entry.sendResponse(response); };
        // This gate returned true for it, so the channel is open whatever the
        // listeners do: close it if none answers, with what Chrome would have said.
        if (!dispatch(entry.message, entry.sender, sendResponse) && !answered) {
          try { entry.sendResponse({ error: NO_RESPONSE }); } catch { /* the sender is gone */ }
        }
      }
    },
  };
}

/** The `chrome.runtime.onInstalled` details a handler receives. */
export type WorkerInstalledDetails = chrome.runtime.InstalledDetails;
export type WorkerInstalledHandler = (details: WorkerInstalledDetails) => void;

/**
 * At most this many onInstalled events are kept for handlers that register later. Chrome sends one
 * only for an install, an update or a Chrome update, so a worker sees one at most in practice; past
 * the cap the newer events still reach the handlers already registered, and are not kept.
 */
export const MAX_KEPT_INSTALLS = 8;

export interface WorkerInstalledGate {
  /** The `chrome.runtime.onInstalled` listener. */
  listener: (details: WorkerInstalledDetails) => void;
  /** Adds a handler, which first gets every event already seen; returns its removal. */
  addHandler(handler: WorkerInstalledHandler): () => void;
}

/**
 * Chrome fires onInstalled once, right after the worker's first evaluation, so a
 * handler registered after the first top-level await would never see it. The
 * gate keeps what it saw and hands it to each handler as it registers. No hold
 * limit: the event is not a request waiting for an answer.
 */
export function createWorkerInstalledGate(): WorkerInstalledGate {
  const handlers = new Set<WorkerInstalledHandler>();
  const seen: WorkerInstalledDetails[] = [];
  const run = (handler: WorkerInstalledHandler, details: WorkerInstalledDetails) => {
    try { handler(details); } catch (e) { console.error('[workerEventGate] onInstalled handler failed', e); }
  };
  return {
    listener: (details) => {
      if (seen.length < MAX_KEPT_INSTALLS) seen.push(details);
      for (const handler of [...handlers]) run(handler, details);
    },
    addHandler: (handler) => {
      handlers.add(handler);
      for (const details of seen) run(handler, details);
      return () => { handlers.delete(handler); };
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
const messageGate = createWorkerMessageGate();
const installedGate = createWorkerInstalledGate();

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

/**
 * Registers a `chrome.runtime.onMessage` listener of the worker, with Chrome's
 * contract: answer through `sendResponse`, and return `true` (the boolean, not a
 * Promise) to answer later. The gate treats only `true` as a claim, so an async
 * listener must still return `true` itself. In the worker it goes through the
 * gate; anywhere else it is a plain listener, as for addWorkerConnectHandler.
 */
export function addWorkerMessageListener(listener: WorkerMessageListener): () => void {
  if (isServiceWorker) return messageGate.addListener(listener);
  // Not the worker: the guard only looks for `….runtime.onMessage.addListener(` calls.
  const onMessage = chrome.runtime.onMessage;
  onMessage.addListener(listener);
  return () => onMessage.removeListener(listener);
}

/**
 * Registers a `chrome.runtime.onInstalled` handler of the worker. In the worker it
 * goes through the gate, so a handler registered after the first top-level await
 * still gets the install or update that started this worker; anywhere else it
 * is a plain listener, as for addWorkerConnectHandler.
 */
export function addWorkerInstalledHandler(handler: WorkerInstalledHandler): () => void {
  if (isServiceWorker) return installedGate.addHandler(handler);
  // Not the worker: the guard only looks for `….runtime.onInstalled.addListener(` calls.
  const onInstalled = chrome.runtime.onInstalled;
  onInstalled.addListener(handler);
  return () => onInstalled.removeListener(handler);
}

/** Called once, last, by `background.ts`: every connect handler and message listener is registered. */
export function openWorkerGates(): void {
  connectGate.open();
  messageGate.open();
}

// Literal event names, at module top level: the build guard looks for exactly these calls.
if (isServiceWorker) {
  const worker = globalThis as unknown as { addEventListener: (type: string, listener: (event: never) => void) => void };
  worker.addEventListener('push', gate.listener('push') as (event: never) => void);
  worker.addEventListener('notificationclick', gate.listener('notificationclick') as (event: never) => void);
  worker.addEventListener('pushsubscriptionchange', gate.listener('pushsubscriptionchange') as (event: never) => void);
  chrome.runtime.onConnect.addListener(connectGate.listener);
  chrome.runtime.onMessage.addListener(messageGate.listener);
  chrome.runtime.onInstalled.addListener(installedGate.listener);
}
