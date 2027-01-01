import { describe, expect, it } from 'vitest';
import { createPanelPlaces, PANEL_PLACE_MESSAGE, panelPlaceOf } from './panelPlaces';

/** A panel port the test can speak through and close. */
function panelPort(sender: Partial<chrome.runtime.MessageSender> = {}) {
  const heard: Array<(message: unknown) => void> = [];
  const closed: Array<() => void> = [];
  const port = {
    sender: { id: 'gero', url: 'chrome-extension://gero/sidepanel/index.html', ...sender },
    onMessage: { addListener: (f: (message: unknown) => void) => heard.push(f) },
    onDisconnect: { addListener: (f: () => void) => closed.push(f) },
  } as unknown as chrome.runtime.Port;
  return { port, say: (message: unknown) => heard.forEach(f => f(message)), close: () => closed.forEach(f => f()) };
}

describe('the place a Gero Mini side panel says it is in', () => {
  it('reads a window, and the tab of a panel opened for one tab', () => {
    expect(panelPlaceOf({ type: PANEL_PLACE_MESSAGE, windowId: 40 })).toEqual({ windowId: 40 });
    expect(panelPlaceOf({ type: PANEL_PLACE_MESSAGE, windowId: 40, tabId: 4 })).toEqual({ windowId: 40, tabId: 4 });
  });

  it('reads nothing from any other message, or from one that names no window', () => {
    expect(panelPlaceOf({ type: 'dapp-response', requestId: 'r1', windowId: 40 })).toBeNull();
    expect(panelPlaceOf({ type: PANEL_PLACE_MESSAGE })).toBeNull();
    expect(panelPlaceOf({ type: PANEL_PLACE_MESSAGE, windowId: -1 })).toBeNull();
    expect(panelPlaceOf({ type: PANEL_PLACE_MESSAGE, windowId: '40' })).toBeNull();
    expect(panelPlaceOf({ type: PANEL_PLACE_MESSAGE, windowId: 4.5 })).toBeNull();
    expect(panelPlaceOf(null)).toBeNull();
    expect(panelPlaceOf('panel-place')).toBeNull();
  });

  // A panel of one tab that read as a panel of the whole window would count as on screen while
  // its tab is in the background.
  it('reads nothing from a message whose tab is no tab id', () => {
    expect(panelPlaceOf({ type: PANEL_PLACE_MESSAGE, windowId: 40, tabId: -1 })).toBeNull();
    expect(panelPlaceOf({ type: PANEL_PLACE_MESSAGE, windowId: 40, tabId: '4' })).toBeNull();
    expect(panelPlaceOf({ type: PANEL_PLACE_MESSAGE, windowId: 40, tabId: null })).toBeNull();
  });
});

describe('the open Gero Mini side panels', () => {
  it('lists a panel once it said where it is, and forgets it when its port closes', () => {
    const places = createPanelPlaces();
    const a = panelPort();
    const b = panelPort();
    places.follow(a.port);
    places.follow(b.port);
    expect(places.list()).toEqual([]);
    a.say({ type: PANEL_PLACE_MESSAGE, windowId: 40 });
    b.say({ type: PANEL_PLACE_MESSAGE, windowId: 50, tabId: 5 });
    expect(places.list()).toEqual([{ windowId: 40 }, { windowId: 50, tabId: 5 }]);
    a.close();
    expect(places.list()).toEqual([{ windowId: 50, tabId: 5 }]);
  });

  it('keeps what a panel said last', () => {
    const places = createPanelPlaces();
    const a = panelPort();
    places.follow(a.port);
    a.say({ type: PANEL_PLACE_MESSAGE, windowId: 40 });
    a.say({ type: 'dapp-response', requestId: 'r1', data: true });
    a.say({ type: PANEL_PLACE_MESSAGE, windowId: 41 });
    expect(places.list()).toEqual([{ windowId: 41 }]);
  });

  // Gero Mini's own window is the same page in a tab of a popup window: it is found among the
  // windows, and is no side panel of a browser window.
  it('follows no page that is in a tab', () => {
    const places = createPanelPlaces();
    const inTab = panelPort({ tab: { id: 9 } as chrome.tabs.Tab });
    places.follow(inTab.port);
    inTab.say({ type: PANEL_PLACE_MESSAGE, windowId: 90 });
    expect(places.list()).toEqual([]);
  });
});
