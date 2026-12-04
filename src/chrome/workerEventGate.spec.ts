import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkerConnectGate, createWorkerEventGate, HOLD_LIMIT_MS } from './workerEventGate';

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
