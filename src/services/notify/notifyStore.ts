// Push notifications — durable client state in the extension's private store
// (notifyStorage.ts; it used to live in chrome.storage.local, which content scripts can reach).
//
// Handover B1 `notifyStore.ts`. Every access is wrapped in try/catch: a storage failure
// must never take the service worker down, and every reader gets a sane default.
// The storage surface is injectable (an in-memory map in tests), like deviceProofStore.
//
// Keys:
//   notifyDevice          this browser's registration state (opt-in switch, last PUT, clock offset, target)
//   notifyWallets         per local walletId: the link (walletTag, eventKey, creds last sent, prefs)
//   notifyPendingDeletes  durable queue of DELETEs that must reach the server (§8.5)
//   notifyConfigCache     the last /config, cached at most 1 h (§4.1)
//   notifyRetry           one scheduled retry (chrome.alarms) after a long Retry-After (§2.5, G2)
//   notifySeen            LRU of event tags `e` (B-M2 uses it; declared here so the shape is in one place)
//   notifyIntro           the offer to turn notifications on: shown / dismissed / answered per wallet (notifyIntro.ts)

import { NOTIFY_INTRO_KEY, readIntroState, type NotifyIntroState } from './notifyIntro';
import { VAULT_PROPOSAL_PUSH_TYPE, VAULT_REMINDER_TYPE } from './notifyPayload';
import { privateNotifyStorage } from './notifyStorage';
import type { NotifyConfig, WalletPrefs } from './notifyTypes';

export interface NotifyStorage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

export type NotifyTargetState = 'none' | 'active' | 'invalid' | 'needs_attention';

export interface NotifyDeviceState {
  /** The user's switch for this browser (opt-in only; F7: false means never subscribe, never PUT webpush). */
  browserEnabled: boolean;
  /** When the last successful PUT /device was sent, for `reassertAfterMs`. */
  lastPutAt: number | null;
  /** Fingerprint of what the last successful PUT carried (target, appVersion, locale, osPermission). */
  lastPutFingerprint: string | null;
  /** serverTime − localNow from the last response (§3.6). */
  clockOffsetMs: number;
  /** What GET /device last said, or 'needs_attention' after a repeated 409 target_invalid. */
  targetStatus: NotifyTargetState;
  endpoint: string | null;
  vapidKid: string | null;
  /** 426: stop calling until the extension is updated. */
  protocolUnsupported: boolean;
  /** Why push is unavailable on this browser (B9 hint), or null. */
  unavailable: 'subscribe_failed' | 'endpoint_not_allowed' | 'server_disabled' | null;
  /**
   * GeroVault invitations on this device, apart from the browser switch: 'ready' once gero-sync holds
   * this device's invite key, 'failed' when the last attempt did not get it there. Absent until a vault
   * screen first needed it; from then on every re-assertion keeps the key there, alerts on or off.
   */
  vaultDevice?: 'ready' | 'failed';
}

export interface NotifyWalletState {
  walletTag: string;
  eventKey: string;
  network: string;
  stakeAddress: string;
  /** The credential set last sent, so a lost link can be restored without the wallet being logged in (G4). */
  paymentCreds: string[];
  credsHash: string;
  /** null until the server accepted the link. */
  registeredAt: number | null;
  prefs: WalletPrefs | null;
  servedCategories: string[];
  /** The cached proof was missing or rejected: restore on the next opt-in. */
  needsProof: boolean;
  /**
   * Alerts for this wallet on this device. Absent on every link made before vault invitations: those
   * are alert links. False on a link kept only so cosigners can invite the wallet by address: it is
   * muted on this device, so it never alerts.
   */
  alerts?: boolean;
  /** The user let cosigners invite this wallet by address: its link stays when its alerts go off. */
  findable?: boolean;
}

export interface PendingDelete {
  kind: 'wallet' | 'device';
  walletTag?: string;
  enqueuedAt: number;
}

export interface NotifyRetryState {
  dueAt: number;
  attempt: number;
  reason: string;
}

export interface NotifyConfigCache {
  config: NotifyConfig;
  fetchedAt: number;
}

/** A click on a notification about a wallet other than the open one (B4): confirmed after unlock. */
export interface NotifyPendingOpen {
  walletId: number;
  d: string;
  x?: Record<string, unknown>;
  at: number;
}

/** One entry of the in-app notification centre (the bell): what the worker rendered for a push (B-M3). */
export interface NotifyInboxItem {
  /** The event id (`e`): one row per event, a repeat replaces it. */
  e: string;
  t: string;
  c: string;
  d: string;
  x?: Record<string, unknown>;
  walletId: number | null;
  walletName: string | null;
  title: string;
  body: string;
  /** The push timestamp (`ts`), or the arrival time for a generic entry. */
  ts: number;
  readAt: number | null;
  /** Sticky in the "Needs you" section (security and sign requests). */
  needsYou: boolean;
  /** The assets of a receipt (`lovelace` or policy id + asset name hex), for the row's icon. */
  assets?: Array<{ unit?: string; label: string }>;
}

export const INBOX_MAX = 50;
/** The bell rows of vault requests: a `vault_proposal` push, and this device's own reminder (GV-30). */
const VAULT_PROPOSAL_ROW = VAULT_PROPOSAL_PUSH_TYPE;
const VAULT_REMINDER_ROW = VAULT_REMINDER_TYPE;
export const SEEN_MAX = 200;
export const SEEN_TTL_MS = 48 * 3_600_000;

export const DEFAULT_DEVICE_STATE: NotifyDeviceState = {
  browserEnabled: false,
  lastPutAt: null,
  lastPutFingerprint: null,
  clockOffsetMs: 0,
  targetStatus: 'none',
  endpoint: null,
  vapidKid: null,
  protocolUnsupported: false,
  unavailable: null,
};

const KEYS = {
  device: 'notifyDevice',
  wallets: 'notifyWallets',
  pendingDeletes: 'notifyPendingDeletes',
  configCache: 'notifyConfigCache',
  retry: 'notifyRetry',
  seen: 'notifySeen',
  pendingOpen: 'notifyPendingOpen',
  inbox: 'notifyInbox',
  intro: NOTIFY_INTRO_KEY,
} as const;


const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export interface NotifyStore {
  getDevice(): Promise<NotifyDeviceState>;
  updateDevice(patch: Partial<NotifyDeviceState>): Promise<NotifyDeviceState>;
  getWallets(): Promise<Record<string, NotifyWalletState>>;
  getWallet(walletId: number | string): Promise<NotifyWalletState | null>;
  setWallet(walletId: number | string, state: NotifyWalletState): Promise<void>;
  removeWallet(walletId: number | string): Promise<void>;
  getPendingDeletes(): Promise<PendingDelete[]>;
  /** Takes these entries (as read, sent or dropped) off the queue, keeping any queued since. */
  removePendingDeletes(done: PendingDelete[]): Promise<void>;
  enqueueDelete(item: PendingDelete): Promise<void>;
  getConfigCache(): Promise<NotifyConfigCache | null>;
  setConfigCache(cache: NotifyConfigCache | null): Promise<void>;
  getRetry(): Promise<NotifyRetryState | null>;
  setRetry(retry: NotifyRetryState | null): Promise<void>;
  /** §6.7 rule 6: remember `e` (200 entries, 48 h); returns true when it was already seen. */
  markSeen(e: string, now: number): Promise<boolean>;
  getPendingOpen(): Promise<NotifyPendingOpen | null>;
  setPendingOpen(open: NotifyPendingOpen | null): Promise<void>;
  /** Newest first, at most INBOX_MAX; a repeated `e` replaces its row (unread again). */
  getInbox(): Promise<NotifyInboxItem[]>;
  addInbox(item: NotifyInboxItem): Promise<void>;
  /** Mark one row (`e`) or every row (null) read. */
  markInboxRead(e: string | null, now: number): Promise<void>;
  /** Moves these rows out of "Needs you": what they asked for was answered. */
  settleInbox(es: readonly string[]): Promise<void>;
  clearInbox(): Promise<void>;
  /**
   * Vault request rows (GV-30) whose request no longer asks anything of this owner leave "Needs
   * you": a push row moves to Activity, a reminder row goes (also once its request asks for a send
   * rather than this owner's signature). A request keeps one "Needs you" row, its newest, with what
   * it asks now in `x.need`. `open` names the requests that still
   * do (`vaultId:proposalId` -> `sign` | `submit`), read under the inbox's own lock so a row added
   * meanwhile is never judged on an older answer; null (could not be read) changes nothing.
   */
  settleVaultRows(open: () => Promise<ReadonlyMap<string, string> | null>): Promise<void>;
  /** The offer to turn notifications on (notifyIntro.ts): a complete state, never missing a field. */
  getIntro(): Promise<NotifyIntroState>;
  /** Merge: `offered` entries are added to, never replaced. */
  updateIntro(patch: Partial<NotifyIntroState>): Promise<NotifyIntroState>;
}

export function createNotifyStore(storage: NotifyStorage = privateNotifyStorage, log: (m: string, e?: unknown) => void = () => undefined): NotifyStore {
  async function read<T>(key: string, fallback: T, valid: (v: unknown) => v is T): Promise<T> {
    try {
      const v = await storage.get(key);
      return valid(v) ? v : fallback;
    } catch (e) {
      log(`notifyStore read ${key} failed`, e);
      return fallback;
    }
  }
  async function write(key: string, value: unknown): Promise<void> {
    try {
      if (value === null || value === undefined) await storage.remove(key);
      else await storage.set(key, value);
    } catch (e) {
      log(`notifyStore write ${key} failed`, e);
    }
  }
  // Every change to a key is read-modify-write, and the worker runs push handlers concurrently
  // (one per push event): two of them reading the same old value lose one write (B-M3: a push
  // burst dropped bell rows). So the changes to one key run one after another. The tail swallows
  // the result, so a failed change never blocks the next one.
  const tails = new Map<string, Promise<unknown>>();
  function serial<T>(key: string, change: () => Promise<T>): Promise<T> {
    const run = (tails.get(key) ?? Promise.resolve()).then(change);
    const tail = run.catch(() => undefined);
    tails.set(key, tail);
    void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
    return run;
  }
  const isDevice = (v: unknown): v is Partial<NotifyDeviceState> => isObject(v);
  const isWallets = (v: unknown): v is Record<string, NotifyWalletState> => isObject(v);
  const isQueue = (v: unknown): v is PendingDelete[] => Array.isArray(v);
  const isConfigCache = (v: unknown): v is NotifyConfigCache => isObject(v) && isObject(v['config']) && typeof v['fetchedAt'] === 'number';
  const isRetry = (v: unknown): v is NotifyRetryState => isObject(v) && typeof v['dueAt'] === 'number' && typeof v['attempt'] === 'number';

  const getDevice = async (): Promise<NotifyDeviceState> => ({ ...DEFAULT_DEVICE_STATE, ...(await read(KEYS.device, {}, isDevice)) });
  const getWallets = () => read(KEYS.wallets, {} as Record<string, NotifyWalletState>, isWallets);
  const getPendingDeletes = () => read(KEYS.pendingDeletes, [] as PendingDelete[], isQueue);
  const isInbox = (v: unknown): v is NotifyInboxItem[] => Array.isArray(v) && v.every((i) => isObject(i) && typeof i['e'] === 'string' && typeof i['title'] === 'string' && typeof i['ts'] === 'number');
  const getInbox = () => read(KEYS.inbox, [] as NotifyInboxItem[], isInbox);

  return {
    getDevice,
    updateDevice: (patch) => serial(KEYS.device, async () => {
      const next = { ...(await getDevice()), ...patch };
      await write(KEYS.device, next);
      return next;
    }),
    getWallets,
    async getWallet(walletId) { return (await getWallets())[String(walletId)] ?? null; },
    setWallet: (walletId, state) => serial(KEYS.wallets, async () => { await write(KEYS.wallets, { ...(await getWallets()), [String(walletId)]: state }); }),
    removeWallet: (walletId) => serial(KEYS.wallets, async () => {
      const all = await getWallets();
      delete all[String(walletId)];
      await write(KEYS.wallets, all);
    }),
    getPendingDeletes,
    removePendingDeletes: (done) => serial(KEYS.pendingDeletes, async () => {
      const same = (a: PendingDelete, b: PendingDelete) => a.kind === b.kind && a.walletTag === b.walletTag && a.enqueuedAt === b.enqueuedAt;
      const queue = await getPendingDeletes();
      const rest = queue.filter((q) => !done.some((d) => same(q, d)));
      if (rest.length !== queue.length) await write(KEYS.pendingDeletes, rest);
    }),
    enqueueDelete: (item) => serial(KEYS.pendingDeletes, async () => {
      const queue = await getPendingDeletes();
      const same = queue.some((q) => q.kind === item.kind && q.walletTag === item.walletTag);
      if (!same) await write(KEYS.pendingDeletes, [...queue, item]);
    }),
    getConfigCache: () => read(KEYS.configCache, null as NotifyConfigCache | null, (v): v is NotifyConfigCache | null => v === null || isConfigCache(v)),
    setConfigCache: (cache) => write(KEYS.configCache, cache),
    getRetry: () => read(KEYS.retry, null as NotifyRetryState | null, (v): v is NotifyRetryState | null => v === null || isRetry(v)),
    setRetry: (retry) => write(KEYS.retry, retry),
    markSeen: (e, now) => serial(KEYS.seen, async () => {
      const seen = (await read(KEYS.seen, [] as Array<{ e: string; at: number }>, (v): v is Array<{ e: string; at: number }> => Array.isArray(v)))
        .filter((s) => isObject(s) && typeof s.e === 'string' && typeof s.at === 'number' && now - s.at < SEEN_TTL_MS);
      const already = seen.some((s) => s.e === e);
      const next = [...seen.filter((s) => s.e !== e), { e, at: now }].slice(-SEEN_MAX);
      await write(KEYS.seen, next);
      return already;
    }),
    getPendingOpen: () => read(KEYS.pendingOpen, null as NotifyPendingOpen | null, (v): v is NotifyPendingOpen | null => v === null || (isObject(v) && typeof v['walletId'] === 'number' && typeof v['d'] === 'string')),
    setPendingOpen: (open) => write(KEYS.pendingOpen, open),
    getInbox,
    addInbox: (item) => serial(KEYS.inbox, async () => {
      const rest = (await getInbox()).filter((i) => i.e !== item.e);
      await write(KEYS.inbox, [item, ...rest].slice(0, INBOX_MAX));
    }),
    markInboxRead: (e, now) => serial(KEYS.inbox, async () => {
      const all = await getInbox();
      if (!all.some((i) => (e === null || i.e === e) && i.readAt === null)) return;
      await write(KEYS.inbox, all.map((i) => ((e === null || i.e === e) && i.readAt === null ? { ...i, readAt: now } : i)));
    }),
    settleInbox: (es) => serial(KEYS.inbox, async () => {
      const settled = new Set(es);
      const all = await getInbox();
      if (!all.some((i) => i.needsYou && settled.has(i.e))) return;
      await write(KEYS.inbox, all.map((i) => (i.needsYou && settled.has(i.e) ? { ...i, needsYou: false } : i)));
    }),
    clearInbox: () => serial(KEYS.inbox, () => write(KEYS.inbox, null)),
    settleVaultRows: (open) => serial(KEYS.inbox, async () => {
      const all = await getInbox();
      const request = (i: NotifyInboxItem): string | null => {
        const vaultId = i.x?.['vaultId'];
        const proposalId = i.x?.['proposalId'];
        return i.d === 'vault' && (i.t === VAULT_PROPOSAL_ROW || i.t === VAULT_REMINDER_ROW) && typeof vaultId === 'string' && typeof proposalId === 'string' ? `${vaultId}:${proposalId}` : null;
      };
      if (!all.some((i) => i.needsYou && request(i) !== null)) return;
      const still = await open();
      if (!still) return;
      // A reminder asks for a signature only: once the request asks for none, it goes.
      const asks = (i: NotifyInboxItem, key: string): boolean => {
        const need = still.get(key);
        return need !== undefined && (i.t !== VAULT_REMINDER_ROW || need === 'sign');
      };
      // One "Needs you" row per request: the newest that still asks (a reminder, or a push after it).
      const newest = new Map<string, NotifyInboxItem>();
      for (const i of all) {
        const key = request(i);
        if (!i.needsYou || key === null || !asks(i, key)) continue;
        const held = newest.get(key);
        if (!held || i.ts > held.ts) newest.set(key, i);
      }
      let changed = false;
      const next: NotifyInboxItem[] = [];
      for (const i of all) {
        const key = request(i);
        if (!i.needsYou || key === null) { next.push(i); continue; }
        const need = still.get(key);
        const keep = newest.get(key) === i;
        if (keep) {
          // The same request, asking something else now (enough signatures: send it), or a row stored before `need`.
          if (i.x?.['need'] !== need) { next.push({ ...i, x: { ...i.x, need } }); changed = true; } else next.push(i);
          continue;
        }
        changed = true;
        if (i.t === VAULT_REMINDER_ROW) continue;
        const { need: _need, ...x } = i.x ?? {};
        next.push({ ...i, needsYou: false, x });
      }
      if (changed) await write(KEYS.inbox, next);
    }),
    getIntro: async () => readIntroState(await read(KEYS.intro, undefined as unknown, (v): v is unknown => true)),
    updateIntro: (patch) => serial(KEYS.intro, async () => {
      const current = readIntroState(await read(KEYS.intro, undefined as unknown, (v): v is unknown => true));
      const next: NotifyIntroState = { ...current, ...patch, offered: { ...current.offered, ...(patch.offered ?? {}) } };
      await write(KEYS.intro, next);
      return next;
    }),
  };
}

/** In-memory storage for tests. */
export function memoryNotifyStorage(seed: Record<string, unknown> = {}): NotifyStorage & { dump(): Record<string, unknown> } {
  const store: Record<string, unknown> = { ...seed };
  return {
    get: async (k) => store[k],
    set: async (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); },
    remove: async (k) => { delete store[k]; },
    dump: () => store,
  };
}
