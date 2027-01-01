import { describe, expect, it, vi } from 'vitest';
import { createProposalAlerts, openPaymentsTab, PROPOSAL_NOTIFICATION_PREFIX, proposalAlertText, proposalOfNotification, showInMini, type MiniDeps } from './proposalAlert';

const ALERT = { id: 'p1', pairingId: '0a0b0c0d', amount: '10000000', to: 'addr1example' };
const TEXT = { title: 'Payment request from Claude Code', message: '10 ADA is waiting for your approval.' };
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function alerts(text: () => Promise<typeof TEXT | null> = async () => TEXT) {
  const show = vi.fn(async () => undefined);
  const clear = vi.fn();
  const update = vi.fn(async () => true);
  return { ...createProposalAlerts({ text, show, clear, update }), show, clear, update };
}

describe('the notification for a waiting payment request', () => {
  it('is shown once for a request that began waiting, named by the request', async () => {
    const a = alerts();
    a.changed([ALERT], []);
    await settle();
    expect(a.show).toHaveBeenCalledTimes(1);
    expect(a.show).toHaveBeenCalledWith(`${PROPOSAL_NOTIFICATION_PREFIX}p1`, TEXT);
  });

  it('is cleared when the request stops waiting', async () => {
    const a = alerts();
    a.changed([ALERT], []);
    await settle();
    a.changed([], ['p1']);
    expect(a.clear).toHaveBeenCalledWith(`${PROPOSAL_NOTIFICATION_PREFIX}p1`);
  });

  it('is not shown for a request that stopped waiting while its text was being read', async () => {
    let release: (text: typeof TEXT) => void = () => undefined;
    const a = alerts(() => new Promise<typeof TEXT>((resolve) => { release = resolve; }));
    a.changed([ALERT], []);
    a.changed([], ['p1']);
    release(TEXT);
    await settle();
    expect(a.show).not.toHaveBeenCalled();
  });

  it('is cleared again when the request stopped waiting while it was being shown', async () => {
    let shown: () => void = () => undefined;
    const clear = vi.fn();
    const show = vi.fn(() => new Promise<void>((resolve) => { shown = resolve; }));
    const a = createProposalAlerts({ text: async () => TEXT, show, clear });
    a.changed([ALERT], []);
    await settle();
    a.changed([], ['p1']);
    clear.mockClear();
    shown();
    await settle();
    expect(clear).toHaveBeenCalledWith(`${PROPOSAL_NOTIFICATION_PREFIX}p1`);
  });

  it('says nothing when there is nothing to say, and survives a notification that cannot be shown', async () => {
    const silent = alerts(async () => null);
    silent.changed([ALERT], []);
    await settle();
    expect(silent.show).not.toHaveBeenCalled();

    const failing = createProposalAlerts({ text: async () => TEXT, show: async () => { throw new Error('blocked'); }, clear: () => { throw new Error('blocked'); } });
    expect(() => failing.changed([ALERT], ['gone'])).not.toThrow();
    await settle();
  });

  // "Hide balances" turned on while a notification with the amount is on screen.
  it('says what it says again, in place, when asked to: for every request that still waits and no other', async () => {
    let text = TEXT;
    const a = alerts(async () => text);
    a.changed([ALERT, { ...ALERT, id: 'p2' }], []);
    await settle();
    a.changed([], ['p2']);
    text = { title: TEXT.title, message: 'A payment is waiting for your approval.' };
    a.refresh();
    await settle();
    // Changed where it is, never raised a second time: one the owner put away stays away.
    expect(a.update.mock.calls).toEqual([[`${PROPOSAL_NOTIFICATION_PREFIX}p1`, text]]);
    expect(a.show).toHaveBeenCalledTimes(2);
  });

  it('survives a notification that cannot be changed, and one whose text cannot be read', async () => {
    let fail = false;
    const a = alerts(async () => { if (fail) throw new Error('no text'); return TEXT; });
    a.changed([ALERT], []);
    await settle();
    a.update.mockRejectedValueOnce(new Error('gone'));
    expect(() => a.refresh()).not.toThrow();
    await settle();
    fail = true;
    expect(() => a.refresh()).not.toThrow();
    await settle();
    expect(a.update).toHaveBeenCalledTimes(1);
  });

  it('reads the request back from its own notification only', () => {
    expect(proposalOfNotification(`${PROPOSAL_NOTIFICATION_PREFIX}p1`)).toBe('p1');
    expect(proposalOfNotification('dappParked:12')).toBeNull();
    expect(proposalOfNotification(PROPOSAL_NOTIFICATION_PREFIX)).toBeNull();
  });
});

const BASE = 'chrome-extension://gero/';
function mini(options: { panels?: Array<{ windowId: number; tabId?: number }>; focused?: Record<number, boolean>; popups?: Array<{ id: number; url: string }>; dashboards?: Array<{ id: number; windowId: number }> } = {}) {
  const window = vi.fn(async () => undefined);
  const tabs = {
    get: vi.fn(async (tabId: number) => ({ id: tabId, windowId: tabId * 10, active: true })),
    query: vi.fn(async () => options.dashboards ?? []),
    update: vi.fn(async () => undefined),
    create: vi.fn(async () => undefined),
  };
  const windows = {
    get: vi.fn(async (windowId: number) => ({ id: windowId, focused: options.focused?.[windowId] === true })),
    getAll: vi.fn(async () => (options.popups ?? []).map(p => ({ id: p.id, tabs: [{ url: p.url }] }))),
    update: vi.fn(async () => undefined),
    create: vi.fn(async () => undefined),
  };
  const deps = { panels: () => options.panels ?? [], url: (path: string) => `${BASE}${path}`, window, tabs, windows } as unknown as MiniDeps;
  return { deps, window, tabs, windows };
}

describe('Gero Mini is brought up for a waiting request', () => {
  it('leaves it to a side panel that is open in the window the owner is looking at', async () => {
    const m = mini({ panels: [{ windowId: 40, tabId: 4 }], focused: { 40: true } });
    expect(await showInMini('p1', m.deps)).toBe('panel');
    expect(m.window).not.toHaveBeenCalled();
    expect(m.windows.update).not.toHaveBeenCalled();
  });

  // A request comes while the owner is in the AI app, so no browser window is the focused one:
  // the Gero Mini that is open takes it, and no second Gero Mini opens beside it.
  it('brings the browser window with the open side panel forward instead of opening a window of its own', async () => {
    const m = mini({ panels: [{ windowId: 40, tabId: 4 }], focused: { 40: false } });
    expect(await showInMini('p 1', m.deps)).toBe('panel');
    expect(m.windows.update).toHaveBeenCalledWith(40, { focused: true });
    expect(m.window).not.toHaveBeenCalled();
  });

  // A side panel opened for the whole window (the toolbar button) is on every tab of it, whatever
  // tab was showing when it loaded.
  it('counts a side panel opened for the whole window whatever tab that window shows', async () => {
    const m = mini({ panels: [{ windowId: 40 }], focused: { 40: false } });
    expect(await showInMini('p1', m.deps)).toBe('panel');
    expect(m.tabs.get).not.toHaveBeenCalled();
    expect(m.windows.update).toHaveBeenCalledWith(40, { focused: true });
    expect(m.window).not.toHaveBeenCalled();
  });

  it('takes the side panel of the window the owner is looking at before one in another window', async () => {
    const m = mini({ panels: [{ windowId: 30 }, { windowId: 40 }], focused: { 40: true } });
    expect(await showInMini('p1', m.deps)).toBe('panel');
    expect(m.windows.update).not.toHaveBeenCalled();
    expect(m.window).not.toHaveBeenCalled();
  });

  it('opens its own window on the request when the side panel\'s window is gone or cannot be brought forward', async () => {
    const gone = mini({ panels: [{ windowId: 40 }] });
    gone.windows.get.mockRejectedValueOnce(new Error('No window with id: 40'));
    expect(await showInMini('p 1', gone.deps)).toBe('window');
    expect(gone.window).toHaveBeenCalledWith(`${BASE}sidepanel/index.html?proposal=p%201`, 470, 852);

    const stuck = mini({ panels: [{ windowId: 40 }] });
    stuck.windows.update.mockRejectedValueOnce(new Error('No window with id: 40'));
    expect(await showInMini('p1', stuck.deps)).toBe('window');
    expect(stuck.window).toHaveBeenCalledTimes(1);
  });

  it('opens its own window on the request when no side panel is open', async () => {
    const m = mini();
    expect(await showInMini('p 1', m.deps)).toBe('window');
    expect(m.window).toHaveBeenCalledWith(`${BASE}sidepanel/index.html?proposal=p%201`, 470, 852);
  });

  it('focuses the Gero Mini window that is already open instead of opening a second one', async () => {
    const m = mini({ popups: [{ id: 9, url: `${BASE}sidepanel/index.html?proposal=older#/` }] });
    expect(await showInMini('p1', m.deps)).toBe('window');
    expect(m.windows.update).toHaveBeenCalledWith(9, { focused: true });
    expect(m.window).not.toHaveBeenCalled();
  });

  it('takes no other popup of Gero for Gero Mini', async () => {
    const m = mini({ popups: [{ id: 9, url: `${BASE}index.html#/popup/sign-tx` }] });
    await showInMini('p1', m.deps);
    expect(m.window).toHaveBeenCalledTimes(1);
  });

  it('never throws', async () => {
    const m = mini();
    m.window.mockRejectedValueOnce(new Error('no window'));
    expect(await showInMini('p1', m.deps)).toBe('none');
  });
});

describe('a click on the notification opens the Payments tab', () => {
  it('brings the open dashboard forward on the request', async () => {
    const m = mini({ dashboards: [{ id: 3, windowId: 30 }] });
    await openPaymentsTab('p1', m.deps);
    expect(m.tabs.update).toHaveBeenCalledWith(3, { active: true, url: `${BASE}index.html#/agentic-wallet?proposal=p1` });
    expect(m.windows.update).toHaveBeenCalledWith(30, { focused: true });
    expect(m.tabs.create).not.toHaveBeenCalled();
  });

  it('opens a dashboard on the request when none is open', async () => {
    const m = mini();
    await openPaymentsTab('p1', m.deps);
    expect(m.tabs.create).toHaveBeenCalledWith({ url: `${BASE}index.html#/agentic-wallet?proposal=p1` });
    expect(m.windows.create).not.toHaveBeenCalled();
  });

  // Chrome may be running with no ordinary window (only the notification, or only a popup of
  // Gero): there is nowhere to put a tab then.
  it('opens a browser window on the request when no tab can be opened', async () => {
    const m = mini();
    m.tabs.create.mockRejectedValueOnce(new Error('No current window'));
    await openPaymentsTab('p1', m.deps);
    expect(m.windows.create).toHaveBeenCalledWith({ url: `${BASE}index.html#/agentic-wallet?proposal=p1`, focused: true });
  });

  it('never throws, with no window either', async () => {
    const m = mini();
    m.tabs.create.mockRejectedValueOnce(new Error('No current window'));
    m.windows.create.mockRejectedValueOnce(new Error('no window'));
    await expect(openPaymentsTab('p1', m.deps)).resolves.toBeUndefined();
  });
});

describe('selecting an available approval surface', () => {
  it('opens Mini when only a background tab has a tab-specific panel', async () => {
    const m = mini({ panels: [{ windowId: 40, tabId: 4 }], focused: { 40: true } });
    const backgroundTab = { id: 4, windowId: 40, active: false };
    m.tabs.get.mockResolvedValue(backgroundTab);
    expect(await showInMini('p1', m.deps)).toBe('window');
    expect(m.window).toHaveBeenCalledTimes(1);
    expect(m.windows.update).not.toHaveBeenCalled();
  });

  // The tab was dragged into another window, and its panel went with it or closed: the window the
  // panel named no longer shows it.
  it('opens Mini when a tab-specific panel\'s tab is no longer in the window the panel named', async () => {
    const m = mini({ panels: [{ windowId: 99, tabId: 4 }], focused: { 99: true, 40: true } });
    expect(await showInMini('p1', m.deps)).toBe('window');
    expect(m.window).toHaveBeenCalledTimes(1);
  });

  it('leaves an existing signing popup alone on a payment notification click', async () => {
    const m = mini();
    const popup = { id: 9, windowId: 11, url: BASE + 'index.html#/signTx?website=example' };
    const popupWindow = { id: 11, type: 'popup', focused: true };
    m.tabs.query.mockImplementation(async (opts?: { windowType?: string }) =>
      opts?.windowType === 'normal' ? [] : [popup]);
    m.windows.get.mockResolvedValue(popupWindow);
    await openPaymentsTab('p1', m.deps);
    expect(m.tabs.update).not.toHaveBeenCalled();
    expect(m.tabs.create).toHaveBeenCalledWith({ url: BASE + 'index.html#/agentic-wallet?proposal=p1' });
  });
});

describe('what the notification says', () => {
  const say = async (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

  it('names the app and the amount', async () => {
    const text = await proposalAlertText(say, { app: 'Claude Code', amount: '10 ADA', balancesHidden: false });
    expect(text.title).toBe('agentWallet.proposals.alert.title {"app":"Claude Code"}');
    expect(text.message).toBe('agentWallet.proposals.alert.message {"amount":"10 ADA"}');
  });

  it('leaves the amount out while balances are hidden', async () => {
    const text = await proposalAlertText(say, { app: 'Claude Code', amount: '10 ADA', balancesHidden: true });
    expect(text.message).toBe('agentWallet.proposals.alert.messageHidden');
    expect(JSON.stringify(text)).not.toContain('10 ADA');
  });
});
