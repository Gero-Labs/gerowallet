import { reactive } from 'vue';
import {
  deleteWallet,
  createNewWallet,
  createNewHardwareWallet,
  createAccountWallet,
  DuplicateWalletError,
  getAllWallets,
  setWalletName as dbSetWalletName,
  setWalletIcon as dbSetWalletIcon,
  updatePrivateKeyAndMnemonic as dbUpdatePrivateKeyAndMnemonic
} from '@/db/gero-db';
import { ERROR, Wallet, WalletType } from '@/models/types';
import networks, { NetworkInfo } from '@/utils/networks';
import { prepareSpendingPasswordRotation } from '@/shared/utils/passwordRotation';
import { childAccounts } from '@/shared/utils/walletAccount';
import { getContextType } from '@/utils/storageSync';
import {
  APPEARANCE_MIRROR_KEY,
  applyTheme,
  currentTheme,
  type AppearanceMode,
  type ResolvedTheme,
} from '@/shared/appearance/appearance';
import storeMessaging from '@/services/storeMessaging.service';
import backgroundStoreMessaging from '@/chrome/storeMessagingBg';
import { redactWalletRecords, stripWalletSecretsFromAll } from '@/utils/storageRedaction';
import { getPrivate, setPrivate } from '@/utils/privateStore';

function readMirrorRaw(): string | null {
  try {
    return localStorage.getItem(APPEARANCE_MIRROR_KEY);
  } catch {
    return null;
  }
}

// Puts the mirror back exactly as it was (removed if it had no entry), so the
// next boot shows what the user saw before the failed attempt.
function restoreMirrorRaw(raw: string | null): void {
  try {
    if (raw === null) localStorage.removeItem(APPEARANCE_MIRROR_KEY);
    else localStorage.setItem(APPEARANCE_MIRROR_KEY, raw);
  } catch {
    // The mirror only speeds up first paint.
  }
}

// setAppearance bookkeeping: the newest call's number, and the saved state a
// failing newest call goes back to (null while no save is in flight).
/** A hung gero-db write (for example a blocked open) must not stall later saves. */
const APPEARANCE_WRITE_TIMEOUT_MS = 10_000;
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Appearance save timed out')), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}
let appearanceGeneration = 0;
let appearanceWrites: Promise<void> = Promise.resolve();
let appearanceSaved: { appearance: AppearanceMode | undefined; shown: ResolvedTheme | undefined; mirror: string | null } | null = null;

export interface GeroStore {
  wallets: Record<number, Wallet>;
  network: NetworkInfo;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- config is a dynamic settings bag: ~20 varied fields (hideBalances, currency, txAutoSubmit, spend caps, …) are read/written across the app; a strict type would break many consumers
  config: any;
}

export const geroStore: GeroStore =  reactive<GeroStore>({
  wallets: {},
  network: networks[0],
  config: {
    welcomeDone: true,
    locale: 'us'  // Global locale preference (persists across login/logout)
  },
});

const STORE_NAME = 'geroStore';
const context = getContextType();

/**
 * The wallet list in the extension's private IndexedDB (privateStore.ts): the records
 * without their secrets, account keys included. A page paints its wallet list from it
 * until the port delivers the full records. The chrome.storage.local copy carries no
 * account key (see persistedState), and a content script can rewrite it.
 */
const OWN_WALLETS_KEY = 'store:geroStore.wallets';

/** The chrome.storage.local record, or null when there is none or it cannot be read. */
function readStoredRecord(): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get(STORE_NAME, (result) => {
        const stored: unknown = chrome.runtime?.lastError ? null : result?.[STORE_NAME];
        resolve(stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : null);
      });
    } catch {
      resolve(null);
    }
  });
}

/** The private copy of the wallet list, or null when there is none or it cannot be read. */
async function readOwnWallets(): Promise<Record<number, Wallet> | null> {
  try {
    const own = await getPrivate<unknown>(OWN_WALLETS_KEY);
    return own && typeof own === 'object' && !Array.isArray(own) ? (own as Record<number, Wallet>) : null;
  } catch {
    // Report the operation only, never stored wallet contents.
    console.warn('Could not read the wallet list from the private store');
    return null;
  }
}

/**
 * How long a page's first state waits for the private copy of the wallet list. Well
 * under the page's own startup deadline: an IndexedDB that does not answer must not
 * leave the page to mount with no wallets while the chrome.storage list is in hand.
 */
export const OWN_WALLETS_READ_TIMEOUT_MS = 1000;

/**
 * A page's first state, before the port delivers: the small fields from
 * chrome.storage.local, and the wallet list from the private copy. A profile this
 * release's worker has not written yet, or a private store that cannot be read or
 * does not answer in time, falls back to the chrome.storage wallet list: no account
 * keys, and until the private copy or the port delivers.
 * `delivered` are the fields the port has already delivered, which are fresher.
 */
async function hydrateFromStorage(delivered: ReadonlySet<string>): Promise<void> {
  const state = geroStore as unknown as Record<string, unknown>;
  // Both reads start now; the small fields do not wait for IndexedDB.
  const ownWallets = readOwnWallets();
  const stored = await readStoredRecord();
  if (stored) {
    Object.keys(stored).forEach((key) => {
      if (key !== 'wallets' && key in geroStore && !delivered.has(key)) state[key] = stored[key];
    });
  }
  const useWallets = (wallets: unknown) => {
    if (wallets && typeof wallets === 'object' && !delivered.has('wallets')) state['wallets'] = wallets;
  };
  const late = Symbol('late');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const own = await Promise.race([
    ownWallets,
    new Promise<typeof late>((resolve) => { timer = setTimeout(() => resolve(late), OWN_WALLETS_READ_TIMEOUT_MS); }),
  ]);
  clearTimeout(timer);
  if (own !== late) {
    useWallets(own ?? stored?.['wallets']);
    return;
  }
  useWallets(stored?.['wallets']);
  // Fresher than the fallback whenever it does answer; what the port delivered still wins.
  void ownWallets.then((answered) => {
    if (answered) useWallets(answered);
  });
}

let hydration: Promise<void> | null = null;

// Initialize messaging based on context
// IMPORTANT: Only browser context subscribes to background updates
// Background context directly updates local store via broadcastFromBackground()
if (context === 'browser') {
  // Fields the port has delivered. Both stored copies are older, and their wallets
  // carry no secrets (see persistedState), so they must never overwrite them.
  const deliveredFields = new Set<string>();

  // Browser context: Subscribe to updates from background
  storeMessaging.subscribe(STORE_NAME, (updates: Partial<GeroStore>) => {

    // Apply updates to the observable state
    Object.keys(updates).forEach(key => {
      if (key in geroStore) {
        deliveredFields.add(key);
        geroStore[key] = updates[key as keyof GeroStore];
      }
    });
  });

  // Initial hydration from the persisted copies (fallback for initial state)
  hydration = hydrateFromStorage(deliveredFields);
}

/**
 * Resolves once a page's store holds what was persisted (hydrateFromStorage). The page
 * entry points wait for it before they mount; the port can deliver fresher values at
 * any time. Resolves at once in the worker, whose store is filled from gero-db.
 */
export function hydrateGeroStore(): Promise<void> {
  return hydration ?? Promise.resolve();
}

// Serializer function for complex data types (used with JSON.stringify replacer)
function serializeValue(_key: string, value: unknown): unknown {
  if (value instanceof Map) {
    return Array.from(value.entries()).reduce((obj, [k, v]) => {
      obj[String(k)] = v;
      return obj;
    }, {} as Record<string, unknown>);
  } else if (typeof value === 'bigint') {
    return value.toString();
  } else {
    return value;
  }
}

// Debounced storage write to reduce I/O operations during rapid updates
let storageWriteTimeout: ReturnType<typeof setTimeout> | null = null;

// The worker's store starts from the defaults above and is filled from gero-db by
// geroLoader's liveQueries: config first, wallets a few ms later. Persisting
// `{ ...geroStore }` before the wallets land writes `wallets: {}` over the saved
// list, and a page that hydrates from chrome.storage in that window shows no
// wallets. So the worker holds its storage writes until setWallets() has run
// once; broadcasts to open pages still go out immediately.
let walletsHydrated = false;
let resolveWalletsHydrated: () => void = () => {};
const walletsHydratedPromise = new Promise<void>((resolve) => { resolveWalletsHydrated = resolve; });

/** Resolves once the worker's wallet list has been read from gero-db (the first setWallets()). */
export function walletsLoaded(): Promise<void> {
  return walletsHydratedPromise;
}

/**
 * What the worker writes to chrome.storage.local. Every content script can read that
 * area, so the wallet records go without their encrypted keys, recovery phrases and
 * PassKey/MPC blobs, and without their account keys (storageRedaction.ts). The
 * extension's pages get the full records over the store-sync port: the snapshot
 * below, then every broadcast. Until then they paint from the private copy.
 */
function persistedState(): GeroStore {
  return { ...geroStore, wallets: redactWalletRecords(geroStore.wallets) };
}

/** JSON of the wallet list the private store holds, to skip an identical write. */
let lastOwnWalletsJson: string | null = null;
/** Back-off of the next retry of a failed private write: 1 s doubling to 30 s, as in StorePersister. */
const OWN_WALLETS_RETRY_MIN_MS = 1000;
const OWN_WALLETS_RETRY_MAX_MS = 30000;
/**
 * How long the chrome.storage record waits for the private write. A hung IndexedDB must
 * not hold it back for good: it replaces a record an older release wrote with secrets
 * in it, and it carries the locale.
 */
export const OWN_WALLETS_WRITE_TIMEOUT_MS = 5000;
let ownWalletsRetryMs = 0;
let ownWalletsRetry: ReturnType<typeof setTimeout> | null = null;
/** A private write that timed out and has not settled yet: no other is started meanwhile. */
let unsettledOwnWrite: Promise<void> | null = null;
/** The writes below, one at a time and in order. */
let persistQueue: Promise<void> = Promise.resolve();

function enqueuePersist(task: () => Promise<void>): Promise<void> {
  // A task that throws must not stop every later write.
  persistQueue = persistQueue.then(task).catch((error: unknown) => {
    console.error('Failed to persist gero store:', error);
  });
  return persistQueue;
}

function scheduleOwnWalletsRetry(): void {
  ownWalletsRetryMs = Math.min(Math.max(ownWalletsRetryMs * 2, OWN_WALLETS_RETRY_MIN_MS), OWN_WALLETS_RETRY_MAX_MS);
  if (ownWalletsRetry) clearTimeout(ownWalletsRetry);
  ownWalletsRetry = setTimeout(() => {
    ownWalletsRetry = null;
    void enqueuePersist(persistOwnWallets);
  }, ownWalletsRetryMs);
}

/**
 * Bring the private copy of the wallet list (OWN_WALLETS_KEY) in step with the store.
 * Never rejects. A failed write is tried again, from the store as it is by then, after
 * a back-off: a page prefers this copy over the chrome.storage list, so a stale one (a
 * removed wallet still listed) must not wait for the next change to the store. A write
 * that has not settled after OWN_WALLETS_WRITE_TIMEOUT_MS is left to finish: no other is
 * started until it does, and then the list is written again as the store holds it.
 */
async function persistOwnWallets(): Promise<void> {
  if (unsettledOwnWrite) return;
  let json: string;
  try {
    json = JSON.stringify(stripWalletSecretsFromAll(geroStore.wallets), serializeValue);
  } catch (error) {
    console.error('Failed to serialize the wallet list for the private store:', error);
    return;
  }
  if (json === lastOwnWalletsJson) return;
  const write = setPrivate(OWN_WALLETS_KEY, JSON.parse(json));
  let timer!: ReturnType<typeof setTimeout>;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), OWN_WALLETS_WRITE_TIMEOUT_MS);
  });
  try {
    if (await Promise.race([write.then(() => 'written' as const), timedOut]) === 'timeout') {
      console.error('The private store did not answer; the wallet list is written again once it does');
      const pending: Promise<void> = write.then(() => undefined, () => undefined).then(() => {
        if (unsettledOwnWrite === pending) unsettledOwnWrite = null;
        // The list it wrote may be older than the store's by now.
        void enqueuePersist(async () => {
          lastOwnWalletsJson = null;
          await persistOwnWallets();
        });
      });
      unsettledOwnWrite = pending;
      return;
    }
    lastOwnWalletsJson = json;
    ownWalletsRetryMs = 0;
  } catch (error) {
    console.error('Failed to persist the wallet list to the private store:', error);
    scheduleOwnWalletsRetry();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Write the store to both places a page reads at start: the private copy of the wallet
 * list first, then the chrome.storage.local record. That is the order of
 * StorePersister.write(): the record goes without the account keys, so the copy that
 * holds them must be in place before it. The record is written whatever became of the
 * private write, failed or timed out (the locale and the rest of config must persist).
 * `changed` names the fields of the update, for the error message only.
 *
 * CRITICAL: uses the current in-memory store as the base to avoid race conditions.
 * DO NOT use chrome.storage.local.get() here: it races the liveQuery.
 */
function persistNow(changed: string[]): Promise<void> {
  return enqueuePersist(async () => {
    await persistOwnWallets();
    try {
      await chrome.storage.local.set({
        [STORE_NAME]: JSON.parse(JSON.stringify(persistedState(), serializeValue))
      });
    } catch (error) {
      console.error('Failed to persist gero store to storage:', changed, error);
    }
  });
}

if (context === 'background') {
  backgroundStoreMessaging.registerSnapshot(
    STORE_NAME,
    () => JSON.parse(JSON.stringify(geroStore, serializeValue)),
    walletsHydratedPromise,
  );
}

/**
 * Broadcast updates from background context
 *
 * CRITICAL: Uses in-memory state (geroStore) as the base for Chrome storage writes
 * instead of reading from chrome.storage.local.get() to prevent race conditions.
 * The previous async read pattern caused locale to alternate between values
 * because the liveQuery and storage writes were racing.
 *
 * @param updates - Partial GeroStore updates to broadcast
 * @param immediate - If true, write to chrome.storage immediately (no debounce)
 */
function broadcastFromBackground(updates: Partial<GeroStore>, immediate = false) {
  if (context === 'background') {
    // Serialize data for broadcasting
    const serializedUpdates = JSON.parse(JSON.stringify(updates, serializeValue));

    // Broadcast to all connected browser contexts (immediate)
    backgroundStoreMessaging.broadcastUpdate(STORE_NAME, serializedUpdates);

    // Not hydrated yet: setWallets() persists everything on its first run.
    if (!walletsHydrated) return;

    // For critical state changes (e.g., locale), write immediately to storage
    // so browser context gets correct state on hydration
    if (immediate || (updates.config && 'locale' in updates.config)) {
      if (storageWriteTimeout) {
        clearTimeout(storageWriteTimeout);
        storageWriteTimeout = null;
      }
      void persistNow(Object.keys(updates));
    } else {
      // Debounced storage write to reduce I/O operations during rapid updates
      // This batches multiple updates together while maintaining data consistency
      if (storageWriteTimeout) {
        clearTimeout(storageWriteTimeout);
      }

      storageWriteTimeout = setTimeout(() => {
        void persistNow(Object.keys(updates));
      }, 300); // 300ms debounce - balances performance with data safety
    }
  }
}

export default {
  setWallets(wallets: Record<number, Wallet>) {
    geroStore.wallets = wallets;
    // The first call is the worker's hydration from gero-db: persist right away,
    // including any config (locale) that arrived before it.
    // That first write also replaces a record an older release wrote with the secrets in.
    const firstHydration = !walletsHydrated;
    walletsHydrated = true;
    resolveWalletsHydrated();
    broadcastFromBackground({ wallets }, firstHydration);
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- config is the dynamic settings bag (see GeroStore.config)
  setConfig(config: any) {
    // CRITICAL: Trust the incoming locale from database if it exists
    // The database is the source of truth after setLocale() saves to it
    const currentLocale = geroStore.config?.locale;
    const incomingLocale = config.locale;

    // Determine final locale value
    let finalLocale: string;
    if (incomingLocale) {
      // Trust the database locale (it's the result of a recent setLocale call)
      finalLocale = incomingLocale;
    } else if (currentLocale) {
      // No incoming locale, preserve current in-memory value
      finalLocale = currentLocale;
    } else {
      // No locale anywhere, use default
      finalLocale = 'us';
    }

    // CRITICAL: Check if anything actually changed to prevent unnecessary reactive updates
    // This helps break potential circular loops from liveQuery -> setConfig -> broadcast -> liveQuery
    let hasChanges = false;

    // Check non-locale keys for changes
    Object.keys(config).forEach(key => {
      // openMiniGeroOnClick is stored under its own chrome.storage key (not in geroStore),
      // so skip it here to avoid accidental overwrite if it somehow ends up in a persisted config snapshot.
      if (key !== 'locale' && key !== 'openMiniGeroOnClick' && geroStore.config[key] !== config[key]) {
        geroStore.config[key] = config[key];
        hasChanges = true;
      }
    });

    // Check locale for changes
    if (geroStore.config.locale !== finalLocale) {
      geroStore.config.locale = finalLocale;
      hasChanges = true;

      // CRITICAL: Also update i18n.locale when locale changes
      // This ensures UI updates when database liveQuery loads locale on startup
      (async () => {
        const { updateI18nLocale } = await import('@/plugins/i18n');
        await updateI18nLocale(finalLocale);
      })();
    }

    // Only broadcast if something actually changed
    if (hasChanges) {
      broadcastFromBackground({ config: geroStore.config });
    }
  },
  async setLocale(locale: string) {
    // CRITICAL: Skip if locale hasn't actually changed to prevent loops
    if (geroStore.config.locale === locale) {
      return;
    }

    // Capture previous locale for error recovery
    const previousLocale = geroStore.config.locale;

    // Update in-memory state first
    geroStore.config.locale = locale;

    // CRITICAL: Use immediate flag for locale changes to prevent race conditions
    // This ensures browser context hydrates the correct state on initialization
    broadcastFromBackground({ config: geroStore.config }, true);

    // Update i18n.locale directly to ensure UI updates immediately
    const { updateI18nLocale } = await import('@/plugins/i18n');
    await updateI18nLocale(locale);

    // Save to gero-db to persist the change
    // The liveQuery will fire but setConfig() will detect no change and skip broadcasting
    try {
      const { setConfiguration } = await import('@/db/gero-db');
      await setConfiguration('locale', locale);
    } catch (error) {
      console.error('Failed to save locale to database:', error);

      // Error recovery: Revert in-memory state if database write fails
      // This ensures consistency between memory and persisted state
      geroStore.config.locale = previousLocale;
      broadcastFromBackground({ config: geroStore.config }, true);
      await updateI18nLocale(previousLocale);
    }
  },
  /**
   * "Balances in the wallet list" (#1332). App-wide, so it is stored with the
   * language in gero-db, whose config live query hands it to every context.
   */
  async setWalletListBalances(on: boolean) {
    const previous = geroStore.config.walletListBalances;
    geroStore.config.walletListBalances = on;
    broadcastFromBackground({ config: geroStore.config }, true);
    try {
      const { setConfiguration } = await import('@/db/gero-db');
      await setConfiguration('walletListBalances', on);
    } catch (error) {
      // As setLocale does: never show a choice that wasn't saved.
      geroStore.config.walletListBalances = previous;
      broadcastFromBackground({ config: geroStore.config }, true);
      throw error;
    }
  },
  /**
   * "Share anonymous usage counts". App-wide, stored in gero-db like the language. Absent or true is
   * on; the usage gate (usageSwitch.ts) reads gero-db itself, never this in-memory copy.
   */
  async setUsageCounters(on: boolean) {
    const previous = geroStore.config.usageCounters;
    geroStore.config.usageCounters = on;
    broadcastFromBackground({ config: geroStore.config }, true);
    try {
      const { setConfiguration } = await import('@/db/gero-db');
      await setConfiguration('usageCounters', on);
    } catch (error) {
      // As setWalletListBalances does: never show a choice that wasn't saved.
      geroStore.config.usageCounters = previous;
      broadcastFromBackground({ config: geroStore.config }, true);
      throw error;
    }
  },
  /**
   * Dark / Light / Match-system appearance. App-wide, stored in gero-db like the
   * language, so every page's config live query hands it to `startAppearanceSync`.
   */
  async setAppearance(mode: AppearanceMode) {
    const generation = ++appearanceGeneration;
    // The last SAVED state, taken when no save is in flight. A save that lands
    // while a newer one is still pending moves it on, so a failing newest save
    // goes back to what gero-db really holds.
    if (!appearanceSaved) {
      // What this page shows now, so a failed save can put it back even when the
      // stored value was never set (the sync ignores `undefined`, by design).
      const hasDom = typeof document !== 'undefined';
      appearanceSaved = {
        appearance: geroStore.config.appearance,
        shown: hasDom ? currentTheme() : undefined,
        mirror: hasDom ? readMirrorRaw() : null,
      };
    }
    geroStore.config.appearance = mode;
    broadcastFromBackground({ config: geroStore.config }, true);
    // One write at a time, in the order chosen, so each outcome is known before
    // the next write starts and gero-db ends with the newest choice that saved.
    const write = appearanceWrites.then(() =>
      withTimeout(
        (async () => {
          const { setConfiguration } = await import('@/db/gero-db');
          await setConfiguration('appearance', mode);
        })(),
        APPEARANCE_WRITE_TIMEOUT_MS,
      ),
    );
    appearanceWrites = write.catch(() => undefined);
    try {
      await write;
    } catch (error) {
      // Superseded: a newer choice is on screen and settles itself. Touch nothing.
      if (generation !== appearanceGeneration) return;
      const saved = appearanceSaved;
      appearanceSaved = null;
      // Never show a choice that wasn't saved.
      geroStore.config.appearance = saved?.appearance;
      if (saved?.shown) {
        applyTheme(saved.shown);
        restoreMirrorRaw(saved.mirror);
      }
      broadcastFromBackground({ config: geroStore.config }, true);
      throw error;
    }
    if (generation === appearanceGeneration) {
      appearanceSaved = null;
    } else if (appearanceSaved) {
      // Saved, but a newer choice is still pending. Its theme and mirror follow
      // from the stored value through the appearance sync, so only the value is kept.
      appearanceSaved = { appearance: mode, shown: undefined, mirror: null };
    }
  },
  setNetwork(network: NetworkInfo) {
    geroStore.network = network;
    broadcastFromBackground({ network });
  },
  removeWallet(walletId: number) {
    if (geroStore.wallets && geroStore.wallets[walletId]) {
      delete geroStore.wallets[walletId];
      broadcastFromBackground({ wallets: geroStore.wallets });
      deleteWallet(walletId);
    }
  },
  async createNewWallet(
    name: string,
    icon: string,
    theme: string,
    mnemonic: string,
    password: string,
    chain: string,
    network: string,
    addressType?: string,
    options?: {
      usePrf?: boolean;
      credentialId?: string;
      passwordUnlockEnabled?: boolean;
      backupMnemonic?: boolean;
      prfOutput?: ArrayBuffer;
      walletId?: number;
      midnightAddresses?: { unshielded: string; shielded: string; dust: string };
      generatedMnemonic?: boolean;
    }
  ) {
    const walletId = await createNewWallet(name, icon, theme, mnemonic, password, chain, network, addressType, options);
    // Update the wallets field with the latest wallets from the database
    const updatedWallets: Record<number, Wallet> = await getAllWallets();
    geroStore.wallets = updatedWallets;
    broadcastFromBackground({ wallets: updatedWallets });
    return geroStore.wallets[walletId];
  },
  async createNewHardwareWallet(wallet: unknown) {
    const walletId = await createNewHardwareWallet(wallet);
    // Update the wallets field with the latest wallets from the database
    const updatedWallets = await getAllWallets();
    geroStore.wallets = updatedWallets;
    broadcastFromBackground({ wallets: updatedWallets });
    return geroStore.wallets[walletId];
  },

  /**
   * Add accounts of a recovery-phrase, PassKey or Google wallet under its account
   * #0 (`parentId`); see createAccountWallet. An account Gero already has (another
   * tab added it meanwhile) is skipped. Returns the records created, by index.
   */
  async addAccounts(parentId: number, accounts: Array<{ name: string; publicKey: string; accountIndex: number }>): Promise<Wallet[]> {
    const created: Wallet[] = [];
    try {
      for (const account of [...accounts].sort((a, b) => a.accountIndex - b.accountIndex)) {
        try {
          created.push(await createAccountWallet(parentId, account));
        } catch (error) {
          if (!(error instanceof DuplicateWalletError)) throw error;
        }
      }
    } finally {
      const updatedWallets = await getAllWallets();
      geroStore.wallets = updatedWallets;
      broadcastFromBackground({ wallets: updatedWallets });
    }
    return created.map((wallet) => geroStore.wallets[wallet.id] ?? wallet);
  },

  /**
   * Refresh wallets from database
   * Used after operations that modify wallets outside the store (e.g., Google wallet activation)
   */
  async refreshWallets() {
    const updatedWallets = await getAllWallets();
    geroStore.wallets = updatedWallets;
    broadcastFromBackground({ wallets: updatedWallets });
  },

  /**
   * Set wallet name
   * @param walletId - The wallet ID
   * @param name - The new wallet name
   */
  async setWalletName(walletId: number, name: string) {
    // 1) Persist the change in Dexie
    await dbSetWalletName(walletId, name);
    // 2) immediately reload local state
    const updatedWallets = await getAllWallets();
    geroStore.wallets = updatedWallets;
    broadcastFromBackground({ wallets: updatedWallets });
  },

  /**
   * Set wallet icon
   * @param walletId - The wallet ID
   * @param icon - The new wallet icon
   */
  async setWalletIcon(walletId: number, icon: string) {
    // 1) Persist the change in Dexie
    await dbSetWalletIcon(walletId, icon);
    // 2) immediately reload local state
    const updatedWallets = await getAllWallets();
    geroStore.wallets = updatedWallets;
    broadcastFromBackground({ wallets: updatedWallets });
  },

  /**
   * Update spending password for a wallet
   * @param walletId - The wallet ID
   * @param currentPassword - Current password
   * @param newPassword - New password
   */
  async updateSpendingPassword(walletId: number, currentPassword: string, newPassword: string) {
    const wallet = geroStore.wallets[walletId];
    if (!wallet) {
      throw new Error('Wallet not found');
    }

    if (wallet.type === WalletType.Normal) {
      try {
        if (!wallet.encryptedPrivateKey) throw new Error('Encrypted private key not found');
        // Decrypts with the current password (throws on a wrong one) and seals
        // every password secret under the new one; see passwordRotation.ts.
        const rotation = await prepareSpendingPasswordRotation(
          { ...wallet, encryptedPrivateKey: wallet.encryptedPrivateKey },
          currentPassword,
          newPassword,
          childAccounts(wallet, geroStore.wallets).map((account) => account.id),
        );

        // Update database
        await dbUpdatePrivateKeyAndMnemonic(walletId, rotation.encryptedPrivateKey, rotation.encryptedMnemonic);
        // 2FA data, SPO cold key and Strike key follow the new password too.
        await rotation.commitSecondary();

        // Reload local state
        const updatedWallets = await getAllWallets();
        geroStore.wallets = updatedWallets;
        broadcastFromBackground({ wallets: updatedWallets });

      } catch (e) {
        console.error('❌ Failed to update spending password:', e);
        console.error('❌ Error details:', {
          walletId,
          walletType: wallet.type,
          hasEncryptedPrivateKey: !!wallet.encryptedPrivateKey,
          hasEncryptedMnemonic: !!wallet.encryptedMnemonic,
          errorMessage: e instanceof Error ? e.message : String(e)
        });
        throw ERROR.wrongPassword;
      }
    }
  },

  state: geroStore,

  // Utility method to get current state snapshot
  getSnapshot(): GeroStore {
    return { ...geroStore };
  },

  // Utility method to reset state
  reset() {
    const resetState: GeroStore = {
      wallets: {},
      network: networks[0],
      config: {
        welcomeDone: true,
        locale: geroStore.config?.locale || 'us'  // Preserve locale during reset
      }
    };

    Object.assign(geroStore, resetState);
    broadcastFromBackground(resetState);
  },

  // Utility method to check if user has completed welcome
  isWelcomeDone(): boolean {
    return geroStore.config?.welcomeDone || false;
  },

  // Utility method to get current network
  getCurrentNetwork(): NetworkInfo {
    return geroStore.network;
  },

  // Utility method to get all wallets
  getAllWallets(): Record<number, Wallet> {
    return geroStore.wallets;
  },

  // Utility method to get wallet by ID
  getWallet(walletId: number): Wallet {
    return geroStore.wallets?.[walletId];
  },

  // Utility method to check if wallet exists
  hasWallet(walletId: number): boolean {
    return geroStore.wallets && walletId in geroStore.wallets;
  },

  // Utility method to get current locale
  getLocale(): string {
    return geroStore.config?.locale || 'us';
  }
}
