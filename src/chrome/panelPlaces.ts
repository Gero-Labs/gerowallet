// Where the open Gero Mini side panels are. A side panel is no tab: Chrome tells the worker
// neither which window holds one nor whether it is still there, and the tab a panel registers its
// dApp port under is only the tab that was showing when the panel loaded. So each panel says where
// it is, over the port it already holds (`dappRequestHub.ts`), and is forgotten when that port
// closes. Imported by the worker and by the panel page: keep it free of imports.

/** What a Gero Mini side panel sends once its port is up. */
export const PANEL_PLACE_MESSAGE = 'panel-place';

export interface PanelPlace {
  /** The browser window the panel sits in. */
  windowId: number;
  /** The tab it was opened for. Absent for a panel opened for the whole window, which every tab of that window shows. */
  tabId?: number;
}

const isId = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

/**
 * The place a port message names, or null for any other message. A message that names a tab which
 * is no tab id names nothing: read as a panel of the whole window, a panel of one tab would count
 * as on screen while its tab is in the background.
 */
export function panelPlaceOf(message: unknown): PanelPlace | null {
  if (typeof message !== 'object' || message === null) return null;
  const said = message as { type?: unknown; windowId?: unknown; tabId?: unknown };
  if (said.type !== PANEL_PLACE_MESSAGE || !isId(said.windowId)) return null;
  if (!('tabId' in said)) return { windowId: said.windowId };
  return isId(said.tabId) ? { windowId: said.windowId, tabId: said.tabId } : null;
}

export function createPanelPlaces() {
  const places = new Map<chrome.runtime.Port, PanelPlace>();

  /**
   * Follows a panel port for as long as it lives. Only for a port that was admitted as one of our
   * own extension pages (`admitPanelPort`). A page in a tab is not followed: Gero Mini's own
   * window is the same page in a popup window, and is found among the windows instead.
   */
  function follow(port: chrome.runtime.Port): void {
    if (port.sender?.tab) return;
    port.onMessage.addListener((message: unknown) => {
      const place = panelPlaceOf(message);
      if (place) places.set(port, place);
    });
    port.onDisconnect.addListener(() => {
      places.delete(port);
    });
  }

  return { follow, list: (): PanelPlace[] => [...places.values()] };
}
