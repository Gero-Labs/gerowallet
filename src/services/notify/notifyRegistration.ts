// Push notifications — subscription, registration and re-assertion (background).
//
// Handover B2, CONTRACT.md §8. Everything runs in the service worker; the UI only
// sends messages. The rules that matter most:
//
// - Opt-in only. Nothing subscribes until the user turns notifications on for this
//   browser (`browserEnabled`), and a wallet is registered only when the user turns it
//   on. New and restored wallets start off. Turning a wallet on is the one step that
//   matters: it turns the browser switch on as well when that is still off, so the
//   offer (notifyIntro.ts) needs a single confirmation.
// - Opt-out rule (F7, §8.2 step 0): with `browserEnabled: false` no trigger ever calls
//   `subscribe()` or sends `PUT /device` with `transport: webpush`. Pending deletes
//   still flush.
// - Re-assertion starts with `GET /device` (F2). An `invalid` target is replaced by a
//   NEW subscription, never re-sent; a second 409 stops until the next start.
// - Reconciliation restores a link the server lost from local state and the cached
//   proof (G4), deletes links whose wallet is gone, and re-sends changed credentials.
// - Wallet removal enqueues the DELETE durably BEFORE the wallet's keys go (§8.5).
//
// Dependencies are injected (push manager, identity, proof store, wallets, clock,
// randomness) so the whole machine is unit-testable without chrome.

import { LOCALE_TAGS, localeLanguage } from '@/plugins/i18n.config';
import { bytesToHex } from './notifyAuth';
import { isEligibleWallet } from './notifyEligibility';
import { sha256 } from '@noble/hashes/sha2.js';
import { NotifyDeferred, NotifyError, type NotifyClient } from './notifyClient';
import { alertsOn } from './notifyLinks';
import type { NotifyStore, NotifyWalletState } from './notifyStore';
import { NOTIFY_PROTOCOL, type DeviceBody, type DeviceView, type NotifyConfig, type WalletLinkBody, type WalletPrefsWrite, type WalletProof, type WatchListingsBody, type WatchOrdersBody, type WebPushTarget } from './notifyTypes';

export const NOTIFY_REASSERT_ALARM = 'notify-reassert';
export const NOTIFY_RETRY_ALARM = 'notify-retry';
const RENEW_BEFORE_MS = 7 * 86_400_000;
const MAX_CREDS_PER_LINK = 200;

export interface LocalWallet {
  id: number;
  chain: string;
  network: string;
  type?: string;
}

export interface LoggedWallet extends LocalWallet {
  stakeAddress?: string;
  derivePaymentCredentials(): string[];
}

/** The subset of PushSubscription the machine touches (a fake in e2e, §10.3). */
export interface PushSubscriptionLike {
  endpoint: string;
  expirationTime?: number | null;
  options?: { applicationServerKey?: ArrayBuffer | null };
  toJSON(): { endpoint: string; expirationTime?: number | null; keys: { p256dh: string; auth: string } };
  unsubscribe(): Promise<boolean>;
}

export interface PushManagerLike {
  getSubscription(): Promise<PushSubscriptionLike | null>;
  subscribe(options: { userVisibleOnly: true; applicationServerKey: Uint8Array }): Promise<PushSubscriptionLike>;
}

export interface NotifyRegistrationDeps {
  client: NotifyClient;
  store: NotifyStore;
  identity: () => Promise<{ deviceId: string; pubKeyHex: string }>;
  /** Read at call time: the e2e fixture patches `self.registration.pushManager`. Null where push is unsupported. */
  pushManager: () => PushManagerLike | null;
  appVersion: () => string;
  /** The stored UI locale, one of PUSH_LOCALES (`us` | `de` | `es` | `jp`). */
  locale: () => Promise<string>;
  /** Every installed wallet, for reconciliation. */
  wallets: () => Promise<LocalWallet[]>;
  /** The logged-in wallet, the only one that can derive credentials and sign a proof. */
  logged: () => LoggedWallet | null;
  loadProof: (deviceId: string, stakeAddress: string) => Promise<WalletProof | null>;
  /** walletManager.produceDeviceRegisterProof: signs and caches the proof under user auth. */
  produceProof: (auth: { password?: string; privateKeyBytes?: Uint8Array }) => Promise<boolean>;
  /** The announcement kinds switched off on this device (`product`, `news`); sent with every PUT /device. */
  announcementsOff?: () => Promise<string[]>;
  /**
   * What this build can do with a push (`DEVICE_CAPS`). gero-sync sends announcement pushes only to
   * a device that lists `announcements`, so a build that cannot verify one (no key pinned) lists
   * nothing. Absent: nothing.
   */
  caps?: () => string[];
  /**
   * This device's GeroVault invite public key (hex), made by this call when vault invitations are
   * available and the device has none; null where they are not.
   * Present: PUT /device carries it with the `vault_invites` cap (gero-sync pushes vault
   * invitations only to a device that says so).
   */
  inviteKey?: () => Promise<string | null>;
  now?: () => number;
  random?: (n: number) => Uint8Array;
  log?: (message: string) => void;
}

/** What this client can render beyond wallet alerts (PUT /device `caps`). */
export const DEVICE_CAPS: readonly string[] = ['announcements'];
/** The cap a device with a GeroVault invite key adds (`gerovault/invite/PROTOCOL.md` 7.3). */
export const VAULT_INVITES_CAP = 'vault_invites';

export type ReassertTrigger = 'start' | 'alarm' | 'retry' | 'login' | 'pushsubscriptionchange' | 'credentials' | 'settings';
export type ReassertResult = 'opted_out' | 'registered' | 'reasserted' | 'recovered' | 'needs_attention' | 'unavailable' | 'deferred' | 'error' | 'skipped';
export type BrowserEnableResult = 'ok' | 'unavailable' | 'subscribe_failed' | 'endpoint_not_allowed' | 'needs_attention' | 'deferred' | 'error';
export type WalletEnableResult = 'ok' | 'no_wallet' | 'ineligible' | 'needs_auth' | 'proof_failed' | 'proof_invalid' | 'limit' | 'deferred' | 'error';
/** Vault invitations on this device (`ensureVaultDevice`): 'unavailable' where there is no invite key to publish. */
export type VaultDeviceResult = 'ready' | 'unavailable' | 'deferred' | 'error';
export type VaultFindableResult = WalletEnableResult | 'device_not_ready';

/** A submitted swap to register: the wallet, the payment key hash it was placed with, and the transaction hash(es). */
export interface WatchOrdersInput {
  walletId: number;
  ownerPkh: string;
  txHashes: string[];
}
export type WatchOrdersResult = { result: 'ok'; watching: number } | { result: 'not_registered' } | { result: 'failed' };

/** A Gero market listing to watch for a sale: the wallet, the payment key hash that owns it, and its output ref(s). */
export interface WatchListingsInput {
  walletId: number;
  ownerPkh: string;
  listingRefs: string[];
}
export type WatchListingsResult = WatchOrdersResult;

export interface NotifyRegistration {
  setBrowserEnabled(enabled: boolean): Promise<BrowserEnableResult | 'off'>;
  enableWallet(auth?: { password?: string; privateKeyBytes?: Uint8Array }): Promise<WalletEnableResult>;
  disableWallet(walletId: number): Promise<void>;
  setPrefs(walletId: number, write: WalletPrefsWrite): Promise<'ok' | 'not_registered' | 'error'>;
  /** Pull `GET …/prefs` for a registered wallet, so a preference another device wrote (iOS) shows in the tab (§4.8). */
  refreshPrefs(walletId: number): Promise<'ok' | 'not_registered' | 'error'>;
  /** Wallet deleted: called BEFORE the wallet record and keys are removed. */
  walletRemoved(walletId: number): Promise<void>;
  /** Tell the server to watch a submitted swap for a fill or cancel (§4.9). Fire-and-forget: no retry queue. */
  watchOrders(input: WatchOrdersInput): Promise<WatchOrdersResult>;
  /**
   * Tell the server to watch a Gero NFT listing for a sale. Fire-and-forget and never fatal: a device with no
   * push registration is `not_registered`, and anything else the server refuses (a 422 `limit_exceeded` on the
   * wallet's pending watches included) is `failed`, logged, without a retry.
   */
  watchListings(input: WatchListingsInput): Promise<WatchListingsResult>;
  reassert(trigger: ReassertTrigger): Promise<ReassertResult>;
  /** Re-send the logged wallet's link after its credential range grew. */
  credentialsChanged(): Promise<void>;
  /** Make sure gero-sync holds this device's vault invite key, browser alerts on or off. */
  ensureVaultDevice(): Promise<VaultDeviceResult>;
  /**
   * Let cosigners invite the logged wallet by address (gero-sync's directory lists the devices linked to
   * it), or stop. Apart from alerts: a link made for this alone is muted here, and stays when alerts go off.
   */
  setVaultFindable(on: boolean, auth?: { password?: string; privateKeyBytes?: Uint8Array }): Promise<VaultFindableResult | 'off'>;
}

// ---- pure helpers (exported for tests) ----

export function wireNetworkOf(network: string): string {
  return `cardano-${network.toLowerCase()}`;
}

/** Our locale keys are flag codes, not BCP-47 (`us` is English, `jp` is Japanese); the API
 *  wants the language. A key the locale table does not know passes through as it is. */
export function toBcp47(locale: string): string {
  const l = (locale || 'us').toLowerCase();
  return (Object.prototype.hasOwnProperty.call(LOCALE_TAGS, l) ? localeLanguage(l) : l).slice(0, 16);
}

// Lives in its own module so the UI can import it without this one; re-exported
// for the background and the existing tests.
export { isEligibleWallet };

/**
 * This device's credential set for PUT /device/wallets (§4.5). `derivePaymentCredentials()`
 * returns external 0..N-1 then internal 0..N-1; above the 200 cap keep the lowest 100 of
 * each chain so change addresses stay covered (open question 9).
 */
export function capPaymentCredentials(creds: string[]): string[] {
  const unique = [...new Set(creds)];
  if (unique.length <= MAX_CREDS_PER_LINK) return unique;
  const half = Math.ceil(creds.length / 2);
  const external = creds.slice(0, half).slice(0, MAX_CREDS_PER_LINK / 2);
  const internal = creds.slice(half).slice(0, MAX_CREDS_PER_LINK / 2);
  return [...new Set([...external, ...internal])];
}

export function credentialsHash(creds: string[]): string {
  return bytesToHex(sha256(new TextEncoder().encode(creds.join(','))));
}

/**
 * What the last PUT /device said, to tell when it must be sent again. The announcement opt-outs are
 * part of it only when there are any, so a device without them keeps the fingerprint it had. `caps`
 * is a constant of the build and rides on `appVersion`. The GeroVault invite key likewise only when
 * there is one, so a new key is published at the next re-assertion.
 */
export function targetFingerprint(target: WebPushTarget | null, appVersion: string, locale: string, osPermission: boolean, announcementsOff: readonly string[] = [], inviteKey?: string): string {
  return JSON.stringify({ target, appVersion, locale, osPermission, ...(announcementsOff.length ? { announcementsOff: [...announcementsOff].sort() } : {}), ...(inviteKey ? { inviteKey } : {}) });
}

function base64UrlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export function createNotifyRegistration(deps: NotifyRegistrationDeps): NotifyRegistration {
  const { client, store } = deps;
  const now = deps.now ?? (() => Date.now());
  const random = deps.random ?? ((n) => { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); return b; });
  const log = deps.log ?? (() => undefined);
  const hex16 = () => bytesToHex(random(16));

  const targetOf = (sub: PushSubscriptionLike, vapidKid: string): WebPushTarget => {
    const j = sub.toJSON();
    return { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, vapidKid, expirationTime: j.expirationTime ?? null };
  };

  async function deviceBody(target: WebPushTarget | null): Promise<DeviceBody> {
    const identity = await deps.identity();
    // A key that could not be read throws, and no PUT goes out: a body without `inviteKey` would
    // erase the key gero-sync holds, and every answer to this device's vault invitations with it.
    const inviteKey = await deps.inviteKey?.() ?? null;
    return {
      protocol: NOTIFY_PROTOCOL,
      relayPubKey: identity.pubKeyHex,
      platform: 'extension',
      appVersion: deps.appVersion(),
      locale: toBcp47(await deps.locale()),
      osPermission: true, // Chrome grants it with the `notifications` permission
      transport: target ? 'webpush' : 'none',
      ...(target ? { webpush: target } : {}),
      caps: [...(deps.caps?.() ?? []).filter((c) => DEVICE_CAPS.includes(c)), ...(inviteKey ? [VAULT_INVITES_CAP] : [])],
      announcementsOff: await announcementsOff(),
      ...(inviteKey ? { inviteKey } : {}),
    };
  }

  /** Only the kinds that may be switched off, whatever the store hands back: `service` is never sent. */
  async function announcementsOff(): Promise<string[]> {
    try {
      const off: unknown = await deps.announcementsOff?.();
      return Array.isArray(off) ? ['product', 'news'].filter((k) => off.includes(k)) : [];
    } catch { return []; }
  }

  /** PUT /device and remember what was sent. */
  async function putDevice(target: WebPushTarget | null): Promise<DeviceView> {
    const body = await deviceBody(target);
    const view = await client.putDevice(body);
    await store.updateDevice({
      lastPutAt: now(),
      lastPutFingerprint: targetFingerprint(target, body.appVersion, body.locale ?? '', body.osPermission, body.announcementsOff, body.inviteKey),
      targetStatus: view.target.status === 'active' ? 'active' : 'none',
      endpoint: target?.endpoint ?? null,
      vapidKid: target?.vapidKid ?? null,
    });
    return view;
  }

  /** A NEW subscription (unsubscribes any current one first). Never re-uses an invalid endpoint. */
  async function freshSubscription(config: NotifyConfig, current: PushSubscriptionLike | null): Promise<PushSubscriptionLike> {
    const pm = deps.pushManager();
    if (!pm) throw new Error('no pushManager');
    if (current) await current.unsubscribe().catch(() => false);
    return pm.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(config.vapidPublicKey as string) });
  }

  async function usableConfig(): Promise<NotifyConfig | null> {
    const config = await client.getConfig({ force: true });
    if (!config.enabled || !config.vapidPublicKey || !config.vapidKid) {
      await store.updateDevice({ unavailable: 'server_disabled' });
      return null;
    }
    if ((await store.getDevice()).unavailable === 'server_disabled') await store.updateDevice({ unavailable: null });
    return config;
  }

  /**
   * §8.1 steps 1–3: config, subscribe, PUT /device. `replaceCurrent` forces a new endpoint
   * (invalid-target recovery, VAPID rotation). Returns the outcome for the UI.
   */
  async function registerDevice(replaceCurrent = false): Promise<BrowserEnableResult> {
    const device = await store.getDevice();
    if (!device.browserEnabled) return 'unavailable';
    // Pending DELETEs first (§8.5). A DELETE /device left over from the last wallet's removal
    // would otherwise go out AFTER this registration and take the new device and its links
    // with it, while local state still says "on". A queue that still cannot be drained means
    // the server is not taking a PUT either: stop here, nothing half-registered.
    await flushPendingDeletes();
    if ((await store.getPendingDeletes()).length) return 'error';
    const config = await usableConfig();
    if (!config) return 'unavailable';
    const pm = deps.pushManager();
    if (!pm) {
      await store.updateDevice({ browserEnabled: false, unavailable: 'subscribe_failed' });
      return 'subscribe_failed';
    }
    let sub: PushSubscriptionLike;
    try {
      const current = await pm.getSubscription();
      sub = replaceCurrent || !current ? await freshSubscription(config, current) : current;
    } catch (e) {
      log(`notify subscribe failed: ${String(e)}`);
      await store.updateDevice({ browserEnabled: false, unavailable: 'subscribe_failed' });
      return 'subscribe_failed';
    }
    let kid = config.vapidKid as string;
    for (let attempt = 0; ; attempt++) {
      try {
        await putDevice(targetOf(sub, kid));
        await store.updateDevice({ unavailable: null });
        return 'ok';
      } catch (e) {
        if (e instanceof NotifyDeferred) return 'deferred';
        if (!(e instanceof NotifyError) || attempt > 0) { log(`notify PUT /device failed: ${String(e)}`); return 'error'; }
        if (e.code === 'endpoint_not_allowed') {
          await store.updateDevice({ browserEnabled: false, unavailable: 'endpoint_not_allowed' });
          return 'endpoint_not_allowed';
        }
        if (e.code === 'vapid_kid_stale') {
          // §8.3: unsubscribe, refetch /config, subscribe with the new key, PUT again.
          const fresh = await client.getConfig({ force: true });
          if (!fresh.vapidPublicKey || !fresh.vapidKid) return 'unavailable';
          sub = await freshSubscription(fresh, sub);
          kid = fresh.vapidKid;
          continue;
        }
        if (e.code === 'target_invalid') {
          // The browser handed back an endpoint the server marked invalid. One more new one;
          // if it is the same again, stop until the next start (§8.2 step 2).
          const previous = sub.endpoint;
          sub = await freshSubscription(config, sub);
          if (sub.endpoint === previous) {
            await store.updateDevice({ targetStatus: 'needs_attention' });
            return 'needs_attention';
          }
          continue;
        }
        log(`notify PUT /device failed: ${e.code}`);
        return 'error';
      }
    }
  }

  /** The push target this device has now, or null (browser alerts off, or no subscription yet). */
  async function currentTarget(): Promise<WebPushTarget | null> {
    const device = await store.getDevice();
    if (!device.browserEnabled || !device.vapidKid) return null;
    const sub = await deps.pushManager()?.getSubscription().catch(() => null);
    return sub ? targetOf(sub, device.vapidKid) : null;
  }

  /**
   * Vault invitations on this device, whatever the browser switch says: gero-sync must hold this
   * device's current invite key, or it refuses every answer to the device's vault invitations (the
   * key is what an answer is sealed to). Registers the device when the server does not know it, and
   * re-sends the key when the server holds none or another one. Keeps the push target as it is.
   */
  async function ensureVaultDevice(): Promise<VaultDeviceResult> {
    try {
      const local = await deps.inviteKey?.() ?? null;
      if (!local) return 'unavailable';
      if ((await store.getDevice()).protocolUnsupported) return 'unavailable';
      let view: DeviceView | null = null;
      try {
        view = await client.getDevice();
      } catch (e) {
        if (!(e instanceof NotifyError && e.code === 'device_unknown')) throw e;
      }
      if (!view || view.inviteKey !== local) {
        view = await putDevice(await currentTarget());
        if (view.inviteKey !== undefined && view.inviteKey !== local) {
          log('vault invitations: gero-sync did not take the invite key');
          await store.updateDevice({ vaultDevice: 'failed' });
          return 'error';
        }
      }
      await store.updateDevice({ vaultDevice: 'ready' });
      return 'ready';
    } catch (e) {
      if (e instanceof NotifyDeferred) return 'deferred';
      log(`vault invitations: device not ready (${e instanceof NotifyError ? e.code : String(e)})`);
      await store.updateDevice({ vaultDevice: 'failed' }).catch(() => undefined);
      return 'error';
    }
  }

  async function registeredWallets(): Promise<Array<[string, NotifyWalletState]>> {
    return Object.entries(await store.getWallets()).filter(([, w]) => w.registeredAt !== null);
  }

  /** PUT /device/wallets/{tag} from stored state plus the cached proof. */
  async function putWalletLink(walletId: string | number, state: NotifyWalletState, proof: WalletProof, creds: string[]): Promise<'ok' | 'proof_invalid' | 'limit' | 'ineligible' | 'deferred' | 'error'> {
    const body: WalletLinkBody = { network: state.network, stakeAddress: state.stakeAddress, proof, paymentCreds: creds, eventKey: state.eventKey };
    for (let attempt = 0; ; attempt++) {
      try {
        const view = await client.putWallet(state.walletTag, body);
        if (view.credentialCoverage.walletTruncated > 0) log(`notify wallet ${state.walletTag.slice(0, 8)}: ${view.credentialCoverage.walletTruncated} credentials truncated on the server`);
        await store.setWallet(walletId, {
          ...state, paymentCreds: creds, credsHash: credentialsHash(creds), registeredAt: now(), prefs: view.prefs,
          servedCategories: view.servedCategories[state.network] ?? [], needsProof: false,
        });
        return 'ok';
      } catch (e) {
        if (e instanceof NotifyDeferred) return 'deferred';
        if (!(e instanceof NotifyError)) { log(`notify PUT wallet failed: ${String(e)}`); return 'error'; }
        if (e.code === 'wallet_tag_conflict' && attempt === 0) {
          state = { ...state, walletTag: hex16() }; // a new tag, once
          await store.setWallet(walletId, state);
          continue;
        }
        if (e.code === 'proof_invalid') {
          await store.setWallet(walletId, { ...state, needsProof: true });
          return 'proof_invalid';
        }
        if (e.code === 'limit_exceeded') return 'limit';
        if (e.code === 'unsupported_network' || e.code === 'unsupported_stake_credential') return 'ineligible';
        log(`notify PUT wallet failed: ${e.code}`);
        return 'error';
      }
    }
  }

  async function flushPendingDeletes(): Promise<void> {
    const queue = await store.getPendingDeletes();
    if (!queue.length) return;
    // In order, and stop at the first failure: a DELETE /device queued after a wallet
    // DELETE must not overtake it. The rest waits for the next start (§8.5 step 3).
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      try {
        if (item.kind === 'wallet' && item.walletTag) await client.deleteWallet(item.walletTag);
        else if (item.kind === 'device') await client.deleteDevice();
      } catch (e) {
        if (e instanceof NotifyError && e.status >= 400 && e.status < 500 && e.code !== 'auth_clock_skew') {
          log(`notify pending delete dropped (${e.code})`); // a bug-class 4xx never succeeds later
          continue;
        }
        // Only what this pass handled leaves the queue: a push may have queued another DELETE meanwhile.
        await store.removePendingDeletes(queue.slice(0, i));
        return;
      }
    }
    await store.removePendingDeletes(queue);
  }

  /** §8.2 step 4. `serverLinks` is the wallets[] of the last GET or PUT response. */
  async function reconcile(serverLinks: DeviceView['wallets']): Promise<void> {
    const local = await store.getWallets();
    const installed = new Set((await deps.wallets()).map((w) => String(w.id)));
    const identity = await deps.identity();
    const logged = deps.logged();
    const serverTags = new Set(serverLinks.map((l) => l.walletTag));
    const localTags = new Map(Object.entries(local).map(([id, w]) => [w.walletTag, id]));

    // A server link whose local wallet no longer exists (a deletion this code never saw).
    for (const link of serverLinks) {
      const id = localTags.get(link.walletTag);
      if (id === undefined || !installed.has(id)) {
        await store.enqueueDelete({ kind: 'wallet', walletTag: link.walletTag, enqueuedAt: now() });
        if (id !== undefined) await store.removeWallet(id);
      }
    }
    for (const [id, w] of Object.entries(local)) {
      if (w.registeredAt === null) continue;
      if (!installed.has(id)) { // the wallet is gone locally: its link goes too
        await store.enqueueDelete({ kind: 'wallet', walletTag: w.walletTag, enqueuedAt: now() });
        await store.removeWallet(id);
        continue;
      }
      const isLogged = logged && String(logged.id) === id;
      const creds = isLogged ? capPaymentCredentials(logged.derivePaymentCredentials()) : w.paymentCreds;
      const missingOnServer = !serverTags.has(w.walletTag);
      const credsChanged = isLogged && credentialsHash(creds) !== w.credsHash;
      if (!missingOnServer && !credsChanged) continue;
      // G4: restore a link the server lacks, from stored state and the cached proof; no prompt.
      const proof = await deps.loadProof(identity.deviceId, w.stakeAddress);
      if (!proof) {
        await store.setWallet(id, { ...w, needsProof: true });
        log(`notify wallet ${w.walletTag.slice(0, 8)}: link missing and no cached proof; re-confirm needed`);
        continue;
      }
      const result = await putWalletLink(id, w, proof, creds);
      if (result === 'ok' && missingOnServer && w.prefs?.device.muted) {
        await client.putPrefs(w.walletTag, { device: { muted: true } }).catch((e) => log(`notify re-mute failed: ${String(e)}`));
      }
      if (result === 'deferred') return;
    }
  }

  async function reassertInner(trigger: ReassertTrigger): Promise<ReassertResult> {
    const device = await store.getDevice();
    if (device.protocolUnsupported) return 'skipped';
    const retry = await store.getRetry();
    if (retry && trigger !== 'retry' && now() < retry.dueAt) return 'skipped'; // an alarm is already set
    if (trigger === 'retry') await store.setRetry(null);
    // Step 0 (F7): opted out. No subscribe, no webpush PUT. Only the queue, and the vault invite
    // key of a device that uses vault invitations: they work with browser alerts off.
    if (!device.browserEnabled) {
      await flushPendingDeletes();
      if (device.vaultDevice) await ensureVaultDevice();
      return 'opted_out';
    }
    // Step 1: GET /device first.
    let view: DeviceView;
    try {
      view = await client.getDevice();
    } catch (e) {
      if (e instanceof NotifyError && e.code === 'device_unknown') {
        const r = await registerDevice();
        if (r !== 'ok') return r === 'deferred' ? 'deferred' : r === 'needs_attention' ? 'needs_attention' : 'unavailable';
        await reconcile([]);
        await flushPendingDeletes();
        return 'registered';
      }
      throw e;
    }
    // Step 2: an invalid target gets a NEW one; the old endpoint is never re-sent.
    if (view.target.status === 'invalid') {
      log(`notify target invalid (${view.target.invalidReason ?? '?'}), resubscribing`);
      await store.updateDevice({ targetStatus: 'invalid' });
      const r = await registerDevice(true);
      if (r !== 'ok') return r === 'deferred' ? 'deferred' : r === 'needs_attention' ? 'needs_attention' : 'unavailable';
      view = await client.getDevice();
      await reconcile(view.wallets);
      await flushPendingDeletes();
      return 'recovered';
    }
    // Step 3: renew the subscription or re-send the target when something changed.
    const config = await usableConfig();
    if (!config) return 'unavailable';
    const pm = deps.pushManager();
    const sub = pm ? await pm.getSubscription() : null;
    const keyMatches = (s: PushSubscriptionLike) => {
      const key = s.options?.applicationServerKey;
      if (key) return bytesToHex(new Uint8Array(key)) === bytesToHex(base64UrlToBytes(config.vapidPublicKey as string));
      return device.vapidKid === config.vapidKid;
    };
    const renew = !sub || sub.endpoint !== device.endpoint
      || (typeof sub.expirationTime === 'number' && sub.expirationTime - now() < RENEW_BEFORE_MS)
      || !keyMatches(sub);
    let sent: DeviceView | null = null;
    if (renew) {
      const r = await registerDevice(!!sub);
      if (r !== 'ok') return r === 'deferred' ? 'deferred' : r === 'needs_attention' ? 'needs_attention' : 'unavailable';
      sent = await client.getDevice();
    } else {
      const target = targetOf(sub, device.vapidKid ?? (config.vapidKid as string));
      const body = await deviceBody(target);
      const fingerprint = targetFingerprint(target, body.appVersion, body.locale ?? '', body.osPermission, body.announcementsOff, body.inviteKey);
      // The server's own word on the invite key wins over what this device remembers sending.
      const inviteKeyStale = view.inviteKey !== undefined && view.inviteKey !== (body.inviteKey ?? null);
      if (inviteKeyStale || fingerprint !== device.lastPutFingerprint || device.lastPutAt === null || now() - device.lastPutAt >= view.reassertAfterMs) {
        try { sent = await putDevice(target); } catch (e) { if (e instanceof NotifyDeferred) return 'deferred'; throw e; }
      }
    }
    await store.updateDevice({ targetStatus: (sent ?? view).target.status === 'active' ? 'active' : 'none' });
    // Steps 4 and 5.
    await reconcile((sent ?? view).wallets);
    await flushPendingDeletes();
    return 'reasserted';
  }

  async function reassert(trigger: ReassertTrigger): Promise<ReassertResult> {
    try {
      return await reassertInner(trigger);
    } catch (e) {
      if (e instanceof NotifyDeferred) return 'deferred';
      log(`notify reassert(${trigger}) failed: ${String(e)}`);
      return 'error';
    }
  }

  return {
    async setBrowserEnabled(enabled) {
      if (enabled) {
        await store.updateDevice({ browserEnabled: true, unavailable: null });
        const r = await registerDevice();
        if (r === 'ok') { await reconcile((await client.getDevice().catch(() => null))?.wallets ?? []); await flushPendingDeletes(); }
        return r;
      }
      // Off: the switch first (F7 applies from now on), then transport none, then unsubscribe. Links are kept.
      await store.updateDevice({ browserEnabled: false, targetStatus: 'none', endpoint: null, vapidKid: null });
      try { await putDevice(null); } catch (e) { log(`notify PUT transport none failed: ${String(e)}`); }
      const sub = await deps.pushManager()?.getSubscription().catch(() => null);
      if (sub) await sub.unsubscribe().catch(() => false);
      return 'off';
    },

    async enableWallet(auth) {
      const logged = deps.logged();
      if (!logged) return 'no_wallet';
      if (!isEligibleWallet(logged)) return 'ineligible';
      const stakeAddress = logged.stakeAddress as string;
      const identity = await deps.identity();
      let proof = await deps.loadProof(identity.deviceId, stakeAddress);
      if (!proof) {
        if (!auth) return 'needs_auth';
        if (!(await deps.produceProof(auth))) return 'proof_failed';
        proof = await deps.loadProof(identity.deviceId, stakeAddress);
        if (!proof) return 'proof_failed';
      }
      // One confirmation turns everything on: a browser switch still off (a fresh install, or
      // off since the last wallet was removed, §8.6) goes on here, only once the proof is in
      // hand, so a cancelled auth step leaves the browser as it was.
      let device = await store.getDevice();
      const browserWasOff = !device.browserEnabled;
      if (browserWasOff) device = await store.updateDevice({ browserEnabled: true, unavailable: null });
      // Make sure the device exists on the server first (a PUT /device on device_unknown also happens in the client).
      if (device.targetStatus !== 'active') {
        const r = await registerDevice();
        if (r !== 'ok') {
          // A start that failed leaves the browser as it was; 'deferred' keeps it on for the scheduled retry.
          if (browserWasOff && r !== 'deferred') await store.updateDevice({ browserEnabled: false });
          return r === 'deferred' ? 'deferred' : 'error';
        }
      }
      const existing = await store.getWallet(logged.id);
      const state: NotifyWalletState = existing ?? {
        walletTag: hex16(), eventKey: hex16(), network: wireNetworkOf(logged.network), stakeAddress,
        paymentCreds: [], credsHash: '', registeredAt: null, prefs: null, servedCategories: [], needsProof: false,
      };
      if (!existing) await store.setWallet(logged.id, state);
      const creds = capPaymentCredentials(logged.derivePaymentCredentials());
      const r = await putWalletLink(logged.id, state, proof, creds);
      if (r !== 'ok') return r;
      // A link kept only for vault invitations is muted here: alerts on unmutes it.
      const linked = await store.getWallet(logged.id);
      if (linked && linked.alerts === false) {
        try {
          const prefs = await client.putPrefs(linked.walletTag, { device: { muted: false } });
          await store.setWallet(logged.id, { ...linked, alerts: true, prefs });
        } catch (e) {
          if (e instanceof NotifyDeferred) return 'deferred';
          log(`notify unmute failed: ${String(e)}`);
          return 'error';
        }
      }
      return 'ok';
    },

    async disableWallet(walletId) {
      const w = await store.getWallet(walletId);
      if (!w) return;
      // Cosigners can invite this wallet by address: its link stays, muted here, so alerts stop and
      // invitations keep reaching it. When the mute cannot be set, alerts off wins: the link goes.
      if (w.findable && w.registeredAt !== null) {
        try {
          const prefs = await client.putPrefs(w.walletTag, { device: { muted: true } });
          await store.setWallet(walletId, { ...w, alerts: false, prefs });
          return;
        } catch (e) {
          log(`notify mute for vault invitations failed, removing the link: ${String(e)}`);
        }
      }
      await store.enqueueDelete({ kind: 'wallet', walletTag: w.walletTag, enqueuedAt: now() });
      await store.removeWallet(walletId);
      await flushPendingDeletes();
    },

    async setPrefs(walletId, write) {
      const w = await store.getWallet(walletId);
      if (!w || w.registeredAt === null) return 'not_registered';
      try {
        const prefs = await client.putPrefs(w.walletTag, write);
        await store.setWallet(walletId, { ...w, prefs });
        return 'ok';
      } catch (e) {
        if (e instanceof NotifyError && e.code === 'wallet_not_registered') {
          await store.setWallet(walletId, { ...w, registeredAt: null });
          return 'not_registered';
        }
        log(`notify PUT prefs failed: ${String(e)}`);
        return 'error';
      }
    },

    async refreshPrefs(walletId) {
      const w = await store.getWallet(walletId);
      if (!w || w.registeredAt === null) return 'not_registered';
      try {
        const prefs = await client.getPrefs(w.walletTag);
        await store.setWallet(walletId, { ...w, prefs });
        return 'ok';
      } catch (e) {
        if (e instanceof NotifyError && e.code === 'wallet_not_registered') {
          await store.setWallet(walletId, { ...w, registeredAt: null });
          return 'not_registered';
        }
        log(`notify GET prefs failed: ${String(e)}`);
        return 'error';
      }
    },

    async watchOrders({ walletId, ownerPkh, txHashes }) {
      const w = await store.getWallet(walletId);
      if (!w || w.registeredAt === null) return { result: 'not_registered' };
      const body: WatchOrdersBody = { ownerPkh, txHashes };
      try {
        const { watching } = await client.watchOrders(w.walletTag, body);
        return { result: 'ok', watching };
      } catch (e) {
        if (e instanceof NotifyError && e.code === 'wallet_not_registered') {
          await store.setWallet(walletId, { ...w, registeredAt: null });
          return { result: 'not_registered' };
        }
        log(`notify POST orders failed: ${String(e)}`);
        return { result: 'failed' };
      }
    },

    async watchListings({ walletId, ownerPkh, listingRefs }) {
      const w = await store.getWallet(walletId);
      if (!w || w.registeredAt === null) return { result: 'not_registered' };
      const body: WatchListingsBody = { ownerPkh, listingRefs };
      try {
        const { watching } = await client.watchListings(w.walletTag, body);
        return { result: 'ok', watching };
      } catch (e) {
        if (e instanceof NotifyError && e.code === 'wallet_not_registered') {
          await store.setWallet(walletId, { ...w, registeredAt: null });
          return { result: 'not_registered' };
        }
        // limit_exceeded (details.limit = listingWatches) and every other refusal: the listing simply goes unwatched.
        log(`notify POST listings failed: ${e instanceof NotifyError ? `${e.status} ${e.code}` : String(e)}`);
        return { result: 'failed' };
      }
    },

    async walletRemoved(walletId) {
      const w = await store.getWallet(walletId);
      if (w) {
        await store.enqueueDelete({ kind: 'wallet', walletTag: w.walletTag, enqueuedAt: now() }); // durable, BEFORE removeWallet
        await store.removeWallet(walletId);
      }
      const others = (await registeredWallets()).filter(([id]) => id !== String(walletId));
      if (others.length === 0 && (await store.getDevice()).endpoint) {
        // §8.6: the last registered wallet is gone: DELETE /device, then unsubscribe. The
        // browser switch goes off too, or the next start would re-subscribe an empty device;
        // new and restored wallets start off anyway, so the user opts in again with the next one.
        await store.enqueueDelete({ kind: 'device', enqueuedAt: now() });
        await store.updateDevice({ browserEnabled: false, targetStatus: 'none', endpoint: null, vapidKid: null, lastPutAt: null, lastPutFingerprint: null });
        const sub = await deps.pushManager()?.getSubscription().catch(() => null);
        if (sub) await sub.unsubscribe().catch(() => false);
      }
      await flushPendingDeletes();
    },

    reassert,

    async credentialsChanged() {
      const logged = deps.logged();
      if (!logged) return;
      const w = await store.getWallet(logged.id);
      if (!w || w.registeredAt === null) return;
      const creds = capPaymentCredentials(logged.derivePaymentCredentials());
      if (credentialsHash(creds) === w.credsHash) return;
      const identity = await deps.identity();
      const proof = await deps.loadProof(identity.deviceId, w.stakeAddress);
      if (proof) await putWalletLink(logged.id, w, proof, creds);
    },

    ensureVaultDevice,

    async setVaultFindable(on, auth) {
      const logged = deps.logged();
      if (!logged) return 'no_wallet';
      if (!on) {
        const w = await store.getWallet(logged.id);
        if (!w) return 'off';
        // The wallet's alerts keep its link (and so its directory entry) until they go off too.
        if (alertsOn(w)) {
          await store.setWallet(logged.id, { ...w, findable: false });
          return 'off';
        }
        await store.enqueueDelete({ kind: 'wallet', walletTag: w.walletTag, enqueuedAt: now() });
        await store.removeWallet(logged.id);
        await flushPendingDeletes();
        return 'off';
      }
      if (!isEligibleWallet(logged)) return 'ineligible';
      const device = await ensureVaultDevice();
      if (device === 'deferred') return 'deferred';
      if (device !== 'ready') return 'device_not_ready';
      const existing = await store.getWallet(logged.id);
      if (existing && existing.registeredAt !== null && !existing.needsProof) {
        await store.setWallet(logged.id, { ...existing, findable: true });
        return 'ok';
      }
      const stakeAddress = logged.stakeAddress as string;
      const identity = await deps.identity();
      let proof = await deps.loadProof(identity.deviceId, stakeAddress);
      if (!proof) {
        if (!auth) return 'needs_auth';
        if (!(await deps.produceProof(auth))) return 'proof_failed';
        proof = await deps.loadProof(identity.deviceId, stakeAddress);
        if (!proof) return 'proof_failed';
      }
      const state: NotifyWalletState = {
        ...(existing ?? {
          walletTag: hex16(), eventKey: hex16(), network: wireNetworkOf(logged.network), stakeAddress,
          paymentCreds: [], credsHash: '', registeredAt: null, prefs: null, servedCategories: [], needsProof: false, alerts: false,
        }),
        findable: true,
      };
      await store.setWallet(logged.id, state);
      const r = await putWalletLink(logged.id, state, proof, capPaymentCredentials(logged.derivePaymentCredentials()));
      if (r !== 'ok') return r;
      if (state.alerts !== false) return 'ok';
      // A link for invitations alone never alerts: muted here before anything can be pushed to it.
      const linked = (await store.getWallet(logged.id)) as NotifyWalletState;
      try {
        const prefs = await client.putPrefs(linked.walletTag, { device: { muted: true } });
        await store.setWallet(logged.id, { ...linked, prefs });
        return 'ok';
      } catch (e) {
        log(`notify mute for vault invitations failed, removing the link: ${String(e)}`);
        await store.enqueueDelete({ kind: 'wallet', walletTag: linked.walletTag, enqueuedAt: now() });
        await store.removeWallet(logged.id);
        await flushPendingDeletes();
        return e instanceof NotifyDeferred ? 'deferred' : 'error';
      }
    },
  };
}
