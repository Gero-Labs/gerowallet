import { afterEach, describe, expect, it, vi } from 'vitest';
import { openNativeFrame } from './nativeFrame';

function fixture() {
  const id = 'a'.repeat(32);
  const origin = 'chrome-extension://' + id;
  const path = 'ownership/runtime/native-frame.html';
  const url = origin + '/' + path;
  const port = {
    disconnect: vi.fn(),
    onMessage: { addListener: vi.fn() },
    onDisconnect: { addListener: vi.fn() },
  };
  const connectNative = vi.fn(() => port);
  const child = {
    document: {},
    location: { origin, href: url },
    chrome: { runtime: { id, connectNative } },
  };
  const frame = Object.assign(new EventTarget(), {
    contentWindow: child, src: '', hidden: false, isConnected: false,
    remove: vi.fn(() => { frame.isConnected = false; }),
  });
  const append = vi.fn(() => { frame.isConnected = true; });
  const createElement = vi.fn(() => frame);
  const parent = { body: { append }, createElement, location: { origin } };
  const permissions = { contains: vi.fn(async () => true), request: vi.fn() };
  const runtime = { id, getURL: vi.fn(() => url), connectNative: vi.fn() };
  vi.stubGlobal('document', parent);
  vi.stubGlobal('chrome', { runtime, permissions });
  const controller = new AbortController();
  const open = () => openNativeFrame(controller.signal);
  const load = () => frame.dispatchEvent(new Event('load'));
  return { parent, runtime, permissions, controller, frame, child, port, connectNative, path, url, open, load };
}

describe('isolated ownership native connection', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('opens only the fixed host from a verified packaged frame and leaves all port events to the caller', async () => {
    const f = fixture();
    const pending = f.open();
    expect(f.runtime.getURL).toHaveBeenCalledExactlyOnceWith(f.path);
    expect(f.parent.createElement).toHaveBeenCalledExactlyOnceWith('iframe');
    expect(f.frame.hidden).toBe(true);
    expect(f.frame.src).toBe(f.url);
    expect(f.parent.body.append).toHaveBeenCalledExactlyOnceWith(f.frame);
    expect(f.permissions.contains).not.toHaveBeenCalled();
    f.load();
    expect(f.connectNative).not.toHaveBeenCalled();
    const session = await pending;
    expect(f.permissions.contains).toHaveBeenCalledExactlyOnceWith({ permissions: ['nativeMessaging'] });
    expect(f.permissions.request).not.toHaveBeenCalled();
    expect(f.connectNative).toHaveBeenCalledExactlyOnceWith('io.gerowallet.ownership');
    expect(f.runtime.connectNative).not.toHaveBeenCalled();
    expect(session.port).toBe(f.port);
    expect(f.port.onMessage.addListener).not.toHaveBeenCalled();
    expect(f.port.onDisconnect.addListener).not.toHaveBeenCalled();
    expect(f.frame.isConnected).toBe(true);
    session.close();
    session.close();
    f.controller.abort();
    expect(f.port.disconnect).toHaveBeenCalledOnce();
    expect(f.frame.remove).toHaveBeenCalledOnce();
  });

  it.each(['aborted', 'no body', 'parent origin', 'unpackaged URL'])('rejects %s before creating a frame', async reason => {
    const f = fixture();
    if (reason === 'aborted') f.controller.abort();
    if (reason === 'no body') Object.assign(f.parent, { body: null });
    if (reason === 'parent origin') f.parent.location.origin = 'https://example.invalid';
    if (reason === 'unpackaged URL') f.runtime.getURL.mockReturnValue('https://example.invalid/' + f.path);
    await expect(f.open()).rejects.toThrow('nativeUnavailable');
    expect(f.parent.createElement).not.toHaveBeenCalled();
    expect(f.connectNative).not.toHaveBeenCalled();
  });

  it.each(['origin', 'URL', 'extension', 'access denied', 'error', 'append'])('rejects a failing frame (%s) before permission', async reason => {
    const f = fixture();
    if (reason === 'origin') f.child.location.origin = 'null';
    if (reason === 'URL') f.child.location.href += '#unexpected';
    if (reason === 'extension') f.child.chrome.runtime.id = 'b'.repeat(32);
    if (reason === 'access denied') Object.defineProperty(f.frame, 'contentWindow', { get() { throw new DOMException(); } });
    if (reason === 'append') f.parent.body.append.mockImplementation(() => { throw new Error('blocked'); });
    const pending = f.open();
    if (reason === 'error') f.frame.dispatchEvent(new Event('error'));
    else f.load();
    await expect(pending).rejects.toThrow('nativeUnavailable');
    expect(f.frame.remove).toHaveBeenCalledOnce();
    expect(f.permissions.contains).not.toHaveBeenCalled();
    expect(f.connectNative).not.toHaveBeenCalled();
  });

  it.each(['denied', 'throws', 'navigated', 'reloaded', 'detached', 'host failure'])('fails closed on %s while connecting', async reason => {
    const f = fixture();
    if (reason === 'denied') f.permissions.contains.mockResolvedValue(false);
    if (reason === 'throws') f.permissions.contains.mockRejectedValue(new Error('private diagnostic'));
    if (reason === 'host failure') f.connectNative.mockImplementation(() => { throw new Error('private diagnostic'); });
    const pending = f.open();
    f.load();
    if (reason === 'navigated') f.child.location.href += '?changed';
    if (reason === 'reloaded') f.child.document = {};
    if (reason === 'detached') f.frame.isConnected = false;
    await expect(pending).rejects.toThrow('nativeUnavailable');
    expect(f.frame.remove).toHaveBeenCalledOnce();
    expect(f.permissions.request).not.toHaveBeenCalled();
    expect(f.runtime.connectNative).not.toHaveBeenCalled();
    if (reason !== 'host failure') expect(f.connectNative).not.toHaveBeenCalled();
  });

  it.each(['load', 'permission', 'load timeout', 'permission timeout'])('cancels pending %s and ignores late events', async phase => {
    vi.useFakeTimers();
    const f = fixture();
    const permission = Promise.withResolvers<boolean>();
    f.permissions.contains.mockReturnValue(permission.promise);
    const pending = f.open();
    if (phase.startsWith('permission')) f.load();
    const timeout = phase.endsWith('timeout');
    if (timeout) vi.advanceTimersByTime(15_000);
    else f.controller.abort();
    await expect(pending).rejects.toThrow(timeout ? 'timeout' : 'nativeUnavailable');
    expect(f.frame.isConnected).toBe(false);
    permission.resolve(true);
    f.load();
    await Promise.resolve();
    expect(f.frame.remove).toHaveBeenCalledOnce();
    expect(f.connectNative).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps abort cleanup active after opening, even when disconnect throws', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.port.disconnect.mockImplementation(() => { throw new Error('host exited'); });
    const pending = f.open();
    f.load();
    const session = await pending;
    expect(vi.getTimerCount()).toBe(0);
    f.controller.abort();
    session.close();
    expect(f.port.disconnect).toHaveBeenCalledOnce();
    expect(f.frame.remove).toHaveBeenCalledOnce();
  });
});
