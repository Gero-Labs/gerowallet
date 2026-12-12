import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkerConnectGate, createWorkerEventGate, createWorkerInstalledGate, createWorkerMessageGate, HOLD_LIMIT_MS, isWorkerRequest, MAX_HELD_MESSAGES, MAX_KEPT_INSTALLS, NO_RESPONSE, WORKER_NOT_READY, type WorkerMessageListener } from './workerEventGate';
import { SENDER } from './config';

function fakeEvent() {
  const extended: Array<Promise<unknown>> = [];
  return { extended, event: { waitUntil: (p: Promise<unknown>) => { extended.push(p); } } };
}

describe('workerEventGate', () => {
  it('holds an event that arrives before its handler, inside waitUntil, and releases it once the handler is installed', async () => {
    const gate = createWorkerEventGate();
    const { extended, event } = fakeEvent();

    gate.listener('push')(event);
    // waitUntil is called during dispatch, before any handler exists.
    expect(extended).toHaveLength(1);

    const handler = vi.fn(async () => 'done');
    let settled = false;
    void extended[0].then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);

    gate.setHandler('push', handler);
    await extended[0];
    expect(handler).toHaveBeenCalledWith(event);
    expect(settled).toBe(true);
  });

  it('runs an installed handler in the dispatch turn, before waitUntil (a synthetic event has no usable one)', () => {
    const gate = createWorkerEventGate();
    const handler = vi.fn(async () => undefined);
    gate.setHandler('notificationclick', handler);

    gate.listener('notificationclick')({});
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('releases every held event of that type, in order, and only that type', async () => {
    const gate = createWorkerEventGate();
    const a = fakeEvent();
    const b = fakeEvent();
    const other = fakeEvent();
    gate.listener('push')(a.event);
    gate.listener('push')(b.event);
    gate.listener('pushsubscriptionchange')(other.event);

    const seen: unknown[] = [];
    gate.setHandler('push', (async (event: unknown) => { seen.push(event); }) as never);
    await Promise.all([a.extended[0], b.extended[0]]);
    expect(seen).toEqual([a.event, b.event]);

    const change = vi.fn(async () => undefined);
    gate.setHandler('pushsubscriptionchange', change);
    await other.extended[0];
    expect(change).toHaveBeenCalledWith(other.event);
  });

  it('never rejects the promise handed to waitUntil, even when the handler fails', async () => {
    const gate = createWorkerEventGate();
    gate.setHandler('push', async () => { throw new Error('boom'); });
    const { extended, event } = fakeEvent();
    gate.listener('push')(event);
    await expect(extended[0]).resolves.toBeUndefined();
  });

  it('survives an event whose waitUntil throws', () => {
    const gate = createWorkerEventGate();
    const handler = vi.fn(async () => undefined);
    gate.setHandler('push', handler);
    expect(() => gate.listener('push')({ waitUntil: () => { throw new Error('not extendable'); } })).not.toThrow();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('lets a held event go after the hold limit, and never calls a handler installed later for it', async () => {
    vi.useFakeTimers();
    try {
      const gate = createWorkerEventGate();
      const { extended, event } = fakeEvent();
      gate.listener('push')(event);
      vi.advanceTimersByTime(HOLD_LIMIT_MS);
      await expect(extended[0]).resolves.toBeUndefined();
      const late = vi.fn(async () => undefined);
      gate.setHandler('push', late);
      await Promise.resolve();
      expect(late).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

/** A chrome.events.Event stand-in: methods on the prototype, as in Chrome's bindings. */
class FakeEvent<L extends (...args: never[]) => void> {
  listeners: L[] = [];
  addListener(l: L) { this.listeners.push(l); }
  removeListener(l: L) { this.listeners = this.listeners.filter((x) => x !== l); }
  hasListener(l: L) { return this.listeners.includes(l); }
  fire(...args: Parameters<L>) { for (const l of [...this.listeners]) l(...args); }
}

function fakePort(name = 'store-sync') {
  const port = {
    name,
    onMessage: new FakeEvent<(message: unknown, port: unknown) => void>(),
    onDisconnect: new FakeEvent<(port: unknown) => void>(),
    disconnect: vi.fn(),
    postMessage: vi.fn(),
  };
  return { port, asPort: port as unknown as chrome.runtime.Port };
}

describe('worker connect gate', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('holds a port that connects before the gate opens, then replays its messages, in order, to the listeners its handler added', () => {
    const gate = createWorkerConnectGate();
    const { port, asPort } = fakePort();
    gate.listener(asPort);
    port.onMessage.fire({ type: 'STORE_SUBSCRIBE', storeName: 'a' }, port);
    port.onMessage.fire({ type: 'STORE_SUBSCRIBE', storeName: 'b' }, port);

    const seen: Array<[unknown, unknown]> = [];
    const handler = vi.fn((p: chrome.runtime.Port) => { p.onMessage.addListener((m, from) => { seen.push([m, from]); }); });
    gate.addHandler(handler);
    expect(handler).not.toHaveBeenCalled();

    gate.open();
    expect(handler).toHaveBeenCalledWith(asPort);
    expect(seen).toEqual([[{ type: 'STORE_SUBSCRIBE', storeName: 'a' }, port], [{ type: 'STORE_SUBSCRIBE', storeName: 'b' }, port]]);

    // Later messages arrive once, through the handler's own listener only (the buffer is gone).
    port.onMessage.fire({ type: 'later' }, port);
    expect(seen).toHaveLength(3);
    expect(port.onMessage.listeners).toHaveLength(1);
    expect(port.onDisconnect.listeners).toHaveLength(0);
    // The patched addListener was taken off again: the prototype method is back.
    expect(Object.prototype.hasOwnProperty.call(port.onMessage, 'addListener')).toBe(false);
  });

  it('gives every handler the held port, even when one throws', () => {
    const gate = createWorkerConnectGate();
    const { asPort } = fakePort();
    gate.listener(asPort);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const after = vi.fn();
    gate.addHandler(() => { throw new Error('boom'); });
    gate.addHandler(after);
    gate.open();
    expect(after).toHaveBeenCalledWith(asPort);
    error.mockRestore();
  });

  it('passes a port straight on once open, and a removed handler gets nothing', () => {
    const gate = createWorkerConnectGate();
    const kept = vi.fn();
    const removed = vi.fn();
    gate.addHandler(kept);
    const remove = gate.addHandler(removed);
    gate.open();
    remove();
    const { port, asPort } = fakePort();
    gate.listener(asPort);
    expect(kept).toHaveBeenCalledWith(asPort);
    expect(removed).not.toHaveBeenCalled();
    expect(port.onMessage.listeners).toHaveLength(0);
  });

  it('still delivers a held port whose onMessage refuses the replay wrap, and the other held ports too', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const gate = createWorkerConnectGate();
    const frozen = fakePort('a');
    const other = fakePort('b');
    gate.listener(frozen.asPort);
    frozen.port.onMessage.fire({ type: 'early' }, frozen.port);
    Object.preventExtensions(frozen.port.onMessage);
    gate.listener(other.asPort);
    const handler = vi.fn();
    gate.addHandler(handler);
    gate.open();
    expect(handler.mock.calls.map((c) => c[0])).toEqual([frozen.asPort, other.asPort]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cannot replay 1 early message'), expect.anything());
    warn.mockRestore();
  });

  it('drops a held port that disconnects before the gate opens', () => {
    const gate = createWorkerConnectGate();
    const { port, asPort } = fakePort();
    gate.listener(asPort);
    port.onDisconnect.fire(port);
    const handler = vi.fn();
    gate.addHandler(handler);
    gate.open();
    expect(handler).not.toHaveBeenCalled();
  });

  it('disconnects a port still held after the hold limit, so the page can connect again', () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const gate = createWorkerConnectGate();
    const { port, asPort } = fakePort();
    gate.listener(asPort);
    vi.advanceTimersByTime(HOLD_LIMIT_MS);
    expect(port.disconnect).toHaveBeenCalledTimes(1);
    const handler = vi.fn();
    gate.addHandler(handler);
    gate.open();
    expect(handler).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('does not let the hold timer fire for a port that was released in time', () => {
    vi.useFakeTimers();
    const gate = createWorkerConnectGate();
    const { port, asPort } = fakePort();
    gate.listener(asPort);
    gate.open();
    vi.advanceTimersByTime(HOLD_LIMIT_MS * 2);
    expect(port.disconnect).not.toHaveBeenCalled();
  });
});

describe('worker message gate', () => {
  afterEach(() => { vi.useRealTimers(); });
  const sender = { id: 'ext' } as chrome.runtime.MessageSender;
  const request = (method = 'BACKGROUND_READY') => ({ method, data: {}, id: 'r1', target: 'gerowallet', sender: SENDER.options });

  it('recognises the requests BackgroundController answers, with the same sender names as config.ts', () => {
    expect(isWorkerRequest({ method: 'X', sender: SENDER.options })).toBe(true);
    expect(isWorkerRequest({ method: 'X', sender: SENDER.webpage })).toBe(true);
    expect(isWorkerRequest({ method: 'X', sender: SENDER.extension })).toBe(false);
    expect(isWorkerRequest({ from: 'bringweb3', action: 'x' })).toBe(false);
    expect(isWorkerRequest({ sender: SENDER.options })).toBe(false);
    expect(isWorkerRequest('BACKGROUND_READY')).toBe(false);
    expect(isWorkerRequest(null)).toBe(false);
  });

  it('holds a request that arrives before the gate opens, keeping its channel open, and answers it through the listener once open', () => {
    const gate = createWorkerMessageGate();
    const sendResponse = vi.fn();
    expect(gate.listener(request(), sender, sendResponse)).toBe(true);

    const listener = vi.fn(((message, from, respond) => { respond({ ready: true, method: (message as { method: string }).method, from }); return true; }) as WorkerMessageListener);
    gate.addListener(listener);
    expect(listener).not.toHaveBeenCalled();
    gate.open();
    expect(sendResponse).toHaveBeenCalledTimes(1);
    expect(sendResponse).toHaveBeenCalledWith({ ready: true, method: 'BACKGROUND_READY', from: sender });
  });

  it('lets a listener answer a released request later (return true)', async () => {
    const gate = createWorkerMessageGate();
    const sendResponse = vi.fn();
    gate.listener(request(), sender, sendResponse);
    gate.addListener(((_m, _s, respond) => { void Promise.resolve().then(() => respond('later')); return true; }) as WorkerMessageListener);
    gate.open();
    expect(sendResponse).not.toHaveBeenCalled();
    await Promise.resolve();
    await Promise.resolve();
    expect(sendResponse).toHaveBeenCalledWith('later');
  });

  it('closes the channel of a released request no listener claims, with the error Chrome would give', () => {
    const gate = createWorkerMessageGate();
    const sendResponse = vi.fn();
    gate.listener(request('UNKNOWN'), sender, sendResponse);
    gate.addListener((() => false) as WorkerMessageListener);
    gate.open();
    expect(sendResponse).toHaveBeenCalledTimes(1);
    expect(sendResponse).toHaveBeenCalledWith({ error: NO_RESPONSE });
  });

  it('holds at most MAX_HELD_MESSAGES requests and answers the next ones at once', () => {
    const gate = createWorkerMessageGate();
    for (let i = 0; i < MAX_HELD_MESSAGES; i++) expect(gate.listener(request(), sender, vi.fn())).toBe(true);
    const over = vi.fn();
    expect(gate.listener(request(), sender, over)).toBeUndefined();
    expect(over).toHaveBeenCalledWith({ error: WORKER_NOT_READY });
  });

  it('never holds or answers a message that is not a worker request (Bring, broadcasts)', () => {
    const gate = createWorkerMessageGate();
    const sendResponse = vi.fn();
    expect(gate.listener({ from: 'bringweb3', action: 'x' }, sender, sendResponse)).toBeUndefined();
    expect(gate.listener({ event: 'x', sender: SENDER.extension }, sender, sendResponse)).toBeUndefined();
    const listener = vi.fn();
    gate.addListener(listener as unknown as WorkerMessageListener);
    gate.open();
    expect(listener).not.toHaveBeenCalled();
    expect(sendResponse).not.toHaveBeenCalled();
  });

  it('once open, passes every message to the listeners and keeps the channel open only when one returns true', () => {
    const gate = createWorkerMessageGate();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const quiet = vi.fn(() => false);
    gate.addListener((() => { throw new Error('boom'); }) as WorkerMessageListener);
    gate.addListener(quiet as unknown as WorkerMessageListener);
    gate.open();
    expect(gate.listener({ from: 'bringweb3' }, sender, vi.fn())).toBeUndefined();
    expect(quiet).toHaveBeenCalledTimes(1);
    const remove = gate.addListener((() => true) as WorkerMessageListener);
    expect(gate.listener(request(), sender, vi.fn())).toBe(true);
    remove();
    expect(gate.listener(request(), sender, vi.fn())).toBeUndefined();
    error.mockRestore();
  });

  it('answers a request still held after the hold limit with an error, and does not dispatch it later', () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const gate = createWorkerMessageGate();
    const sendResponse = vi.fn();
    gate.listener(request(), sender, sendResponse);
    vi.advanceTimersByTime(HOLD_LIMIT_MS);
    expect(sendResponse).toHaveBeenCalledWith({ error: WORKER_NOT_READY });
    const listener = vi.fn();
    gate.addListener(listener as unknown as WorkerMessageListener);
    gate.open();
    expect(listener).not.toHaveBeenCalled();
    expect(sendResponse).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('does not answer a request twice when the listener answered synchronously and returned nothing', () => {
    const gate = createWorkerMessageGate();
    const sendResponse = vi.fn();
    gate.listener(request(), sender, sendResponse);
    gate.addListener(((_m, _s, respond) => { respond('now'); }) as WorkerMessageListener);
    gate.open();
    expect(sendResponse).toHaveBeenCalledTimes(1);
    expect(sendResponse).toHaveBeenCalledWith('now');
  });
});

describe('worker installed gate', () => {
  const install = { reason: 'install' } as chrome.runtime.InstalledDetails;
  const update = { reason: 'update', previousVersion: '2.8.1' } as chrome.runtime.InstalledDetails;

  it('hands an install that fired before the handler registered to the handler, once (the late-listener bug)', () => {
    const gate = createWorkerInstalledGate();
    gate.listener(install);
    const handler = vi.fn();
    gate.addHandler(handler);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(install);
  });

  it('passes later events straight to registered handlers, and stops after removal', () => {
    const gate = createWorkerInstalledGate();
    const handler = vi.fn();
    const remove = gate.addHandler(handler);
    expect(handler).not.toHaveBeenCalled();
    gate.listener(update);
    expect(handler).toHaveBeenCalledWith(update);
    remove();
    gate.listener(install);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('keeps a failing handler from stopping the others', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const gate = createWorkerInstalledGate();
    gate.listener(install);
    const after = vi.fn();
    gate.addHandler(() => { throw new Error('boom'); });
    gate.addHandler(after);
    expect(after).toHaveBeenCalledWith(install);
    error.mockRestore();
  });

  it('keeps at most MAX_KEPT_INSTALLS events for late handlers', () => {
    const gate = createWorkerInstalledGate();
    for (let i = 0; i < MAX_KEPT_INSTALLS + 3; i++) gate.listener(update);
    const handler = vi.fn();
    gate.addHandler(handler);
    expect(handler).toHaveBeenCalledTimes(MAX_KEPT_INSTALLS);
  });
});
