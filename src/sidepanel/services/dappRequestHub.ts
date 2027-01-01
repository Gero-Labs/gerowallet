import { ref } from 'vue';
import { PANEL_PLACE_MESSAGE } from '@/chrome/panelPlaces';
import { trackUsage } from '@/services/usageCounters/trackUsage';
import { signsOnDevice } from '@/shared/composables/useHardwareTxSigner';
import type { FeatureKey } from '@/services/usageCounters/usageCatalogue';
import { walletStore } from '@/stores/walletStore';

export interface DAppRequest {
  type: 'dapp-request';
  method: 'enable' | 'signTx' | 'signTxs' | 'signData' | 'midnight_connect' | 'midnight_signData' | 'midnight_makeTransfer'
    | 'midnight_balanceUnsealedTransaction' | 'midnight_makeIntent' | 'midnight_privateBalanceAccess' | 'midnight_provingServer'
    | 'btcSignPsbt' | 'btcSignMessage' | 'wcSessionProposal' | 'solana_connect' | 'solana_signMessage' | 'solana_signTransaction' | 'solana_signIn';
  requestId: string;
  payload: unknown;
}

/** Sent by the worker after re-delivery: the requests it still holds for this panel. */
interface DAppLiveMessage {
  type: 'dapp-live';
  requestIds: string[];
}

// The response value handed back to the dApp: a signature string, a boolean
// (enable), a COSE object (signData), etc. — opaque to the hub itself.
type DAppResponseData = unknown;

// Methods this panel version can render. Anything else gets an immediate NACK
// so the dApp receives an error instead of hanging against a dropped message.
// WalletConnect session *requests* (signing) reuse signTx/signData/
// btcSignPsbt/btcSignMessage directly — same rendering, different origin
// metadata — so only the session *proposal* (pairing) needs its own method.
const VALID_METHODS = new Set([
  'enable', 'signTx', 'signTxs', 'signData', 'midnight_connect', 'midnight_signData',
  'midnight_makeTransfer', 'midnight_balanceUnsealedTransaction', 'midnight_makeIntent', 'midnight_privateBalanceAccess', 'midnight_provingServer',
  'btcSignPsbt', 'btcSignMessage', 'wcSessionProposal', 'solana_connect', 'solana_signMessage', 'solana_signTransaction', 'solana_signIn',
]);

const isVisible = ref(false);
const currentRequest = ref<DAppRequest | null>(null);
const requestQueue = ref<DAppRequest[]>([]);
const connectionLost = ref(false);
// True only while DAppOverlay is mounted (wallet unlocked + active). Gates
// whether a delivered request may be shown or must stay queued — see promoteNext.
let overlayReady = false;

let port: chrome.runtime.Port | null = null;
let retryCount = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let resolvedTabId = '';
// The window this panel sits in, read once and kept: a panel does not move to another window, and
// "the current window" is surest when the panel loads, in the window its owner just opened it in.
let ownWindowId: number | null = null;
// Responses produced while the port was down; flushed on reconnect. Safe
// because background now parks requests on disconnect instead of rejecting.
const pendingResponses: Array<{ requestId: string; data: DAppResponseData; error: string | null }> = [];
const seenRequestIds = new Set<string>();
// Duplicate enable() calls from the SAME origin coalesce onto one prompt.
// dApps (e.g. DexHunter) fire enable() several times on load; each gets a
// distinct requestId, so without this every call stacked its own Connection
// Request. Here: origin -> the duplicates waiting on the primary prompt's
// answer. When the primary is approved/rejected they all get the same response —
// approving once connects, no prompt spam. The whole request is kept, not only
// its id: when the primary is dropped unanswered (dropRequestsNotLive), the next
// duplicate becomes the prompt.
const coalescedEnables = new Map<string, DAppRequest[]>();

/**
 * The feature a request counts as in the anonymous usage counters: a connection, a signature or a
 * WalletConnect pairing, never its origin. The Midnight proving-access prompts count as none.
 */
function countedFeature(method: DAppRequest['method']): FeatureKey | null {
  if (method === 'enable' || method === 'midnight_connect' || method === 'solana_connect') return 'dapp_connect';
  if (method === 'wcSessionProposal') return 'walletconnect_pair';
  if (method === 'midnight_privateBalanceAccess' || method === 'midnight_provingServer') return null;
  return 'dapp_sign';
}

/** The requests already counted as opened: the same object is parked and promoted again. */
const openedRequests = new WeakSet<DAppRequest>();

/** An approved request: its feature is done, and a signature made on a device is a hardware signature too. */
function countApproved(method: DAppRequest['method']): void {
  const feature = countedFeature(method);
  if (!feature) return;
  trackUsage({ type: 'feature_done', subject: feature });
  if (feature === 'dapp_sign' && signsOnDevice(walletStore.loggedWallet?.type)) {
    trackUsage({ type: 'feature_done', subject: 'hardware_sign' });
  }
}

function originOf(req: DAppRequest): string {
  const p = req.payload as { website?: string } | null;
  return p && typeof p.website === 'string' ? p.website : '';
}

// Deliver the primary enable's answer to every coalesced duplicate for its
// origin, mirroring respond()'s dedupe-set eviction rules.
function drainCoalescedEnables(origin: string, data: DAppResponseData, error: string | null) {
  if (!origin) return;
  const waiting = coalescedEnables.get(origin);
  if (!waiting) return;
  coalescedEnables.delete(origin);
  for (const { requestId } of waiting) {
    const delivered = safePost({ type: 'dapp-response', requestId, data, error });
    if (!delivered) pendingResponses.push({ requestId, data, error });
    else seenRequestIds.delete(requestId);
  }
}

// The duplicate that takes over from a dropped enable; the others keep waiting,
// now on this one.
function takeNextCoalescedEnable(dropped: DAppRequest): DAppRequest | undefined {
  if (dropped.method !== 'enable') return undefined;
  const origin = originOf(dropped);
  const waiting = coalescedEnables.get(origin);
  const next = waiting?.shift();
  if (waiting?.length === 0) coalescedEnables.delete(origin);
  return next;
}

// An enable for this origin already prompting or queued? Then a new enable is a
// duplicate that should wait on that one, not open its own prompt.
function hasPendingEnable(origin: string): boolean {
  if (!origin) return false;
  if (currentRequest.value?.method === 'enable' && originOf(currentRequest.value) === origin) return true;
  if (coalescedEnables.has(origin)) return true;
  return requestQueue.value.some((r) => r.method === 'enable' && originOf(r) === origin);
}

/** The tab this panel was opened for, from its own address. A panel of the whole window has none. */
function tabFromUrl(): string | null {
  const search = typeof window !== 'undefined' ? window.location.search : '';
  return new URLSearchParams(search).get('tabId');
}

function resolveTabId(): Promise<string> {
  const fromUrl = tabFromUrl();
  if (fromUrl) return Promise.resolve(fromUrl);
  return new Promise((resolve) => {
    try {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        resolve(tabs && tabs[0]?.id !== undefined ? String(tabs[0].id) : '');
      });
    } catch {
      resolve('');
    }
  });
}

function connect() {
  try {
    port = chrome.runtime.connect({ name: `mini-gero-dapp-channel:${resolvedTabId}` });
  } catch (e) {
    console.warn('[DAppHub] connect failed:', e);
    port = null;
    scheduleReconnect();
    return;
  }
  connectionLost.value = false;
  retryCount = 0;
  flushPendingResponses();
  sayPlace(port);

  port.onMessage.addListener((message: DAppRequest | DAppLiveMessage) => {
    if (message?.type === 'dapp-live') {
      if (Array.isArray(message.requestIds)) dropRequestsNotLive(new Set(message.requestIds));
      return;
    }
    if (message?.type !== 'dapp-request' || !message.requestId) return;
    if (!VALID_METHODS.has(message.method)) {
      safePost({ type: 'dapp-nack', requestId: message.requestId, error: 'unsupported_method' });
      return;
    }
    if (seenRequestIds.has(message.requestId)) return; // re-delivery dedupe
    seenRequestIds.add(message.requestId);
    // Coalesce duplicate enable() from the same origin: it waits on the primary
    // prompt instead of stacking its own (see coalescedEnables).
    if (message.method === 'enable') {
      const origin = originOf(message);
      if (hasPendingEnable(origin)) {
        const waiting = coalescedEnables.get(origin) ?? [];
        waiting.push(message);
        coalescedEnables.set(origin, waiting);
        return;
      }
    }
    // Always enqueue, then let promoteNext() decide whether it can be shown.
    // It only becomes the visible currentRequest when the overlay is actually
    // mounted (wallet unlocked) — a request delivered while locked stays queued
    // instead of occupying currentRequest invisibly and blocking everything
    // behind it (see setOverlayReady).
    requestQueue.value.push(message);
    promoteNext();
  });

  port.onDisconnect.addListener(() => {
    port = null;
    connectionLost.value = true;
    scheduleReconnect();
  });
}

/**
 * Tells the worker where this panel is (`panelPlaces.ts`). A side panel is no tab, so the worker
 * cannot ask Chrome which window holds it, and it needs that to bring this window forward for a
 * payment request instead of opening a second Gero Mini. The tab is named only for a panel that
 * was opened for one tab: the tab the port is registered under is, for a panel of the whole
 * window, just the tab that was showing when it loaded.
 */
function sayPlace(to: chrome.runtime.Port): void {
  const say = (windowId: number) => {
    if (port !== to) return;
    const forTab = Number.parseInt(tabFromUrl() ?? '', 10);
    try {
      to.postMessage({ type: PANEL_PLACE_MESSAGE, windowId, ...(Number.isInteger(forTab) && forTab >= 0 ? { tabId: forTab } : {}) });
    } catch {
      // The port died meanwhile: the next connect says it again.
    }
  };
  if (ownWindowId !== null) return say(ownWindowId);
  try {
    chrome.windows.getCurrent((current) => {
      if (chrome.runtime.lastError || typeof current?.id !== 'number') return;
      ownWindowId ??= current.id;
      say(ownWindowId);
    });
  } catch {
    // No window to name here: a request then opens Gero Mini's own window, as before.
  }
}

function scheduleReconnect() {
  if (retryTimer) return;
  const delay = Math.min(1000 * Math.pow(2, retryCount), 30000);
  retryCount++;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    connect();
  }, delay);
}

function safePost(message: unknown): boolean {
  if (!port) return false;
  try {
    port.postMessage(message);
    return true;
  } catch {
    port = null;
    connectionLost.value = true;
    scheduleReconnect();
    return false;
  }
}

function flushPendingResponses() {
  while (pendingResponses.length > 0) {
    const r = pendingResponses[0];
    const ok = safePost({ type: 'dapp-response', requestId: r.requestId, data: r.data, error: r.error });
    if (!ok) return; // port died again; keep the rest queued
    pendingResponses.shift();
  }
}

function respond(requestId: string, data: DAppResponseData, error: string | null = null) {
  // Captured before currentRequest is cleared: if this is an enable, its
  // coalesced duplicates get the same answer.
  const finalized = currentRequest.value;
  const delivered = safePost({ type: 'dapp-response', requestId, data, error });
  if (!delivered) {
    pendingResponses.push({ requestId, data, error });
  }
  // Evict from the dedupe set ONLY when the response actually reached the
  // background. If it was queued instead, background still has the request
  // parked and will re-deliver it synchronously on the next port reconnect —
  // BEFORE our flushed response is processed — so the id must stay in
  // seenRequestIds or the user gets the approval dialog a second time for a
  // request they already answered. (Deleting on successful flush would NOT
  // work for the same ordering reason; ids of offline-answered requests are
  // one UUID string each and live only for this panel document's lifetime.)
  if (delivered) seenRequestIds.delete(requestId);
  currentRequest.value = null;
  isVisible.value = false;
  if (finalized?.requestId === requestId && finalized.method === 'enable') {
    drainCoalescedEnables(originOf(finalized), data, error);
  }
  promoteNext();
}

/**
 * After (re)connecting, the worker re-delivers what it still holds for this tab
 * and then names those requests in a `dapp-live` message. Anything shown or
 * queued here that is not named died with a restarted worker: the dApp already
 * got an error, and an answer would go nowhere, so the prompt is dropped
 * instead of asking the user to approve a request no one is waiting for.
 *
 * The re-delivery comes first, so a live enable may already be waiting on a dead
 * prompt of its site: it takes that prompt's place, or it would never be shown
 * and the site would wait forever.
 */
function dropRequestsNotLive(live: Set<string>) {
  const keep = (r: DAppRequest) => {
    if (live.has(r.requestId)) return true;
    seenRequestIds.delete(r.requestId);
    return false;
  };
  // The duplicates first, so only a live one can take a dropped prompt's place.
  for (const [origin, waiting] of coalescedEnables) {
    const kept = waiting.filter(keep);
    if (kept.length) coalescedEnables.set(origin, kept);
    else coalescedEnables.delete(origin);
  }
  requestQueue.value = requestQueue.value.flatMap((r) => (keep(r) ? r : takeNextCoalescedEnable(r) ?? []));
  const current = currentRequest.value;
  if (current && !keep(current)) {
    currentRequest.value = null;
    isVisible.value = false;
    const next = takeNextCoalescedEnable(current);
    if (next) requestQueue.value.unshift(next);
    promoteNext();
  }
}

// Pull the next queued request into view — but only when the overlay is mounted
// (wallet unlocked) so it can actually be shown and acted on, and only when
// nothing is already displayed. No-op otherwise; the request stays queued.
function promoteNext() {
  if (!overlayReady || currentRequest.value) return;
  const next = requestQueue.value.shift();
  if (next) {
    currentRequest.value = next;
    isVisible.value = true;
    // Counted once per request: one parked while the overlay was gone is shown again, not opened again.
    const feature = countedFeature(next.method);
    if (feature && !openedRequests.has(next)) {
      openedRequests.add(next);
      trackUsage({ type: 'feature_open', subject: feature });
    }
  }
}

// Driven by DAppOverlay's mount lifecycle (it renders only when the wallet is
// unlocked + active). While the overlay is gone, a delivered request must not
// sit as an invisible currentRequest blocking the queue: park the current one
// back at the front so it re-shows when the overlay remounts on unlock.
function setOverlayReady(ready: boolean) {
  overlayReady = ready;
  if (ready) {
    promoteNext();
  } else if (currentRequest.value) {
    requestQueue.value.unshift(currentRequest.value);
    currentRequest.value = null;
    isVisible.value = false;
  }
}

function approve(data: DAppResponseData) {
  if (!currentRequest.value) return;
  const { method, requestId } = currentRequest.value;
  respond(requestId, data);
  countApproved(method);
}

function reject(reason = 'user_rejected') {
  if (currentRequest.value) respond(currentRequest.value.requestId, null, reason);
}

/**
 * Reject one specific QUEUED item (not the currently displayed one) without
 * disturbing currentRequest — lets a user clear a single unwanted queued
 * request (or all of them, via rejectAll) instead of only ever being able to
 * act on whatever happens to be on top.
 */
function rejectQueued(requestId: string, reason = 'user_rejected') {
  const idx = requestQueue.value.findIndex((r) => r.requestId === requestId);
  if (idx === -1) return;
  const [removed] = requestQueue.value.splice(idx, 1);
  const delivered = safePost({ type: 'dapp-response', requestId, data: null, error: reason });
  if (!delivered) pendingResponses.push({ requestId, data: null, error: reason });
  // Same rule as respond(): only evict from the dedupe set on real delivery,
  // so a parked re-delivery of an already-rejected request is swallowed.
  if (delivered) seenRequestIds.delete(requestId);
  // Rejecting a queued primary enable also rejects its coalesced duplicates.
  if (removed?.method === 'enable') {
    drainCoalescedEnables(originOf(removed), null, reason);
  }
}

/** Reject everything: every queued item, then the currently displayed one. */
function rejectAll(reason = 'user_rejected') {
  for (const item of [...requestQueue.value]) {
    rejectQueued(item.requestId, reason);
  }
  reject(reason);
}

export const hub = {
  isVisible,
  currentRequest,
  requestQueue,
  connectionLost,
  approve,
  reject,
  rejectQueued,
  rejectAll,
  respond,
  setOverlayReady,
  // test hook: force an immediate reconnect (bypasses the backoff timer)
  async _reconnectNow() {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    connect();
  },
};

let initialized = false;

export async function initDappRequestHub() {
  if (initialized) return;
  initialized = true;
  resolvedTabId = await resolveTabId();
  connect();
  // A hidden panel can burn through retries; give it a fresh start when the
  // user looks at it again instead of staying a permanent zombie.
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !port) {
        retryCount = 0;
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        connect();
      }
    });
  }
}
