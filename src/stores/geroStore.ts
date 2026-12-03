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
import storeMessaging from '@/services/storeMessaging.service';
import backgroundStoreMessaging from '@/chrome/storeMessagingBg';
import { redactWalletRecords, stripWalletSecretsFromAll } from '@/utils/storageRedaction';
import { getPrivate, setPrivate } from '@/utils/privateStore';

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
 * A page's first state, before the port delivers: the small fields from
 * chrome.storage.local, and the wallet list from the private copy. Only a profile this
 * release's worker has not written yet falls back to the chrome.storage wallet list.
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
  const wallets = (await ownWallets) ?? stored?.['wallets'];
  if (wallets && typeof wallets === 'object' && !delivered.has('wallets')) state['wallets'] = wallets;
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

/** JSON of the wallet list as last handed to the private store, to skip an identical write. */
let lastOwnWalletsJson: string | null = null;

/** Keep the private copy of the wallet list (OWN_WALLETS_KEY) in step with the store. */
function persistOwnWallets(): void {
  let json: string;
  try {
    json = JSON.stringify(stripWalletSecretsFromAll(geroStore.wallets), serializeValue);
  } catch (error) {
    console.error('Failed to serialize the wallet list for the private store:', error);
    return;
  }
  if (json === lastOwnWalletsJson) return;
  const previous = lastOwnWalletsJson;
  lastOwnWalletsJson = json;
  setPrivate(OWN_WALLETS_KEY, JSON.parse(json)).catch((error: unknown) => {
    // The next change writes it again. Until then a page falls back to the port.
    if (lastOwnWalletsJson === json) lastOwnWalletsJson = previous;
    console.error('Failed to persist the wallet list to the private store:', error);
  });
}

/**
 * Write the store to both places a page reads at start. `changed` names the fields
 * of the update, for the error message only.
 *
 * CRITICAL: uses the current in-memory store as the base to avoid race conditions.
 * DO NOT use chrome.storage.local.get() here: it races the liveQuery.
 */
function persistNow(changed: string[]): void {
  try {
    chrome.storage.local.set({
      [STORE_NAME]: JSON.parse(JSON.stringify(persistedState(), serializeValue))
    });
  } catch (error) {
    console.error('Failed to persist gero store to storage:', changed, error);
  }
  persistOwnWallets();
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
      persistNow(Object.keys(updates));
    } else {
      // Debounced storage write to reduce I/O operations during rapid updates
      // This batches multiple updates together while maintaining data consistency
      if (storageWriteTimeout) {
        clearTimeout(storageWriteTimeout);
      }

      storageWriteTimeout = setTimeout(() => {
        persistNow(Object.keys(updates));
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
