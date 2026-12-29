import { describe, it, expect, vi, beforeEach } from 'vitest';

// Shape of the messages fired at the mock port in these tests — loose on
// purpose (mirrors the wire format), but typed instead of `any`.
type FiredMessage = { type: string; requestId?: string; method?: string; payload?: unknown };

// Minimal chrome mock: onMessage/onDisconnect capture listeners so tests can fire them.
function makePort() {
  const listeners: { msg: Array<(m: FiredMessage) => void>; dis: Array<() => void> } = { msg: [], dis: [] };
  return {
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage: { addListener: (f: (m: FiredMessage) => void) => listeners.msg.push(f) },
    onDisconnect: { addListener: (f: () => void) => listeners.dis.push(f) },
    _fire: (m: FiredMessage) => listeners.msg.forEach((f) => f(m)),
    _drop: () => listeners.dis.forEach((f) => f()),
  };
}

type MockPort = ReturnType<typeof makePort>;
let port: MockPort;

beforeEach(() => {
  vi.resetModules();
  port = makePort();
  vi.stubGlobal('chrome', {
    runtime: { connect: vi.fn(() => port) },
    tabs: { query: vi.fn((_q: unknown, cb: (tabs: Array<{ id: number }>) => void) => cb([{ id: 42 }])) },
  });
});

describe('dappRequestHub', () => {
  it('resolves tabId from chrome.tabs.query when URL has none and connects with it', async () => {
    const { initDappRequestHub } = await import('./dappRequestHub');
    await initDappRequestHub();
    expect(chrome.runtime.connect).toHaveBeenCalledExactlyOnceWith({ name: 'mini-gero-dapp-channel:42' });
  });

  it('presents the first request and queues the second', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true); // simulate DAppOverlay being mounted (wallet unlocked)
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'r1', payload: {} });
    port._fire({ type: 'dapp-request', method: 'signTx', requestId: 'r2', payload: {} });
    expect(hub.currentRequest.value?.requestId).toBe('r1');
    expect(hub.requestQueue.value.length).toBe(1);
    expect(hub.isVisible.value).toBe(true);
  });

  it('accepts midnight_connect and midnight_signData as valid methods', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true); // simulate DAppOverlay being mounted (wallet unlocked)
    port._fire({ type: 'dapp-request', method: 'midnight_connect', requestId: 'm1', payload: {} });
    expect(hub.currentRequest.value?.requestId).toBe('m1');
    expect(port.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'dapp-nack', requestId: 'm1' })
    );
  });

  it('accepts btcSignPsbt and btcSignMessage as valid methods', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true); // simulate DAppOverlay being mounted (wallet unlocked)
    port._fire({ type: 'dapp-request', method: 'btcSignPsbt', requestId: 'b1', payload: {} });
    expect(hub.currentRequest.value?.requestId).toBe('b1');
    expect(port.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'dapp-nack', requestId: 'b1' })
    );
  });

  it('accepts wcSessionProposal as a valid method', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true); // simulate DAppOverlay being mounted (wallet unlocked)
    port._fire({ type: 'dapp-request', method: 'wcSessionProposal', requestId: 'w1', payload: {} });
    expect(hub.currentRequest.value?.requestId).toBe('w1');
    expect(port.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'dapp-nack', requestId: 'w1' })
    );
  });

  it('deduplicates re-delivered requestIds', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true); // simulate DAppOverlay being mounted (wallet unlocked)
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'r1', payload: {} });
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'r1', payload: {} });
    expect(hub.requestQueue.value.length).toBe(0);
  });

  it('coalesces duplicate enable() from the same origin onto one prompt', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true);
    const payload = { website: 'https://app.dexhunter.io' };
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'e1', payload });
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'e2', payload });
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'e3', payload });
    // Only the first prompts; the duplicates do not stack in the queue.
    expect(hub.currentRequest.value?.requestId).toBe('e1');
    expect(hub.requestQueue.value.length).toBe(0);
    // Approving once answers all three enable() calls.
    hub.approve(true);
    for (const id of ['e1', 'e2', 'e3']) {
      expect(port.postMessage).toHaveBeenCalledWith({
        type: 'dapp-response', requestId: id, data: true, error: null,
      });
    }
  });

  it('rejecting a coalesced enable rejects every duplicate', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true);
    const payload = { website: 'https://app.dexhunter.io' };
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'e1', payload });
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'e2', payload });
    hub.reject();
    for (const id of ['e1', 'e2']) {
      expect(port.postMessage).toHaveBeenCalledWith({
        type: 'dapp-response', requestId: id, data: null, error: 'user_rejected',
      });
    }
  });

  it('enable() from different origins each get their own prompt', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true);
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'a1', payload: { website: 'https://a.io' } });
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'b1', payload: { website: 'https://b.io' } });
    expect(hub.currentRequest.value?.requestId).toBe('a1');
    expect(hub.requestQueue.value.map((r) => r.requestId)).toEqual(['b1']);
  });

  it('NACKs unknown methods instead of dropping them', async () => {
    const { initDappRequestHub } = await import('./dappRequestHub');
    await initDappRequestHub();
    port._fire({ type: 'dapp-request', method: 'weird_future_method', requestId: 'r9', payload: {} });
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'dapp-nack', requestId: 'r9', error: 'unsupported_method',
    });
  });

  it('queues a response while disconnected and flushes it after reconnect', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true); // simulate DAppOverlay being mounted (wallet unlocked)
    port._fire({ type: 'dapp-request', method: 'signTx', requestId: 'r1', payload: {} });
    port._drop(); // panel port died (tab switch etc.)
    hub.approve('signed-cbor'); // user finished signing after the drop
    // reconnect happens via backoff; simulate by advancing the newly connected port
    const port2 = makePort();
    vi.mocked(chrome.runtime.connect).mockReturnValueOnce(port2 as unknown as chrome.runtime.Port);
    await hub._reconnectNow(); // test hook
    expect(port2.postMessage).toHaveBeenCalledWith({
      type: 'dapp-response', requestId: 'r1', data: 'signed-cbor', error: null,
    });
  });

  it('swallows the parked ghost re-delivery of a request answered while disconnected', async () => {
    // Background parks a request on disconnect and re-delivers it synchronously
    // in onConnect — BEFORE it processes the panel's flushed response. If the
    // answered id were evicted from the dedupe set on an undelivered respond(),
    // the user would get the approval dialog a second time.
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true); // simulate DAppOverlay being mounted (wallet unlocked)
    port._fire({ type: 'dapp-request', method: 'signTx', requestId: 'r1', payload: {} });
    port._drop();
    hub.approve('signed-cbor'); // answered while the port was down (queued)
    const port2 = makePort();
    vi.mocked(chrome.runtime.connect).mockReturnValueOnce(port2 as unknown as chrome.runtime.Port);
    await hub._reconnectNow();
    port2._fire({ type: 'dapp-request', method: 'signTx', requestId: 'r1', payload: {} }); // the ghost
    expect(hub.currentRequest.value).toBe(null);
    expect(hub.requestQueue.value.length).toBe(0);
    expect(hub.isVisible.value).toBe(false);
  });

  it('after a worker restart, drops prompts the new worker does not hold and answers nothing', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true);
    port._fire({ type: 'dapp-request', method: 'signTx', requestId: 'r1', payload: {} });
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'e1', payload: { website: 'https://a.example' } });
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'e2', payload: { website: 'https://a.example' } });
    port._drop(); // the worker stopped
    const port2 = makePort();
    vi.mocked(chrome.runtime.connect).mockReturnValueOnce(port2 as unknown as chrome.runtime.Port);
    await hub._reconnectNow();
    port2._fire({ type: 'dapp-live', requestIds: [] } as unknown as FiredMessage); // the restarted worker holds none
    expect(hub.currentRequest.value).toBe(null);
    expect(hub.requestQueue.value).toEqual([]);
    expect(hub.isVisible.value).toBe(false);
    expect(port2.postMessage).not.toHaveBeenCalled();
    // A new request after the restart is shown, and an enable is no longer coalesced onto a dead one.
    port2._fire({ type: 'dapp-request', method: 'enable', requestId: 'e3', payload: { website: 'https://a.example' } });
    expect(hub.currentRequest.value?.requestId).toBe('e3');
  });

  it('a panel reconnect to the same worker keeps every live prompt', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true);
    port._fire({ type: 'dapp-request', method: 'signTx', requestId: 'r1', payload: {} });
    port._fire({ type: 'dapp-request', method: 'signData', requestId: 'r2', payload: {} });
    port._drop();
    const port2 = makePort();
    vi.mocked(chrome.runtime.connect).mockReturnValueOnce(port2 as unknown as chrome.runtime.Port);
    await hub._reconnectNow();
    port2._fire({ type: 'dapp-request', method: 'signTx', requestId: 'r1', payload: {} });
    port2._fire({ type: 'dapp-request', method: 'signData', requestId: 'r2', payload: {} });
    port2._fire({ type: 'dapp-live', requestIds: ['r1', 'r2'] } as unknown as FiredMessage);
    expect(hub.currentRequest.value?.requestId).toBe('r1');
    expect(hub.requestQueue.value.map(r => r.requestId)).toEqual(['r2']);
  });

  it('a dead current prompt gives way to the next live one', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true);
    port._fire({ type: 'dapp-request', method: 'signTx', requestId: 'r1', payload: {} });
    port._fire({ type: 'dapp-request', method: 'signData', requestId: 'r2', payload: {} });
    port._fire({ type: 'dapp-live', requestIds: ['r2'] } as unknown as FiredMessage);
    expect(hub.currentRequest.value?.requestId).toBe('r2');
    expect(hub.requestQueue.value).toEqual([]);
  });

  it('a live enable that waited on a dead prompt gets its own, with the other live duplicates behind it', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true);
    const payload = { website: 'https://a.example' };
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'dead', payload });
    port._drop(); // the worker stopped
    const port2 = makePort();
    vi.mocked(chrome.runtime.connect).mockReturnValueOnce(port2 as unknown as chrome.runtime.Port);
    await hub._reconnectNow();
    // The restarted worker re-delivers what it holds before it names what is live.
    const livePayload = { website: 'https://a.example', favIconUrl: 'https://a.example/icon.png' };
    port2._fire({ type: 'dapp-request', method: 'enable', requestId: 'live', payload: livePayload });
    port2._fire({ type: 'dapp-request', method: 'enable', requestId: 'live2', payload });
    port2._fire({ type: 'dapp-live', requestIds: ['live', 'live2'] } as unknown as FiredMessage);
    expect(hub.currentRequest.value).toMatchObject({ method: 'enable', requestId: 'live', payload: livePayload });
    expect(hub.isVisible.value).toBe(true);
    expect(hub.requestQueue.value).toEqual([]);
    expect(port2.postMessage).not.toHaveBeenCalled();
    // One approval answers both live calls, and nothing is sent for the dead one.
    hub.approve(true);
    expect(port2.postMessage.mock.calls.map(([msg]) => msg)).toEqual([
      { type: 'dapp-response', requestId: 'live', data: true, error: null },
      { type: 'dapp-response', requestId: 'live2', data: true, error: null },
    ]);
    expect(hub.currentRequest.value).toBe(null);
  });

  it('a live enable takes the queued place of the dead one it waited on', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub(); // the wallet is locked: everything waits in the queue
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'dead', payload: { website: 'https://a.example' } });
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'dead2', payload: { website: 'https://a.example' } });
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'live', payload: { website: 'https://a.example' } });
    port._fire({ type: 'dapp-request', method: 'signTx', requestId: 'r1', payload: {} });
    port._fire({ type: 'dapp-live', requestIds: ['live', 'r1'] } as unknown as FiredMessage);
    expect(hub.requestQueue.value.map((r) => r.requestId)).toEqual(['live', 'r1']);
    hub.setOverlayReady(true);
    expect(hub.currentRequest.value?.requestId).toBe('live');
  });

  it('rejectQueued removes one queued item without disturbing currentRequest', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true); // simulate DAppOverlay being mounted (wallet unlocked)
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'r1', payload: {} });
    port._fire({ type: 'dapp-request', method: 'signTx', requestId: 'r2', payload: {} });
    port._fire({ type: 'dapp-request', method: 'signData', requestId: 'r3', payload: {} });

    hub.rejectQueued('r2');

    expect(hub.currentRequest.value?.requestId).toBe('r1'); // untouched
    expect(hub.requestQueue.value.map((r) => r.requestId)).toEqual(['r3']);
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'dapp-response', requestId: 'r2', data: null, error: 'user_rejected',
    });
  });

  it('rejectAll declines current and queued WalletConnect proposals exactly once', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true);
    for (const requestId of ['w1', 'w2']) {
      port._fire({ type: 'dapp-request', method: 'wcSessionProposal', requestId, payload: {} });
    }
    expect(hub.currentRequest.value?.requestId).toBe('w1');
    hub.rejectAll();
    expect(hub.currentRequest.value).toBeNull();
    expect(hub.requestQueue.value).toHaveLength(0);
    for (const requestId of ['w1', 'w2']) {
      expect(port.postMessage.mock.calls.map(([msg]) => msg).filter(msg => msg.requestId === requestId))
        .toEqual([{ type: 'dapp-response', requestId, data: null, error: 'user_rejected' }]);
    }
  });

  it('rejectAll clears the queue and the current request', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    port._fire({ type: 'dapp-request', method: 'enable', requestId: 'r1', payload: {} });
    port._fire({ type: 'dapp-request', method: 'signTx', requestId: 'r2', payload: {} });

    hub.rejectAll();

    expect(hub.currentRequest.value).toBe(null);
    expect(hub.requestQueue.value.length).toBe(0);
    expect(port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'r1', error: 'user_rejected' })
    );
    expect(port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'r2', error: 'user_rejected' })
    );
  });

  it('accepts the private-balance and proving-server prompts as valid methods', async () => {
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    hub.setOverlayReady(true);
    port._fire({ type: 'dapp-request', method: 'midnight_privateBalanceAccess', requestId: 'p1', payload: { website: 'https://dapp.example' } });
    port._fire({ type: 'dapp-request', method: 'midnight_provingServer', requestId: 'p2', payload: { website: 'https://dapp.example' } });
    expect(hub.currentRequest.value?.requestId).toBe('p1');
    expect(hub.requestQueue.value.map((r) => r.requestId)).toEqual(['p2']);
    expect(port.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'dapp-nack' }));
  });
});

// A side panel is no tab, so the worker cannot ask Chrome which window holds it: the panel says so
// itself, and the worker brings that window forward for a payment request (panelPlaces.ts).
describe('the panel says where it is', () => {
  const inWindow = (current: { id?: number } | undefined) => {
    vi.stubGlobal('chrome', {
      runtime: { connect: vi.fn(() => port) },
      tabs: { query: vi.fn((_q: unknown, cb: (tabs: Array<{ id: number }>) => void) => cb([{ id: 42 }])) },
      windows: { getCurrent: vi.fn((cb: (win: { id?: number } | undefined) => void) => cb(current)) },
    });
  };
  const places = (p: MockPort) => p.postMessage.mock.calls.map(([msg]) => msg).filter(msg => msg?.type === 'panel-place');

  it('names its window once its port is up, as a panel of the whole window', async () => {
    inWindow({ id: 40 });
    const { initDappRequestHub } = await import('./dappRequestHub');
    await initDappRequestHub();
    expect(places(port)).toEqual([{ type: 'panel-place', windowId: 40 }]);
  });

  it('names its tab too when it was opened for one tab', async () => {
    inWindow({ id: 40 });
    window.history.replaceState(null, '', '?tabId=7');
    try {
      const { initDappRequestHub } = await import('./dappRequestHub');
      await initDappRequestHub();
      expect(chrome.runtime.connect).toHaveBeenCalledExactlyOnceWith({ name: 'mini-gero-dapp-channel:7' });
      expect(places(port)).toEqual([{ type: 'panel-place', windowId: 40, tabId: 7 }]);
    } finally {
      window.history.replaceState(null, '', window.location.pathname);
    }
  });

  it('says it again to a worker it reconnected to', async () => {
    inWindow({ id: 40 });
    const { initDappRequestHub, hub } = await import('./dappRequestHub');
    await initDappRequestHub();
    port._drop();
    const port2 = makePort();
    vi.mocked(chrome.runtime.connect).mockReturnValueOnce(port2 as unknown as chrome.runtime.Port);
    await hub._reconnectNow();
    expect(places(port2)).toEqual([{ type: 'panel-place', windowId: 40 }]);
    // Its window is read once: another window may be the one in front by now.
    expect(chrome.windows.getCurrent).toHaveBeenCalledTimes(1);
  });

  it('says nothing where its window cannot be read', async () => {
    inWindow(undefined);
    const { initDappRequestHub } = await import('./dappRequestHub');
    await initDappRequestHub();
    expect(places(port)).toEqual([]);
  });
});
