// Push notifications — wiring of the notify machine into the service worker.
//
// Handover B2. Everything network- or key-related runs here in the background; the
// UI only sends NOTIFY_* messages (background.ts handlers) and reads getState().
// Composes: notifyStore (private store, notifyStorage.ts) + notifyClient (fetch, relay identity,
// chrome.alarms for long retries) + notifyRegistration (the §8 state machine).
//
// Triggers (§8.2): worker start (background.ts, not awaited), the daily
// `notify-reassert` alarm, the `notify-retry` alarm after a long Retry-After,
// `pushsubscriptionchange`, and login. Every one of them obeys the opt-out rule
// inside reassert(): with the browser switch off, nothing subscribes.

import { debugLog } from '@/utils/debug';
import { localeLanguage } from '@/plugins/i18n.config';
import { geroStore, walletsLoaded } from '@/stores/geroStore';
import { supportedWallets } from '@/shared/utils/supportedWallet';
import { walletStore } from '@/stores/walletStore';
import { networkStore } from '@/stores/networkStore';
import { walletManager } from '@/services/walletManager.service';
import { loadOrCreateDeviceIdentity } from '@/services/crossDevice/deviceIdentityStore';
import { loadDeviceRegisterProof } from '@/services/crossDevice/deviceProofStore';
import { ANNOUNCEMENT_EDITORIAL_KEYS, ANNOUNCEMENT_FEED_KEYS } from '@/utils/announcementKeys';
import { wireNetwork } from '@/services/announcements/announcementAudience';
import { createAnnouncementEngine, type RefreshReason } from '@/services/announcements/announcementEngine';
import { createAnnouncementFeed, DEFAULT_ANNOUNCEMENTS_API_URL } from '@/services/announcements/announcementFeed';
import { announcementHooks } from '@/services/announcements/announcementHooks';
import { announcementEventTag, createAnnouncementStore, type StoredAnnouncement } from '@/services/announcements/announcementStore';
import { readFeatureFlagMirror } from '@/shared/utils/featureFlagMirror';
import { registrationInviteKey } from '@/services/vaultInvites/vaultInviteBackground';
import { vaultInviteHooks } from '@/services/vaultInvites/vaultInviteHooks';
import { vaultProposalHooks } from '@/services/vaultProposals/vaultProposalHooks';
import type { InviteTransport } from '@/services/vaultInvites/inviteApi';
import { createNotifyClient, DEFAULT_NOTIFY_API_URL } from './notifyClient';
import { alertsOn } from './notifyLinks';
import { createNotifyStore, type NotifyDeviceState, type NotifyWalletState } from './notifyStore';
import {
  createNotifyRegistration, DEVICE_CAPS, VAULT_INVITES_CAP, isEligibleWallet, NOTIFY_REASSERT_ALARM, NOTIFY_RETRY_ALARM, toBcp47, wireNetworkOf,
  type LoggedWallet, type NotifyRegistration, type PushManagerLike, type ReassertTrigger, type WatchListingsInput, type WatchOrdersInput,
} from './notifyRegistration';
import { notifyHooks } from './notifyHooks';
import { settleVaultInbox } from './vaultInboxSettle';
import { requestSettingsTabOnLoad } from './notifyStorage';
import { systemIntroWanted } from './notifyIntro';
import { createNotifyPushHandlers, type ToastRequest } from './notifyPush';
import { pushLocale, type RouteIntent, type TokenInfo } from './notifyRender';
import type { NotifyConfig, WalletPrefsWrite } from './notifyTypes';
import { setWorkerEventHandler } from '@/chrome/workerEventGate';
import { installNotifyHandlers, withinLimit, WALLETS_LOAD_LIMIT_MS } from './notifyListeners';

interface WorkerRegistration {
  pushManager?: PushManagerLike;
  showNotification?: (title: string, options: NotificationOptions) => Promise<void>;
  getNotifications?: (filter?: { tag?: string }) => Promise<Array<{ close(): void }>>;
}
declare const self: { registration?: WorkerRegistration } & typeof globalThis;

const log = (m: string) => debugLog('🔔', m);

export const notifyStore = createNotifyStore(undefined, (m, e) => log(`${m}: ${String(e)}`));

/** Broadcast announcements: verified documents, read marks and the kinds switched off (private store). */
const announcementStore = createAnnouncementStore();
/** The keys pinned in this build, and nothing else: no key is ever read from storage or the network. */
const announcementKeys = { editorial: ANNOUNCEMENT_EDITORIAL_KEYS, feed: ANNOUNCEMENT_FEED_KEYS };
/**
 * Announcement pushes are asked for only by a build that can verify one. With no key pinned every
 * such push could only be the generic "News from Gero", so the server is told not to send any.
 */
const announcementCaps = (): string[] => (announcementKeys.editorial.length || announcementKeys.feed.length ? [...DEVICE_CAPS] : []);
/**
 * The kill switch, from the flag mirror in the private store (the flag service cannot run in the
 * worker). On unless the mirror says an explicit `false`, so a worker that starts before any page
 * has loaded the flags behaves as it does by default.
 */
const announcementsOn = async (): Promise<boolean> => (await readFeatureFlagMirror())['isAnnouncementsEnabled'] !== false;

/**
 * This device's GeroVault invite public key, made on the first registration or re-assertion where
 * vault invitations are available (`deviceInviteKey.ts`), not only when Create vault is opened.
 * PUT /device carries it with the `vault_invites` cap; without one the device is never a directory
 * entry, and an invitation to its wallet reaches only decoys. Throws when the key cannot be read,
 * so no PUT goes out that would erase the key gero-sync holds.
 */
const vaultInviteKey = (): Promise<string | null> => registrationInviteKey(log);

const notifyClient = createNotifyClient({
  baseUrl: import.meta.env['VITE_NOTIFY_API_URL'] || DEFAULT_NOTIFY_API_URL,
  fetch: (input, init) => fetch(input, init),
  store: notifyStore,
  identity: () => loadOrCreateDeviceIdentity(),
  // A Retry-After the worker cannot sit through (a nonce-store fence, up to 600 s): one alarm.
  scheduleRetry: (dueAt, reason) => {
    log(`retry scheduled in ${Math.round((dueAt - Date.now()) / 1000)} s (${reason})`);
    chrome.alarms.create(NOTIFY_RETRY_ALARM, { when: dueAt });
  },
  deviceBody: async () => {
    // device_unknown recovery keeps the current target if there is one, else transport none.
    const identity = await loadOrCreateDeviceIdentity();
    const device = await notifyStore.getDevice();
    const sub = device.browserEnabled ? await self.registration?.pushManager?.getSubscription() : null;
    const j = sub?.toJSON();
    return {
      protocol: 1, relayPubKey: identity.pubKeyHex, platform: 'extension', appVersion: chrome.runtime.getManifest().version,
      locale: toBcp47(await storedLocale()), osPermission: true,
      transport: j && device.vapidKid ? 'webpush' : 'none',
      ...(j && device.vapidKid ? { webpush: { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, vapidKid: device.vapidKid, expirationTime: j.expirationTime ?? null } } : {}),
      // The same announcement fields the registration machine sends, so a recovery does not lose them.
      caps: [...announcementCaps(), ...((await vaultInviteKey()) ? [VAULT_INVITES_CAP] : [])],
      announcementsOff: (await announcementStore.getPrefs()).off,
      ...(await vaultInviteKey().then((inviteKey) => (inviteKey ? { inviteKey } : {}))),
    };
  },
  log,
});

async function storedLocale(): Promise<string> {
  try {
    const saved = (await chrome.storage.local.get('geroStore')) as Record<string, { config?: { locale?: string } } | undefined>;
    // Normalized once here, so rendering, registration and device recovery all
    // see the same ready locale (a key of READY_LANGUAGES; anything else is 'us').
    return pushLocale(saved?.['geroStore']?.config?.locale);
  } catch { return 'us'; }
}

function loggedWallet(): LoggedWallet | null {
  const bg = walletManager.getWallet();
  if (!bg) return null;
  return {
    id: bg.id, chain: bg.chain, network: bg.network, type: bg.type, stakeAddress: bg.stakeAddress,
    derivePaymentCredentials: () => bg.derivePaymentCredentials(),
  };
}

export const notifyRegistration: NotifyRegistration = createNotifyRegistration({
  client: notifyClient,
  store: notifyStore,
  identity: () => loadOrCreateDeviceIdentity(),
  pushManager: () => self.registration?.pushManager ?? null, // read at call time (e2e patches it)
  appVersion: () => chrome.runtime.getManifest().version,
  locale: storedLocale,
  // reconcile() unlinks every wallet this list lacks, so it must never read the empty list of a
  // worker that is still starting (a woken pushsubscriptionchange, an early alarm): wait for the
  // wallets, and fail the re-assert rather than reconcile against nothing.
  wallets: async () => {
    await withinLimit(walletsLoaded(), WALLETS_LOAD_LIMIT_MS, 'wallets not loaded');
    return Object.values(geroStore.wallets ?? {}).map((w) => ({ id: w.id, chain: w.chain, network: w.network, type: w.type }));
  },
  logged: loggedWallet,
  loadProof: loadDeviceRegisterProof,
  produceProof: (auth) => walletManager.produceDeviceRegisterProof(auth),
  announcementsOff: async () => (await announcementStore.getPrefs()).off,
  caps: announcementCaps,
  inviteKey: vaultInviteKey,
  log,
});

/** The signed transport of the GeroVault invitation routes (`vaultInvites/inviteApi.ts`). */
export const vaultInviteTransport: InviteTransport = { send: (method, path, body) => notifyClient.send(method, path, body) };

/** What the UI (B-M3) and the debug commands read. */
export interface NotifyState {
  device: NotifyDeviceState;
  wallets: Record<string, NotifyWalletState>;
  /** The logged-in wallet's id, whether it can be registered at all, and its wire network. */
  logged: { walletId: number; eligible: boolean; network: string } | null;
  /** Every installed wallet, for the "other wallets" list; `eligible` is judged without a stake address. */
  installed: Array<{ id: number; name: string; chain: string; network: string; type?: string; eligible: boolean }>;
  /** The last /config (cached up to 1 h), or null before any fetch. */
  config: NotifyConfig | null;
  pushSupported: boolean;
}

/** Could this wallet be turned on at all (the stake address is only known once it is open)? */
function installedEligible(w: { chain: string; network: string; type?: string }): boolean {
  return w.chain === 'Cardano' && (w.type === undefined || w.type === 'Normal') && ['Mainnet', 'Preprod', 'Preview'].includes(w.network);
}

export async function getNotifyState(opts: { refreshConfig?: boolean; syncServer?: boolean } = {}): Promise<NotifyState> {
  const logged = loggedWallet();
  let config: NotifyConfig | null = (await notifyStore.getConfigCache())?.config ?? null;
  if (opts.refreshConfig) {
    try { config = await notifyClient.getConfig({ force: !config }); } catch (e) { log(`config refresh failed: ${String(e)}`); }
  }
  // The tab opening also pulls GET /device, so a preference another device wrote (iOS) shows here (§4.8).
  if (opts.syncServer && (await notifyStore.getDevice()).browserEnabled) {
    await reassert('settings');
    if (logged) await notifyRegistration.refreshPrefs(logged.id).catch((e) => log(`prefs refresh failed: ${String(e)}`));
  }
  return {
    device: await notifyStore.getDevice(),
    wallets: await notifyStore.getWallets(),
    logged: logged ? { walletId: logged.id, eligible: isEligibleWallet(logged), network: `cardano-${logged.network.toLowerCase()}` } : null,
    installed: supportedWallets(geroStore.wallets).map((w) => ({ id: w.id, name: w.name, chain: w.chain, network: w.network, type: w.type, eligible: installedEligible(w) })),
    config,
    pushSupported: !!self.registration?.pushManager,
  };
}

let running: Promise<unknown> | null = null;
/** Serialise re-assertions: a login racing the start-up run must not double-register. */
export function reassert(trigger: ReassertTrigger): Promise<void> {
  // A worker woken by pushsubscriptionchange (or an early alarm) has not read its wallets yet:
  // wait for them before anything reaches the server (reconcile() would unlink the wallets it
  // does not see). wallets() above waits too, for callers that do not come through here.
  const run = (running ?? Promise.resolve())
    .then(() => withinLimit(walletsLoaded(), WALLETS_LOAD_LIMIT_MS, 'wallets not loaded'))
    .then(() => notifyRegistration.reassert(trigger)).then((r) => log(`reassert(${trigger}) -> ${r}`), (e) => log(`reassert(${trigger}) threw ${String(e)}`));
  running = run;
  return run;
}

let credentialsTimer: ReturnType<typeof setTimeout> | null = null;
notifyHooks.credentialsChanged = () => {
  if (credentialsTimer) clearTimeout(credentialsTimer);
  credentialsTimer = setTimeout(() => {
    credentialsTimer = null;
    notifyRegistration.credentialsChanged().catch((e) => log(`credentialsChanged failed: ${String(e)}`));
  }, 5_000);
};

// ---- push handling (B3, B4, B5, B8) ------------------------------------------

async function storedWalletName(walletId: number): Promise<string> {
  try {
    const saved = (await chrome.storage.local.get('geroStore')) as Record<string, { wallets?: Record<string, { name?: string }> } | undefined>;
    return saved?.['geroStore']?.wallets?.[String(walletId)]?.name || 'Wallet';
  } catch { return 'Wallet'; }
}

async function storedLoggedWalletId(): Promise<number | null> {
  try {
    const saved = (await chrome.storage.local.get('walletStore')) as Record<string, { loggedWallet?: { id?: number } | null } | undefined>;
    const id = saved?.['walletStore']?.loggedWallet?.id;
    return typeof id === 'number' ? id : null;
  } catch { return null; }
}

/** NOTIFY_PRESENT to every open extension page; true when one rendered the toast within 250 ms. */
function presentToPages(request: ToastRequest): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 250);
    try {
      chrome.runtime.sendMessage({ method: 'NOTIFY_PRESENT', data: request, target: 'gerowallet', sender: 'extension' }, (reply?: { shown?: boolean }) => {
        clearTimeout(timer);
        void chrome.runtime.lastError; // no receiver: nothing is open
        resolve(reply?.shown === true);
      });
    } catch { clearTimeout(timer); resolve(false); }
  });
}

/** B4: focus the dashboard tab on the route, or open one. The side panel route waits on B0's click test. */
async function openDashboard(route: RouteIntent): Promise<void> {
  if (route.settingsTab) await requestSettingsTabOnLoad({ tab: route.settingsTab });
  await focusDashboard(route.dashboard);
}

/**
 * The offer's system notification was clicked (notifyIntro.ts): Settings > Notifications on the
 * dashboard, with the enable step started (`enable: 'notify'` is read by ContentLayout).
 */
export async function openNotifySettings(): Promise<void> {
  await requestSettingsTabOnLoad({ tab: 'notifications', enable: 'notify' });
  await focusDashboard('/');
}

async function focusDashboard(path: string): Promise<void> {
  const base = chrome.runtime.getURL('index.html');
  const url = `${base}#${path}`;
  const tabs = await chrome.tabs.query({ url: `${base}*` });
  const existing = tabs.find((t) => typeof t.id === 'number');
  if (existing && typeof existing.id === 'number') {
    await chrome.tabs.update(existing.id, { active: true, url });
    if (typeof existing.windowId === 'number') await chrome.windows.update(existing.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url });
}

type TokenMeta = { metadata?: { ticker?: unknown; decimals?: unknown } | null } | undefined;

/**
 * B3: name and scale a received asset from what the worker already holds: the open wallet's token
 * (registry or CIP-68 metadata resolved on sync), else the network-wide asset map. Neither may be
 * hydrated on a cold start, in which case the renderer falls back to the server's symbol.
 */
function storedTokenInfo(unit: string): TokenInfo | undefined {
  const held = (walletStore.tokens as Record<string, TokenMeta>)[unit];
  const known = (networkStore.assets as Record<string, TokenMeta>)?.[unit];
  const meta = held?.metadata ?? known?.metadata;
  if (!meta) return undefined;
  return {
    ...(typeof meta.ticker === 'string' ? { ticker: meta.ticker } : {}),
    decimals: typeof meta.decimals === 'number' ? meta.decimals : 0, // registry semantics: no decimals field means none
  };
}

// ---- broadcast announcements (services/announcements) ------------------------

/**
 * The wire networks of the installed Cardano wallets, for an announcement that names networks.
 * On a cold start (a push wake) the store is not hydrated yet, so the stored copy stands in. That
 * copy lives in chrome.storage.local, which a content script could rewrite, but all it decides here
 * is which of Gero's own signed announcements are relevant: it cannot make an unsigned one show.
 */
async function installedNetworks(): Promise<string[]> {
  let wallets = Object.values(geroStore.wallets ?? {}) as Array<{ chain?: string; network?: string }>;
  if (!wallets.length) {
    try {
      const saved = (await chrome.storage.local.get('geroStore')) as Record<string, { wallets?: Record<string, { chain?: string; network?: string }> } | undefined>;
      wallets = Object.values(saved?.['geroStore']?.wallets ?? {});
    } catch { wallets = []; }
  }
  const networks = wallets.map((w) => wireNetwork(String(w.chain ?? ''), String(w.network ?? ''))).filter((n): n is string => n !== null);
  return [...new Set(networks)];
}

/** Offer a verified announcement to open pages as a snackbar. Never a system notification. */
async function presentAnnouncement(item: StoredAnnouncement): Promise<boolean> {
  const locale = pushLocale(await storedLocale());
  const text = item.document.content[localeLanguage(locale)] ?? item.document.content['en'];
  if (!text) return false;
  const id = item.document.id;
  const path = `/?announcement=${id}`;
  return presentToPages({ e: announcementEventTag(id), title: text.title, body: text.summary, route: { dashboard: path, sidepanel: path }, walletId: null, announcementId: id });
}

const announcementEngine = createAnnouncementEngine({
  feed: createAnnouncementFeed({
    baseUrl: import.meta.env['VITE_ANNOUNCEMENTS_API_URL'] || DEFAULT_ANNOUNCEMENTS_API_URL,
    fetch: (input, init) => fetch(input, init),
  }),
  store: announcementStore,
  keys: announcementKeys,
  flagOn: announcementsOn,
  install: async () => ({ version: chrome.runtime.getManifest().version, networks: await installedNetworks() }),
  present: presentAnnouncement,
  // The server must learn the new opt-outs, or it keeps pushing a kind this browser no longer shows.
  onPrefsChanged: () => { void reassert('settings'); },
  log,
});

announcementHooks.feedChanged = (seq) => announcementEngine.onFeedChanged(seq);
announcementHooks.forPush = (aid, kind) => announcementEngine.forPush(aid, kind);

/** Read the feed now. Never awaited by anything that matters: a slow or failing feed delays nothing. */
export function announcementsRefresh(reason: RefreshReason): Promise<void> {
  return announcementEngine.refresh(reason).then((r) => log(`announcements(${reason}) -> ${r}`), (e) => log(`announcements(${reason}) threw ${String(e)}`));
}

/** What the announcement messages do (background.ts handlers). Every argument is re-validated inside. */
export const announcementActions = {
  refresh: () => announcementsRefresh('page'),
  read: (id: unknown) => (id === undefined ? announcementEngine.markAllRead() : announcementEngine.markRead(id)),
  dismissBanner: (id: unknown) => announcementEngine.dismissBanner(id),
  setPrefs: (off: unknown) => announcementEngine.setPrefs(off),
};

export const notifyPushHandlers = createNotifyPushHandlers({
  store: notifyStore,
  showNotification: async (title, options) => { await self.registration?.showNotification?.(title, options); },
  presentToPages,
  announcement: (aid, kind) => announcementHooks.forPush(aid, kind),
  vaultInvite: (t, setupId) => vaultInviteHooks.forPush(t, setupId),
  vaultProposal: (roomId, seq) => vaultProposalHooks.forPush(roomId, seq),
  vaultOfRoom: (roomId) => vaultProposalHooks.vaultOfRoom(roomId),
  settleVaultRows: () => vaultProposalHooks.settle(),
  locale: storedLocale,
  tokenInfo: storedTokenInfo,
  walletName: storedWalletName,
  loggedWalletId: storedLoggedWalletId,
  openDashboard,
  iconUrl: chrome.runtime.getURL('public/logo128.png'),
  log,
});

// ---- GeroVault request reminders and the bell's vault rows (GV-30) -----------------------------

/** The bell's vault request rows follow what each request still asks of this device's owner. */
vaultProposalHooks.settle = () => notifyStore.settleVaultRows(async () => {
  const waiting = await vaultProposalHooks.waiting();
  return waiting ? new Map(waiting.map((w) => [`${w.vaultId}:${w.proposalId}`, w.need])) : null;
});

/**
 * The reminder alarm (`VAULT_REMINDER_ALARM`): every reminder due now is shown once, as a vault push
 * is, unless its vault has reminders switched off; then the bell's vault rows are settled. Never throws.
 */
export async function vaultReminders(): Promise<void> {
  try {
    await notifyPushHandlers.showVaultReminders(await vaultProposalHooks.reminders());
  } catch (e) { log(`vault reminders failed: ${String(e)}`); }
}

/** Installs the push handlers behind the worker's gate (notifyListeners.ts; called last by background.ts). */
export function installNotifyListeners(): void {
  installNotifyHandlers({
    setHandler: setWorkerEventHandler,
    handlePush: (text) => notifyPushHandlers.handlePush(text),
    handleNotificationClick: (notification) => notifyPushHandlers.handleNotificationClick(notification),
    reassert: () => reassert('pushsubscriptionchange'),
    pushSupported: () => !!self.registration?.pushManager,
    scheduleDailyReassert: () => chrome.alarms.create(NOTIFY_REASSERT_ALARM, { delayInMinutes: 24 * 60, periodInMinutes: 24 * 60 }),
    log,
  });
}

/** chrome.alarms.onAlarm: returns true when the alarm was one of ours. */
export function onNotifyAlarm(name: string): boolean {
  if (name === NOTIFY_REASSERT_ALARM) { void reassert('alarm'); return true; }
  if (name === NOTIFY_RETRY_ALARM) { void reassert('retry'); return true; }
  return false;
}

/**
 * After an update (notifyIntro.ts): should the worker offer notifications by a system
 * notification? Once per install, while no wallet is linked and some wallet could be.
 * Fetches /config when none is cached; unreachable means "not now" (the dashboard prompt
 * asks again once it is).
 */
export async function notifyIntroWanted(): Promise<boolean> {
  const state = await getNotifyState({ refreshConfig: true });
  return systemIntroWanted({
    intro: await notifyStore.getIntro(),
    pushSupported: state.pushSupported,
    config: state.config,
    wallets: state.installed.map((w) => ({ eligible: w.eligible, network: wireNetworkOf(w.network), registered: alertsOn(state.wallets[String(w.id)]) })),
  });
}

export const notifyActions = {
  setBrowserEnabled: (enabled: boolean) => notifyRegistration.setBrowserEnabled(enabled),
  introShown: () => notifyStore.updateIntro({ systemShownAt: Date.now() }),
  /** "Turn on" for one wallet (never prompted again for it) or "Not now" for this install. */
  introAnswer: (answer: { walletId?: number; dismiss?: boolean }) => notifyStore.updateIntro({
    ...(typeof answer.walletId === 'number' ? { offered: { [String(answer.walletId)]: Date.now() } } : {}),
    ...(answer.dismiss === true ? { dismissedAt: Date.now() } : {}),
  }),
  enableWallet: (auth?: { password?: string; privateKeyBytes?: Uint8Array }) => notifyRegistration.enableWallet(auth),
  disableWallet: (walletId: number) => notifyRegistration.disableWallet(walletId),
  setPrefs: (walletId: number, write: WalletPrefsWrite) => notifyRegistration.setPrefs(walletId, write),
  walletRemoved: (walletId: number) => notifyRegistration.walletRemoved(walletId),
  inboxRead: (e: string | null) => notifyStore.markInboxRead(e, Date.now()),
  inboxClear: () => notifyStore.clearInbox(),
  /** Vault rows already answered leave "Needs you" (the bell asks when it opens). */
  inboxSettle: () => settleVaultInbox(notifyStore, {
    invite: (ref) => vaultInviteHooks.inboxNeedsYou(ref),
    proposal: (vaultId, proposalId, governance) => vaultProposalHooks.inboxNeedsMe(vaultId, proposalId, governance),
  }),
  watchOrders: (input: WatchOrdersInput) => notifyRegistration.watchOrders(input),
  watchListings: (input: WatchListingsInput) => notifyRegistration.watchListings(input),
  /** GeroVault invitations on this device, apart from browser alerts (`ensureVaultDevice`). */
  ensureVaultDevice: () => notifyRegistration.ensureVaultDevice(),
  setVaultFindable: (on: boolean, auth?: { password?: string; privateKeyBytes?: Uint8Array }) => notifyRegistration.setVaultFindable(on, auth),
};
