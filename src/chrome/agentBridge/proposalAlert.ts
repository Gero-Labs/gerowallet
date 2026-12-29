// The owner's alerts for a payment request that waits for them (the owner's ask of 2026-12-28:
// "the wallet did not alert me"): the wallet's own system notification, raised for every request
// whatever device it asks on, and the two places it leads to. Gero Mini is where a request is
// approved on this computer; the Payments tab is where a click on the notification goes.
// Nothing here decides anything about a request: `proposals.ts` only tells it what waits.
import type { PanelPlace } from '@/chrome/panelPlaces';
import type { ProposalAlert } from './proposals';

/** A notification of this feature is named by its request. */
export const PROPOSAL_NOTIFICATION_PREFIX = 'agentProposal:';

export interface AlertText {
  title: string;
  message: string;
}

export interface ProposalAlertDeps {
  /** What to say about one request, in the wallet's language. Null: nothing can be said now. */
  text: (alert: ProposalAlert) => Promise<AlertText | null>;
  show: (notificationId: string, text: AlertText) => Promise<unknown>;
  clear: (notificationId: string) => void;
  /** Changes a notification that is up, in place. One the owner put away is not raised again by it. */
  update?: (notificationId: string, text: AlertText) => Promise<unknown>;
}

/**
 * What the notification says: who asked, by the name the owner gave the app, and how much. Never
 * the address, which a notification would shorten. With "Hide balances" on the amount is left out
 * as well: a notification is read by whoever sees the screen.
 */
export async function proposalAlertText(
  say: (key: string, params?: Record<string, unknown>) => Promise<string>,
  facts: { app: string; amount: string; balancesHidden: boolean },
): Promise<AlertText> {
  const title = await say('agentWallet.proposals.alert.title', { app: facts.app });
  const message = facts.balancesHidden
    ? await say('agentWallet.proposals.alert.messageHidden')
    : await say('agentWallet.proposals.alert.message', { amount: facts.amount });
  return { title, message };
}

/** The request a clicked notification is about, or null for another feature's notification. */
export function proposalOfNotification(notificationId: string): string | null {
  if (!notificationId.startsWith(PROPOSAL_NOTIFICATION_PREFIX)) return null;
  return notificationId.slice(PROPOSAL_NOTIFICATION_PREFIX.length) || null;
}

export function createProposalAlerts(deps: ProposalAlertDeps) {
  // Requests whose notification is wanted. One that stopped waiting while its text was still
  // being read is not shown, and one that stopped while it was being shown is cleared again.
  const wanted = new Map<string, ProposalAlert>();
  const named = (id: string) => `${PROPOSAL_NOTIFICATION_PREFIX}${id}`;

  async function raise(alert: ProposalAlert): Promise<void> {
    try {
      const text = await deps.text(alert);
      if (!text || !wanted.has(alert.id)) return;
      await deps.show(named(alert.id), text);
      if (!wanted.has(alert.id)) deps.clear(named(alert.id));
    } catch {
      // No notification could be shown: the request still waits where it is listed.
    }
  }

  async function say(alert: ProposalAlert): Promise<void> {
    try {
      const text = await deps.text(alert);
      if (!text || !wanted.has(alert.id)) return;
      await deps.update?.(named(alert.id), text);
    } catch {
      // It stays as it was.
    }
  }

  /** What `proposals.ts` reports after a write: requests that began waiting, and ones that stopped. */
  function changed(started: ProposalAlert[], over: string[]): void {
    for (const id of over) {
      wanted.delete(id);
      try {
        deps.clear(named(id));
      } catch {
        // Best effort.
      }
    }
    for (const alert of started) {
      wanted.set(alert.id, alert);
      void raise(alert);
    }
  }

  /**
   * What a notification says depends on more than its request ("Hide balances" leaves the amount
   * out). When that changed, the notifications that are up say it again, where they are.
   */
  function refresh(): void {
    for (const alert of wanted.values()) void say(alert);
  }

  return { changed, refresh };
}

export interface MiniDeps {
  /** The Gero Mini side panels that are open, each where it said it is (`panelPlaces.ts`). */
  panels: () => PanelPlace[];
  /** The address of an extension page. */
  url: (path: string) => string;
  /** Opens (or focuses) a window of that size on the address. */
  window: (url: string, width: number, height: number) => Promise<unknown>;
  tabs: Pick<typeof chrome.tabs, 'get' | 'query' | 'update' | 'create'>;
  windows: Pick<typeof chrome.windows, 'get' | 'getAll' | 'update' | 'create'>;
}

const MINI_PAGE = 'sidepanel/index.html';
/** Gero Mini's own window, as tall as the approval popups. */
const MINI_WIDTH = 470;
const MINI_HEIGHT = 852;

/**
 * The browser window whose Gero Mini side panel its window shows now: the focused window's before
 * any other's. A panel opened for the whole window is on every tab of it. One opened for a single
 * tab is on screen only while that tab is the one its window shows: behind another tab it is
 * hidden, and a hidden page reads no list.
 */
async function panelWindow(deps: MiniDeps): Promise<{ id: number; focused: boolean } | null> {
  let behind: number | null = null;
  for (const panel of deps.panels()) {
    if (typeof panel.tabId === 'number') {
      const tab = await deps.tabs.get(panel.tabId).catch(() => null);
      if (tab?.active !== true || tab.windowId !== panel.windowId) continue;
    }
    const holder = await deps.windows.get(panel.windowId).catch(() => null);
    if (typeof holder?.id !== 'number') continue;
    if (holder.focused) return { id: holder.id, focused: true };
    behind ??= holder.id;
  }
  return behind === null ? null : { id: behind, focused: false };
}

/**
 * Brings a waiting request up in Gero Mini, which lists what waits by itself. A side panel that
 * is open takes it, in whatever browser window it is: that window is brought forward, and no
 * second Gero Mini opens beside it. A request comes while its owner is in the AI app, so the
 * browser is rarely the window in front then. With no side panel on screen, Gero Mini's own
 * window is focused, or opened on the request. Never throws.
 */
export async function showInMini(proposalId: string, deps: MiniDeps): Promise<'panel' | 'window' | 'none'> {
  try {
    const panel = await panelWindow(deps);
    // A window that went away meanwhile leaves the request to Gero Mini's own window.
    if (panel && (panel.focused || await deps.windows.update(panel.id, { focused: true }).then(() => true, () => false))) return 'panel';
    const base = deps.url(MINI_PAGE);
    const popups = await deps.windows.getAll({ populate: true, windowTypes: ['popup'] }).catch(() => []);
    const open = popups.find(w => typeof w.id === 'number' && (w.tabs ?? []).some(t => typeof t.url === 'string' && t.url.startsWith(base)));
    if (typeof open?.id === 'number') {
      await deps.windows.update(open.id, { focused: true });
      return 'window';
    }
    await deps.window(`${base}?proposal=${encodeURIComponent(proposalId)}`, MINI_WIDTH, MINI_HEIGHT);
    return 'window';
  } catch {
    return 'none';
  }
}

/**
 * The dashboard on the Payments tab of the Agentic Wallet page, where the request waits: a
 * dashboard that is open in an ordinary browser window is brought forward there, or a new one
 * opens. Gero's approval popups are the same page (`index.html`) in popup windows: navigating one
 * of those would throw away the review it holds, so only tabs of normal windows are looked at.
 * Never throws.
 */
export async function openPaymentsTab(proposalId: string, deps: Pick<MiniDeps, 'url' | 'tabs' | 'windows'>): Promise<void> {
  try {
    const base = deps.url('index.html');
    const url = `${base}#/agentic-wallet?proposal=${encodeURIComponent(proposalId)}`;
    const tabs = await deps.tabs.query({ url: `${base}*`, windowType: 'normal' });
    const existing = tabs.find(t => typeof t.id === 'number');
    if (typeof existing?.id === 'number') {
      await deps.tabs.update(existing.id, { active: true, url });
      if (typeof existing.windowId === 'number') await deps.windows.update(existing.windowId, { focused: true });
      return;
    }
    try {
      await deps.tabs.create({ url });
    } catch {
      // No ordinary browser window to put a tab in (Chrome runs with none, or only a popup of
      // Gero is open): the dashboard gets a window of its own.
      await deps.windows.create({ url, focused: true });
    }
  } catch {
    // Nothing could be opened: the request still waits on the page.
  }
}
