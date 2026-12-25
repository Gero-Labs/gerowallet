import { WalletBg } from '@/chrome/walletBg';
import LoadingState from '@/stores/loading';
import WalletStore, { walletStore } from '@/stores/walletStore';
import networks from '@/utils/networks';
import { Blockchain, Network, WalletType, Wallet } from '@/models/types';
import TokenMetadataStore from '@/stores/tokenMetadataStore';
import TapToolsStore from '@/stores/tapToolsStore';
import webSocketService, { type WsSyncMessage } from '@/services/websocket.service';
import { applySilentPaymentOutputs, lowerSilentPaymentCursor } from '@/chains/bitcoin/silentPaymentStore';
import { Mutex, withTimeout } from 'async-mutex';
import { clearDbCache } from '@/db/wallet-db';
import MusicStore from '@/stores/musicStore';
import NetworkStore from '@/stores/networkStore';
import { debugLog } from '@/utils/debug';
import { Cardano } from '@cardano-sdk/core';
import { announcementHooks } from '@/services/announcements/announcementHooks';
import { bootstrapCrossDeviceSigning } from '@/services/crossDevice/crossDeviceBootstrap';
// Static, not dynamic: both land in the same background iife, so a dynamic
// import buys no code splitting — it only pushes the module's declaration later
// in the emitted bundle, the temporal-dead-zone shape
// scripts/check-bundle-tdz.mjs guards against. Its ledger imports stay lazy
// inside it; nothing it reaches imports this service.
import { DEFAULT_LOCAL_PROOF_SERVER_URL_LEDGER9 } from '@/chains/midnight/midnightConfig';
import { createLocalProverServingOptions, localProverProfile } from '@/services/crossDevice/localProverProfile';
import type { CrossDeviceSigning } from '@/services/crossDevice/crossDeviceSigning.service';
import {
  readRemoteSigningSettings,
  saveRemoteSigningSettings,
} from '@/services/crossDevice/crossDeviceSettings';
import {
  loadOrCreateDeviceIdentity,
  type StoredDeviceIdentity,
} from '@/services/crossDevice/deviceIdentityStore';
import { isDeviceIdConsistent } from '@/services/crossDevice/deviceIdentity';
import { verifyDeviceRegisterProof, buildDeviceRegisterSubject } from '@/services/crossDevice/registerProof';
import {
  authenticateSupportChat,
  type SupportChatAuthInput,
  type SupportChatVerifiedIdentity,
} from '@/chrome/supportChatAuth';
import { loadDeviceRegisterProof, saveDeviceRegisterProof } from '@/services/crossDevice/deviceProofStore';
import { mintPairingNonce, consumePairingNonce, peekPairingNonce } from '@/services/crossDevice/pairingNonceStore';
import { buildPairingQrPayload, type PairingQrPayload } from '@/services/crossDevice/pairingQr';
import { isDeviceChallenge, type DeviceRegisterProof, type PairConfirm } from '@/services/crossDevice/protocol';
import { createRegistrationSession, type RegistrationSession } from '@/services/crossDevice/registrationSession';
import { relayRefusalAfterWait, REGISTRATION_WAIT_MS, type RelayRefusal } from '@/services/crossDevice/relayRegistration';
import { computeNeedsProof, isProofEligibleStakeAddress, wireNetworkOf, type XdevWallet } from '@/services/crossDevice/sessionBinding';
import {
  defaultRemoteSigningSettings,
  isDeviceTrusted,
  setEnabled as trustSetEnabled,
  setPolicy as trustSetPolicy,
  trustDevice as trustAddDevice,
  untrustDevice as trustRemoveDevice,
  soleSignerDeviceId,
  hasProofServingDevice,
  isServingProofsTo,
  noteDeviceCapabilities as trustNoteCapabilities,
  signersNotShowingAgentRequests,
  signersShowAgentRequests,
  setServeProofs as trustSetServeProofs,
  setDeviceServeProofs as trustSetDeviceServeProofs,
  REQUIRE_PROOF_TO_PAIR,
  requiresRemoteForSend,
  type RemoteSigningSettings,
  type SigningPolicy,
} from '@/services/crossDevice/crossDeviceTrust';
import type { DeviceInfo } from '@/services/crossDevice/protocol';
import { mpcSessionCache } from '@/chrome/mpcSessionCache';
import { mpcLoginShareCache } from '@/chrome/mpcLoginShareCache';
import { UnlockTargetChangedError } from '@/chrome/unlockStartup';
import { UnlockThrottledError, unlockThrottle, verifySecondFactor } from '@/chrome/unlockGuards';
import { readFeatureFlagMirror } from '@/shared/utils/featureFlagMirror';
import { PassKeyUnlockSetupRequiredError, verifyPassKeyUnlockProof } from '@/shared/utils/passKeyUnlockProof';
import { GROUP_SECRET_FIELDS, resolveAccountIndex, secretsWallet, secretsWalletId, withGroupSecrets } from '@/shared/utils/walletAccount';
// Static, deliberately. The background is bundled as ONE iife
// (vite.config.background.mts: format 'iife', manualChunks undefined), so a
// dynamic `import()` here cannot produce a separate chunk — Rollup inlines the
// module and hands back a namespace `const` declared wherever that module lands
// in the emitted order. `midnightSync_service` was landing ~90k lines AFTER the
// code that read it, so an evaluation that reached a reader before the
// declaration threw `Cannot access 'midnightSync_service' before
// initialization` and killed wallet login. A static import makes the order a
// guarantee rather than a coincidence: an imported module is fully evaluated
// before its importer's body. Verified safe: nothing this module reaches
// imports walletManager (no cycle), its top level only constructs a
// field-initialised singleton, and it is absent from the options graph, so it
// cannot bloat that bundle. scripts/check-bundle-tdz.mjs fails the build if a
// namespace const regresses behind its first reader.
import midnightSyncService from '@/services/midnight-sync.service';
import { midnightPrivateSessionEpoch, prepareMidnightPrivateSession, activateMidnightPrivateSession, clearMidnightPrivateSession } from '@/chains/midnight/midnightPrivateSyncSession';
// Static for the same reason: the background is one iife (scripts/check-bundle-tdz.mjs).
import { applyPendingPreviewMove } from '@/chains/midnight/midnightPreviewMoveCleanup';
import { clearDropClaimSigning } from '@/chrome/dropClaimSigning';

/**
 * Record fields whose only source is the stored wallet record, with its secrets
 * (GROUP_SECRET_FIELDS): the wallet's keys and account. When the record lacks one,
 * the login object must not supply it either (resolveGroupSecrets). A Keystone's
 * firmwareVersion is one: a pairing refreshes it on the record (refreshKeystoneFirmware),
 * and the Keystone signer gates pool registrations on it. A Trezor's trezorDerivationType
 * is one: it decides which keys the device signs with (issue 1495).
 */
// OX Agent: [javascript-authorization-security] A Trezor's derivation type is read from the stored record only, never from the login request
const RECORD_IDENTITY_FIELDS: readonly string[] = [
  'publicKey', 'accountIndex', 'parentWalletId', 'type', 'chain', 'network', 'addressType', 'watchAddress', 'xfp',
  'firmwareVersion', 'trezorDerivationType',
];

/** How long a Bitcoin login waits for its catch-up before it opens the dashboard anyway. */
export const BTC_LOGIN_CATCH_UP_WAIT_MS = 8_000;

/**
 * True when a login keeps walletStore's data rather than emptying it: the worker has started again
 * (no wallet instance yet) and the store was restored for this same Cardano wallet. Its bulk fields
 * were restored only under this wallet's id, and login reads every field back from the wallet's
 * database. Any other case is cleared as a switch, as before: a different wallet (a logout or switch
 * empties `loggedWallet` first), and other chains, whose history lives only in the store and whose
 * sync resumes from a cursor that may be ahead of what the store last wrote (the wipe is what sends
 * Bitcoin back to a full catch-up then: sync.service resetStaleBitcoinCheckpoint).
 */
export function keepsRestoredWallet(current: WalletBg | null, wallet: { id?: unknown; chain?: unknown }): boolean {
  const restored = walletStore.loggedWallet as { id?: unknown; chain?: unknown } | null;
  return current === null
    && restored != null
    && typeof wallet.id === 'number'
    && restored.id === wallet.id
    && wallet.chain === Blockchain.CARDANO
    && restored.chain === Blockchain.CARDANO;
}

/**
 * WalletManager service to handle wallet login/logout and lifecycle management
 * Provides centralized management of wallet instances with proper cleanup
 */
export class WalletManager {
  private static instance: WalletManager;
  private walletBg: WalletBg | null = null;
  private currentWalletId: number | null = null;
  private pendingSyncPromise: Promise<void> | null = null;
  // A library click can race the worker's automatic login after a restart.
  // Join that wallet's existing initialization instead of starting it twice.
  private readonly pendingLogins = new Map<number, Promise<WalletBg | null>>();
  // Cross-device signing bridge handles (null unless the feature flag is on).
  private crossDevice: ReturnType<typeof bootstrapCrossDeviceSigning> = null;
  // Per-wallet remote-signing settings (trust list + policy), loaded on login.
  // The bootstrap's trust predicates read this live, so trust/untrust/policy
  // changes take effect without a re-bootstrap.
  private remoteSigning: RemoteSigningSettings = defaultRemoteSigningSettings();
  // The wallet whose settings `remoteSigning` was READ from, or null: nothing read yet, or the
  // read failed and `remoteSigning` holds the disabled defaults, which say nothing about the rule.
  private remoteSigningReadFor: number | null = null;
  // Stable relay-auth identity for this browser install (persisted), so pins made
  // by a sibling device survive a re-login instead of churning every session.
  private crossDeviceIdentity: StoredDeviceIdentity | null = null;
  // Cached wallet-control proof for the CURRENT wallet, produced once at enable
  // time (needs auth) and re-sent on every DEVICE_REGISTER via getProof.
  private crossDeviceProof: DeviceRegisterProof | null = null;
  // Relay contract §5.5: the relay answered our DEVICE_REGISTER with proofStatus
  // absent/invalid. Surfaces the A1 re-confirm prompt until a fresh proof is produced.
  private xdevProofRejected = false;
  // The logged-in wallet as a DEVICE_CHALLENGE names it (stake address + wire
  // network). A challenge for any other wallet is never signed (§5.2).
  private xdevWallet: XdevWallet | null = null;
  // Per-SOCKET registration state (contract §5.2, G1): the relay's latest challenge,
  // the dedupe of "one signed frame per challenge" and the 5 s legacy fallback. It
  // lives here and not in the bridge because the bridge is rebuilt on every
  // remote-signing toggle and is null while the feature is off, whereas the
  // challenge arrives on every SUBSCRIBE regardless. Every DEVICE_REGISTER goes
  // through xdevSession.register().
  private readonly xdevSession: RegistrationSession = createRegistrationSession({
    wallet: () => this.xdevWallet,
    bridge: () => this.crossDevice,
    isConnected: () => webSocketService.isConnected(),
    log: (m) => debugLog('🔗', m),
  });
  // Last device paired via QR scan, for the settings dialog's success poll. Set by
  // handlePairConfirm on a successful pin; cleared on read (getPairingStatus) so a
  // reopen never re-fires a stale success.
  private lastPairedDevice: { deviceId: string; label: string; at: number } | null = null;

  // Mutex declarations for sync operations
  public tipMutex = withTimeout(new Mutex(), 2 * 60_000);
  // public syncMutex = withTimeout(new Mutex(), 2 * 60_000);

  private constructor() {}

  /**
   * Get a singleton instance of WalletManager
   */
  static getInstance(): WalletManager {
    if (!WalletManager.instance) {
      WalletManager.instance = new WalletManager();
    }
    return WalletManager.instance;
  }

  /**
   * Get the current wallet background instance
   * @returns WalletBg instance or null if not logged in
   */
  getWalletBg(): WalletBg | null {
    return this.walletBg;
  }

  /**
   * Login and Restore with a wallet
   * @param wallet - Wallet data to login with
   * @returns WalletBg instance or null if failed
   */
  async restore(requested): Promise<WalletBg | null> {
    debugLog('WalletManager: Starting restore process');
    LoadingState.setText('Restoring wallet instance...');
    LoadingState.setLoading(true);

    try {
      const wallet = await this.resolveGroupSecrets(requested);
      // Clean up an existing wallet if different. On a SWITCH, only clear the
      // outgoing wallet's MPC caches (logout(false)) — the incoming wallet's key
      // may already be reconstructed (auth-then-switch) and must survive.
      if (this.walletBg && this.currentWalletId !== wallet.id) {
        await this.logout(false, secretsWalletId(wallet));
      }

      // Create a new wallet instance if needed
      if (!this.walletBg || this.currentWalletId !== wallet.id) {
        debugLog('Creating new WalletBg instance for wallet:', wallet.id);

        // Clear wallet store data immediately to prevent cross-wallet contamination
        WalletStore.clearForWalletSwitch();
        TapToolsStore.clear();

        const walletBg: WalletBg = new WalletBg(wallet);
        WalletStore.setLoggedWallet({
          id: walletBg.id,
          name: walletBg.name,
          icon: walletBg.icon,
          type: walletBg.type,
          theme: walletBg.theme,
          order: walletBg.order,
          chain: walletBg.chain,
          network: walletBg.network,
          addressType: walletBg.addressType,
          publicKey: walletBg.publicKey,
          accountIndex: walletBg.accountIndex,
          parentWalletId: walletBg.parentWalletId,
          secretsWalletId: walletBg.secretsWalletId,
          provider: walletBg.provider,
          encryptedPrivateKey: walletBg.encryptedPrivateKey,
          passwordLastUpdate: walletBg.passwordLastUpdate,
          userId: walletBg?.userId,
          encryptedMnemonic: walletBg?.encryptedMnemonic,
          baseAddress: walletBg.baseAddress,
          stakeAddress: walletBg.stakeAddress,
          token: walletBg.token,
          btSupported: walletBg.btSupported,
          xfp: walletBg.xfp,
          firmwareVersion: walletBg.firmwareVersion,
          trezorDerivationType: walletBg.trezorDerivationType,
          // PRF encryption fields
          encryptionMethod: walletBg.encryptionMethod,
          prfEncryptedPrivateKey: walletBg.prfEncryptedPrivateKey,
          prfEncryptedMnemonic: walletBg.prfEncryptedMnemonic,
          webAuthnCredentialId: walletBg.webAuthnCredentialId,
          mpcPrfSaltId: walletBg.mpcPrfSaltId,
        });

        // MPC wallets: lock when the reconstructed root key isn't cached this
        // session (see login()), so restore/switch never exposes an MPC wallet
        // without a fresh unlock (Google + passkey/spending password).
        if (wallet.encryptionMethod === 'mpc') {
          WalletStore.setLocked(!mpcSessionCache.get(secretsWalletId(wallet)));
        }

        await this.recheckBackup(wallet.id);
        await this.completePreviewMove(wallet.id);
        LoadingState.setText('Restoring wallet...');
        // Set currentWalletId BEFORE initializeWallet: it loads THIS wallet's
        // remote-signing settings via loadRemoteSigningSettings(currentWalletId). If the
        // id isn't set yet, the load is skipped and the pinned devices + enable state
        // come back empty on every restart (and a wallet switch would leak the prior
        // wallet's trust list). The catch below resets it to null on failure.
        this.currentWalletId = wallet.id;
        await this.initializeWallet(walletBg);

        this.walletBg = walletBg;
        if (!walletStore.isLocked) void activateMidnightPrivateSession(walletBg.id, walletBg.network).catch(() => {});

        // A restore can still open the last complete cache while the server is offline.
        await walletBg.syncService.resync().catch(error => debugLog('Restore refresh failed', error));

        LoadingState.setText('Wallet ready');

        // Initialize lastActivityTimestamp for auto-lock functionality
        await this.initializeLastActivityTimestamp(wallet.id);

        debugLog('Wallet login successful for wallet:', wallet.id);
        return walletBg;
      }
      return this.walletBg;
    } catch (error) {
      LoadingState.setText('Wallet initialization failed');
      console.error('Error during wallet login:', error);
      await this.logout();
      throw error;
    }
  }

  /**
   * The record to log in with. Its keys, account and secrets come from the stored
   * record, never from the object passed in: at a worker start that is the copy
   * hydrated from chrome.storage.local, which any content script can rewrite. An
   * account added under another record stores no secrets and takes its account
   * #0's (withGroupSecrets). A wallet with no stored record is logged in as given.
   */
  private async resolveGroupSecrets(wallet) {
    const { getAllWallets } = await import('@/db/gero-db');
    const wallets = await getAllWallets();
    const stored = wallets[wallet?.id];
    if (!stored) return wallet;
    const record = { ...wallet, ...stored };
    for (const field of [...GROUP_SECRET_FIELDS, ...RECORD_IDENTITY_FIELDS]) {
      if (!(field in stored)) delete record[field];
    }
    // Also sets secretsWalletId from the stored records, whatever the object said.
    return withGroupSecrets(record, wallets);
  }

  /**
   * A Midnight wallet stamped by the GeroWalletDatabase v17 upgrade goes back to
   * "backup required" (#1333). Awaited after the WalletBg is built and before it
   * initializes, so the config loader reads the reset flag and no task outlives
   * the login. Never throws: a failure keeps the stamp for the next login.
   */
  private async recheckBackup(walletId: number): Promise<void> {
    try {
      const { applyPendingBackupRecheck } = await import('@/db/gero-db');
      if (await applyPendingBackupRecheck(walletId)) {
        debugLog('WalletManager: recovery phrase backup is pending again');
      }
    } catch (error) {
      debugLog('WalletManager: backup recheck deferred:', error);
    }
  }

  /**
   * A Midnight wallet the GeroWalletDatabase v18 upgrade moved from Stagenet to
   * Preview drops the old chain's local state before it starts, so it syncs
   * Preview from empty (midnightPreviewMoveCleanup.ts). Awaited before the
   * wallet initializes, like the backup recheck. Never throws: a failure keeps
   * the stamp for the next login.
   */
  private async completePreviewMove(walletId: number): Promise<void> {
    try {
      const { getDb } = await import('@/db/gero-db');
      if (await applyPendingPreviewMove(await getDb(), walletId)) {
        debugLog('WalletManager: Midnight wallet moved from Stagenet to Preview');
      }
    } catch (error) {
      debugLog('WalletManager: Stagenet to Preview cleanup deferred:', error);
    }
  }

  /**
   * Login with a wallet
   * @param wallet - Wallet data to log in with
   * @returns WalletBg instance or null if failed
   */
  /**
   * @param options.requireUnlock - Log the wallet in LOCKED (the background's
   *   LOGIN decides this: a locked or logged-out session is never unlocked by a
   *   LOGIN alone). The lock is set before the wallet becomes the logged one.
   */
  async login(wallet, options: { requireUnlock?: boolean } = {}): Promise<WalletBg | null> {
    const requireUnlock = options.requireUnlock === true;
    const pending = this.pendingLogins.get(wallet.id);
    if (pending) {
      const joined = await pending;
      if (joined && requireUnlock) WalletStore.setLocked(true);
      return joined;
    }
    const operation = this.loginWallet(wallet, requireUnlock);
    this.pendingLogins.set(wallet.id, operation);
    try {
      return await operation;
    } finally {
      this.pendingLogins.delete(wallet.id);
    }
  }

  private async loginWallet(requested, requireUnlock = false): Promise<WalletBg | null> {
    // Do not raise transient flags for a wallet that is already initialized.
    // An in-flight initialization is joined by login() before reaching here.
    if (this.walletBg && this.currentWalletId === requested.id) {
      if (requireUnlock) WalletStore.setLocked(true);
      return this.walletBg;
    }

    debugLog('WalletManager: Starting login process');
    // Set syncing flag BEFORE setLoggedWallet — prevents router from navigating to dashboard
    WalletStore.setSyncing(true);
    LoadingState.setRestoring(true);
    LoadingState.setText('Creating wallet instance...');
    LoadingState.setLoading(true);

    try {
      const wallet = await this.resolveGroupSecrets(requested);
      // Clean up an existing wallet if different. On a SWITCH, only clear the
      // outgoing wallet's MPC caches (logout(false)) — the incoming wallet's key
      // may already be reconstructed (auth-then-switch) and must survive.
      if (this.walletBg && this.currentWalletId !== wallet.id) {
        await this.logout(false, secretsWalletId(wallet));
      }

      // Create a new wallet instance if needed
      if (!this.walletBg || this.currentWalletId !== wallet.id) {
        // Clear wallet store data immediately to prevent cross-wallet contamination, unless the
        // worker is starting again with this same wallet (keepsRestoredWallet).
        if (keepsRestoredWallet(this.walletBg, wallet)) WalletStore.resumeRestoredWallet();
        else WalletStore.clearForWalletSwitch();
        // NOTE: do NOT clear mpcSessionCache / mpcLoginShareCache here. Login runs
        // right AFTER UNLOCK_MPC_WALLET has populated them for THIS wallet, so
        // clearing here would wipe the just-established session (breaking signing
        // and forcing a fresh Google sign-in on the next unlock). Both caches are
        // keyed by walletId and the OUTGOING wallet is cleared by logout() above
        // on a switch, so there is no cross-wallet leakage to defend against here.
        TapToolsStore.clear();
        const walletBg = new WalletBg(wallet);

        // Locked BEFORE it becomes the logged wallet, so it is never shown or
        // served unlocked in between (the switch's logout above cleared the lock).
        if (requireUnlock && wallet.encryptionMethod !== 'mpc') WalletStore.setLocked(true);

        WalletStore.setLoggedWallet({
          id: walletBg.id,
          name: walletBg.name,
          icon: walletBg.icon,
          type: walletBg.type,
          theme: walletBg.theme,
          order: walletBg.order,
          chain: walletBg.chain,
          network: walletBg.network,
          addressType: walletBg.addressType,
          publicKey: walletBg.publicKey,
          accountIndex: walletBg.accountIndex,
          parentWalletId: walletBg.parentWalletId,
          secretsWalletId: walletBg.secretsWalletId,
          provider: walletBg.provider,
          encryptedPrivateKey: walletBg.encryptedPrivateKey,
          passwordLastUpdate: walletBg.passwordLastUpdate,
          userId: walletBg?.userId,
          encryptedMnemonic: walletBg?.encryptedMnemonic,
          baseAddress: walletBg.baseAddress,
          stakeAddress: walletBg.stakeAddress,
          token: walletBg.token,
          btSupported: walletBg.btSupported,
          xfp: walletBg.xfp,
          firmwareVersion: walletBg.firmwareVersion,
          trezorDerivationType: walletBg.trezorDerivationType,
          // PRF encryption fields
          encryptionMethod: walletBg.encryptionMethod,
          prfEncryptedPrivateKey: walletBg.prfEncryptedPrivateKey,
          prfEncryptedMnemonic: walletBg.prfEncryptedMnemonic,
          webAuthnCredentialId: walletBg.webAuthnCredentialId,
          mpcPrfSaltId: walletBg.mpcPrfSaltId,
        });

        // MPC wallets: the reconstructed root key lives only in mpcSessionCache.
        // If it's absent (e.g. switching to this wallet from the picker, or a fresh
        // session), LOCK so the unlock flow (Google + passkey/spending password)
        // runs before any access — otherwise a switch would silently expose the
        // wallet with no re-authentication. If the key IS present (the options
        // pre-login unlock reconstructed it before sending LOGIN), stay unlocked.
        if (wallet.encryptionMethod === 'mpc') {
          WalletStore.setLocked(!mpcSessionCache.get(secretsWalletId(wallet)));
        }

        await this.recheckBackup(wallet.id);
        await this.completePreviewMove(wallet.id);
        LoadingState.setText('Initializing wallet...');

        // Check if this is a first-time restore (no cached data).
        // - Cardano uses its own sync table (getLastSyncInfo).
        // - Midnight doesn't use the Cardano sync table → skip.
        // - BTC needs it only when syncing via gero-sync (Phase-5 default):
        //   connect() returns before data arrives, so we must block login on the
        //   WS catch-up like Cardano — otherwise the dashboard flashes a zero
        //   balance until the async onSync lands. BTC on the poller fallback
        //   (kill-switch off) seeds synchronously in initializeWallet and has no
        //   WS catch-up to await, so keep it out of the waitForSync path.
        const btcWsForRestore =
          walletBg.chain === Blockchain.BITCOIN && (await this.isBitcoinGeroSyncEnabled());
        const useSyncInfo =
          (walletBg.chain !== Blockchain.BITCOIN &&
            walletBg.chain !== Blockchain.MIDNIGHT) ||
          btcWsForRestore;
        const lastSyncInfo = useSyncInfo ? await walletBg.getLastSyncInfo() : {};
        const isFirstRestore = !lastSyncInfo;
        // A Bitcoin wallet's store was emptied above (clearForWalletSwitch: its history lives only
        // in the store), so every login, not only the first, has nothing to show until the
        // catch-up lands. Wait for it too, or the dashboard opens on an empty wallet and fills a
        // moment later; but only up to BTC_LOGIN_CATCH_UP_WAIT_MS, so a slow server never holds
        // the login screen (the catch-up then finishes on the dashboard).
        const waitsForBitcoinCatchUp = !isFirstRestore && btcWsForRestore;

        // If first restore, prepare sync promise BEFORE connecting WebSocket (avoids race)
        if (isFirstRestore || waitsForBitcoinCatchUp) {
          webSocketService.pauseSyncCheck();
          this.pendingSyncPromise = webSocketService.waitForSync();
        }

        // Set currentWalletId BEFORE initializeWallet: it loads THIS wallet's
        // remote-signing settings via loadRemoteSigningSettings(currentWalletId). If the
        // id isn't set yet, the load is skipped and the pinned devices + enable state
        // come back empty on every restart (and a wallet switch would leak the prior
        // wallet's trust list). The catch below resets it to null on failure.
        this.currentWalletId = wallet.id;
        await this.initializeWallet(walletBg);

        this.walletBg = walletBg;

        // Wait for gero-sync catch-up to complete on first restore
        if (isFirstRestore && this.pendingSyncPromise) {
          const startTime = Date.now();
          LoadingState.setProgress(5);
          LoadingState.setText('Restoring wallet data...');
          await this.pendingSyncPromise;
          this.pendingSyncPromise = null;
          webSocketService.resumeSyncCheck();
          const elapsed = Date.now() - startTime;
          if (elapsed < 1500) {
            await new Promise(r => setTimeout(r, 1500 - elapsed));
          }
          LoadingState.setProgress(0);
        } else if (waitsForBitcoinCatchUp && this.pendingSyncPromise) {
          const caughtUp = this.pendingSyncPromise;
          this.pendingSyncPromise = null;
          // Resumed only while this wallet is still the logged one: a logout or a switch in the
          // meantime has its own sync check, which a late catch-up must not restart.
          void caughtUp.then(() => { if (this.walletBg === walletBg) webSocketService.resumeSyncCheck(); });
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            caughtUp,
            new Promise<void>(done => { timer = setTimeout(done, BTC_LOGIN_CATCH_UP_WAIT_MS); }),
          ]);
          clearTimeout(timer);
        }

        // Clear syncing/restoring — allows router + WalletsListLogin to navigate
        WalletStore.setSyncing(false);
        LoadingState.setRestoring(false);
        LoadingState.setText('Wallet ready');

        // Initialize lastActivityTimestamp for auto-lock functionality
        await this.initializeLastActivityTimestamp(wallet.id);

        debugLog('Wallet login successful for wallet:', wallet.id);
        return walletBg;
      }

      return this.walletBg;
    } catch (error) {
      LoadingState.setText('Wallet initialization failed');
      console.error('Error during wallet login:', error);
      await this.logout();
      throw error;
    } finally {
      WalletStore.setSyncing(false);
      LoadingState.setRestoring(false);
      LoadingState.setLoading(false);
    }
  }

  /**
   * Initialize wallet instance with all necessary data and services
   * @param walletBg - WalletBg instance to initialize
   */
  private async initializeWallet(walletBg: WalletBg): Promise<void> {
    LoadingState.setText('Setting up wallet address...');
    const promises = [];

    // The previous worker's Midnight record, kept aside for a Midnight wallet's
    // first reset after a restart (midnightStore.ts), has no use for another chain.
    if (walletBg.chain !== Blockchain.MIDNIGHT) {
      void import('@/stores/midnightStore').then(({ midnightActions }) => midnightActions.releaseBootRecord()).catch(() => undefined);
    }

    LoadingState.setText('Loading blockchain data...');

    // Phase-5 cutover: BTC syncs via gero-sync WS by default. The Esplora poller is
    // the kill-switch fallback (flag explicitly false). Resolve once and reuse for
    // init seeding, the WS connect, and the periodic-sync guard below.
    const btcWsEnabled =
      walletBg.chain === Blockchain.BITCOIN && (await this.isBitcoinGeroSyncEnabled());

    // Chain-specific initialization
    if (walletBg.chain === Blockchain.BITCOIN) {
      // Bitcoin wallet initialization
      debugLog(`🔶 Initializing Bitcoin wallet (gero-sync WS: ${btcWsEnabled ? 'on' : 'off — poller fallback'})`);
      LoadingState.setText('Loading Bitcoin wallet...');

      if (!btcWsEnabled) {
        // Fallback only: seed the store from the Esplora poller. When WS is enabled
        // (default) the gero-sync catch-up loads UTxOs/txs after connect() below.
        // A failed read does not stop the login: the periodic poll reads again.
        await walletBg.loadBitcoinWatchDepth();
        await walletBg.syncBitcoinWalletComplete();
      }

      // Load wallet-specific data
      promises.push(
        walletBg.loadConfig(),
        walletBg.loadContacts(),
        walletBg.loadConnectedDapps()
      );
    } else if (walletBg.chain === Blockchain.MIDNIGHT) {
      // Midnight wallet initialization. Cardano-specific (genesis, epoch params,
      // assets, rewards) is skipped — Midnight runs through a separate
      // SDK + indexer. Addresses were derived at wallet creation/restore
      // and stored on the wallet record; here we hydrate midnightStore and
      // open the gero-sync WebSocket against the unshielded address.
      debugLog('🌙 Initializing Midnight wallet');
      LoadingState.setText('Loading Midnight wallet...');

      // Hydrate midnightStore with the persisted addresses so the dashboard
      // (MidnightHoldingsTable, ReceiveDialog) can render immediately.
      const { midnightActions } = await import('@/stores/midnightStore');
      let addresses: {
        unshielded: string;
        shielded: string;
        dust: string;
        publicKeyHex?: string;
        addressHex?: string;
        zswapViewingKey?: string;
        cardanoXpub?: string;
        cardanoBaseAddress?: string;
        cardanoStakeAddress?: string;
        cardanoPaymentKeyHashHex?: string;
      } = { unshielded: '', shielded: '', dust: '' };
      try {
        const parsed = walletBg.publicKey ? JSON.parse(walletBg.publicKey) : null;
        if (parsed && typeof parsed === 'object') {
          addresses = {
            unshielded: parsed.unshielded ?? '',
            shielded: parsed.shielded ?? '',
            dust: parsed.dust ?? '',
            publicKeyHex: parsed.publicKeyHex,
            addressHex: parsed.addressHex,
            zswapViewingKey: parsed.zswapViewingKey,
            cardanoXpub: parsed.cardanoXpub,
            cardanoBaseAddress: parsed.cardanoBaseAddress,
            cardanoStakeAddress: parsed.cardanoStakeAddress,
            cardanoPaymentKeyHashHex: parsed.cardanoPaymentKeyHashHex,
          };
        }
      } catch (e) {
        debugLog('🌙 Failed to parse Midnight addresses from wallet record:', e);
      }
      midnightActions.setActive(addresses);

      // Open the gero-sync WebSocket bridge for this Midnight wallet. The
      // service translates SYNC / CATCH_UP_COMPLETE / ROLLBACK / FORCE_RESYNC
      // into midnightStore actions. Skip if the address derivation failed.
      if (addresses.unshielded) {
        // Unshielded data only. The shielded viewing key never goes to
        // gero-sync: it would let the server read every incoming shielded
        // note of this wallet, and private balances already come from the
        // on-device private sync (midnightPrivateSyncSession).
        midnightSyncService.start(walletBg.network, addresses, 0);
      } else {
        debugLog('🌙 Skipping gero-sync subscribe: no unshielded address on wallet record');
      }

      promises.push(
        walletBg.loadConfig(),
        walletBg.loadContacts(),
        walletBg.loadConnectedDapps()
      );
    } else {
      // Cardano wallet initialization (existing logic)
      walletBg.loadGenesis();

      const promises2 = [];
      promises2.push(
        walletBg.loadAssets(),
        walletBg.loadEpochParams(),
        // The key range an earlier worker grew to: the UTxO partition below and the SUBSCRIBE
        // read it. Without it every worker start grew it again and re-read the whole history.
        walletBg.loadCredentialRange()
      );
      if (networks.resolveStakingSupport(walletBg.chain, walletBg.network)) {
        promises2.push(
          walletBg.loadRewards()
        );
      }
      await Promise.all(promises2);

      LoadingState.setText('Loading wallet data...');

      // Load holdings from cached UTxOs, keys and account immediately — no need to wait for
      // transactions or gero-sync. The cached account keeps the balance/empty-state showing the
      // last-known value on login instead of flashing empty until the first sync.
      await Promise.all([
        // Arms the CIP-113 signing guard before any sign request can arrive.
        walletBg.loadProgrammableRefs(),
        walletBg.loadCachedKeys(),
        // Ordered, not parallel: `controlled_amount` is a stake-level total and the
        // CIP-113 locked share comes off it as the account enters the store, so the
        // partition has to be restored first. setAccount() re-derives when the order
        // is the other way round, but the synthesized lovelace token
        // does not — it would keep the locked ADA in the spendable figure.
        walletBg.loadCachedUtxos().then(() => walletBg.loadCachedAccount()),
      ]);

      promises.push(
        walletBg.loadConfig(),
        walletBg.loadAccount(),
        walletBg.loadContacts(),
        walletBg.loadConnectedDapps(),
        walletBg.loadTransactions()
      );
    }

    const chain: string = Object.keys(Blockchain).find(key => Blockchain[key] === walletBg.chain);
    const network: string = Object.keys(Network).find(key => Network[key] === walletBg.network);
    let address: string;
    // MPC Google wallets are normal HD wallets — sync on the stake address like
    // any other wallet. Only legacy Google wallets sync on baseAddress.
    if (walletBg.isEnterpriseAddress() || (walletBg.type === WalletType.Google && walletBg.encryptionMethod !== 'mpc')) {
      address = walletBg.baseAddress;
    } else {
      address = walletBg.stakeAddress;
    }

    // --- WebSocket sync (replaces Ably) ---
    // Midnight uses its own bridge (midnightSyncService) — wired separately
    // once the SDK can produce the unshielded address required to subscribe.
    // Solana has its own Gero Sync branch below (SOLANA SUBSCRIBE, slot cursor), so it
    // never takes this Cardano path.
    if (walletBg.chain !== Blockchain.BITCOIN && walletBg.chain !== Blockchain.MIDNIGHT && walletBg.chain !== Blockchain.SOLANA) {
      const lastSyncInfo = await walletBg.getLastSyncInfo();
      const lastSyncedBlock = lastSyncInfo?.height || 0;

      // Seed the tip from this wallet's own sync checkpoint.
      //
      // logout() calls NetworkStore.reset(), which nulls the tip, and on Cardano
      // NOTHING else sets it until a payload arrives from gero-sync carrying a
      // block. For a wallet already AT the tip, gero-sync answers SUBSCRIBE with
      // nothing at all: measured across a wallet switch, the first inbound frame
      // was a SYNC_CHECK_OK 128.7 SECONDS after SUBSCRIBE. Until it landed the
      // network tooltip read "Last Sync: N/A, Epoch: N/A, Progress: 0.0%".
      //
      // The checkpoint on disk already holds every field setTip needs, and it is
      // the honest answer to "when did this wallet last sync" — it is the same
      // value the wallet just sent gero-sync as SUBSCRIBE's lastSyncedBlock. The
      // first real payload overwrites it. `time` is stored in unix SECONDS (see
      // setSync -> setLastSyncInfo(syncObject.block)), so it is scaled here the
      // way every other setTip call scales it.
      if (lastSyncInfo?.height) {
        NetworkStore.setTip({
          blockNo: lastSyncInfo.height,
          slot: lastSyncInfo.slot,
          hash: lastSyncInfo.hash,
          time: lastSyncInfo.time ? lastSyncInfo.time * 1000 : undefined,
          epoch: lastSyncInfo.epoch,
          epoch_slot: lastSyncInfo.epoch_slot || 0,
        });
      }

      // See subscriptionCredentials(): empty where CIP-113 is configured, so gero-sync
      // resolves by stake address and returns the stake-key-owned programmable-token UTxOs
      // too. The payment-key-owned ones sit under other reward addresses and are named
      // explicitly (empty where CIP-113 is off).
      const credentials = walletBg.subscriptionCredentials();
      const programmableAddresses = walletBg.programmableSubscriptionAddresses();

      // Cross-device signing bridge (ships DARK behind isCrossDeviceSigningEnabled).
      // Returns null and does nothing when the flag is off, so the handlers below
      // are unchanged and no relay message crosses the wire. When on, it wires the
      // WS transport and publishes a DEVICE_REGISTER for this device.
      // The flag is read from chrome.storage.local (mirrored by the UI's
      // featureFlagsStore) because the EventSource-based flag service cannot run in
      // this background service worker.
      // Per-wallet remote-signing settings (opt-in + trusted devices + policy).
      if (this.currentWalletId != null) {
        await this.loadRemoteSigning(this.currentWalletId);
      }
      if (!this.crossDeviceIdentity) {
        this.crossDeviceIdentity = await loadOrCreateDeviceIdentity();
      }
      // Load this device's cached wallet-control proof for this wallet (if produced).
      this.crossDeviceProof = await loadDeviceRegisterProof(
        this.crossDeviceIdentity.deviceId,
        walletBg.stakeAddress,
      );
      this.xdevProofRejected = false;
      // How the relay names this wallet in DEVICE_CHALLENGE (contract §5.2). Only
      // a challenge for exactly this wallet is ever signed.
      this.xdevWallet = walletBg.stakeAddress
        ? { stakeAddress: walletBg.stakeAddress, network: wireNetworkOf(walletBg.network) }
        : null;
      this.xdevSession.reset();
      const serverFlagOn = await this.isCrossDeviceSigningEnabled();
      this.crossDevice?.dispose();
      this.crossDevice = await this.createCrossDeviceBridge(serverFlagOn);

      webSocketService.connect(chain, network, address, lastSyncedBlock, {
        // Always a LIVE closure, never a static `undefined`. The socket outlives
        // the bridge, which is rebuilt when remote signing is toggled on/off after
        // login (reconfigureCrossDevice) WITHOUT a reconnect. Reading this.crossDevice
        // at call time routes inbound DEVICES/SIGN_* frames to whatever bridge exists
        // now (or a no-op when null). A conditional `undefined` here froze the handler
        // to the connect-time state, so enabling post-login left inbound frames
        // falling through to the "unknown type" branch (empty device registry).
        onCrossDeviceMessage: (raw: unknown) => {
          // The relay's per-SUBSCRIBE challenge (§5.2) is captured BEFORE the bridge
          // sees anything, so it is recorded even while the bridge is null (remote
          // signing off) and survives a bridge rebuild. Turning the feature on later
          // then registers signed with it instead of falling back to an unsigned frame.
          if (isDeviceChallenge(raw)) {
            this.xdevSession.onChallenge(raw);
            return;
          }
          this.crossDevice?.onCrossDeviceMessage(raw);
        },
        // Broadcast announcements: the feed's version number. The engine decides whether to read
        // the feed; nothing from the frame is trusted or shown.
        onAnnouncements: (seq: unknown) => announcementHooks.feedChanged(seq),
        // A new socket (connect and every reconnect): every earlier challenge is
        // gone. Sends nothing itself. The relay's DEVICE_CHALLENGE triggers the one
        // signed registration; only if none arrives within 5 s does the legacy
        // unsigned frame go out (relay in mode `off`, or older than contract §5).
        // The bridge outlives the socket: what the relay said about the previous
        // socket's registration (accepted, refused) is gone with that socket.
        onSocketOpen: () => {
          this.crossDevice?.onSocketOpen();
          this.xdevSession.onSocketOpen();
        },
        onSync: async (data: WsSyncMessage, rebuildCurrent) => {
          await this.tipMutex.runExclusive(async () => {
            if (rebuildCurrent) await walletBg.syncService.applyHistory(data, rebuildCurrent);
            else await walletBg.syncService.setSync(data);
          });
        },
        onRollback: async (data: WsSyncMessage) => {
          debugLog('Rollback received:', data);
          const rollbackToSlot = data['rollbackToSlot'];
          const rollbackToHeight = data['rollbackToHeight'];
          if (typeof rollbackToSlot === 'number') {
            await walletBg.syncService.handleRollback(rollbackToSlot,
              typeof rollbackToHeight === 'number' ? rollbackToHeight : undefined);
          }
        },
        onForceResync: async () => {
          await walletBg.syncService.resync().catch(error => debugLog('Force resync failed', error));
        },
      }, credentials, undefined, undefined, programmableAddresses);
    } else if (btcWsEnabled) {
      // ── Bitcoin via gero-sync (Phase 5: default path) ────────────────────────
      // BTC rides the SAME WS state machine Cardano uses, subscribing with the
      // derived address set instead of a stake address. Catch-up loads UTxOs/txs
      // (applyBitcoinSync), reorgs are handled by handleBitcoinRollback, and the
      // Esplora poller does NOT run in this mode. Flip the kill-switch
      // (isBitcoinGeroSyncEnabled=false) to fall back to the poller.
      // A set grown in an earlier session is subscribed whole from the start.
      await walletBg.loadBitcoinWatchDepth();
      const btcAddressSet = walletBg.deriveBitcoinAddressSet();
      let btcLastSyncedHeight = 0;
      try {
        btcLastSyncedHeight = await walletBg.syncService.resetStaleBitcoinCheckpoint();
      } catch {
        btcLastSyncedHeight = 0;
      }
      // Found silent payment addresses, and the scan request while receiving is on. The
      // scan key reaches the socket here and nowhere else (silentPaymentStore.ts)
      const btcSilentPayments = await walletBg.silentPaymentSubscribeExtras().catch(() => ({}));
      debugLog(
        `🔶 [BTC gero-sync] connecting dual-run: anchor=${btcAddressSet.anchor} ` +
        `addresses=${btcAddressSet.addresses.length} lastSyncedHeight=${btcLastSyncedHeight}`
      );
      webSocketService.connect(
        chain,
        network,
        btcAddressSet.anchor,
        btcLastSyncedHeight,
        {
          onSync: async (data: WsSyncMessage) => {
            // Phase 3: apply transactions/utxos/tip to WalletStore via the BTC
            // analog of setSync. Serialized under tipMutex (same as Cardano) so
            // concurrent SYNC/SYNC_CHECK_OK applies don't race on setUtxos.
            // websocket.service already re-tags CATCH_UP_COMPLETE / SYNC_CHECK_OK
            // to type:'SYNC' and combines catch-up batches upstream.
            await this.tipMutex.runExclusive(async () => {
              await walletBg.syncService.applyBitcoinSync(data);
            });
          },
          // Broadcast announcements reach every session, whatever its chain.
          onAnnouncements: (seq: unknown) => announcementHooks.feedChanged(seq),
          onRollback: async (data: WsSyncMessage) => {
            // Phase 4: height-based BTC rollback. Serialized under tipMutex so it can't
            // race a concurrent SYNC apply. `rollback_to_height` is snake_case (BTC-specific).
            debugLog('🔶 [BTC gero-sync] ROLLBACK received:', { height: data['rollback_to_height'] });
            if (data['rollback_to_height'] !== undefined) {
              const rollbackTo = data['rollback_to_height'] as number;
              await this.tipMutex.runExclusive(async () => {
                await walletBg.syncService.handleBitcoinRollback(rollbackTo);
              });
              // The rollback height is the cursor now (gero-sync docs/bitcoin-wire.md):
              // a SYNC_CHECK must not keep claiming the dropped blocks.
              if (typeof rollbackTo === 'number' && rollbackTo >= 0) {
                webSocketService.lowerLastSyncedBlock(rollbackTo);
                // The silent payment cursor too: the blocks above are scanned again
                await lowerSilentPaymentCursor(walletBg.id, rollbackTo).catch(() => undefined);
                await this.refreshSilentPayments(walletBg, false);
              }
            }
          },
          // Silent payment outputs found with the scan key: each is checked against the
          // wallet's spend key before it is kept (silentPaymentStore.ts); a new address is
          // watched from the next SUBSCRIBE, sent now so its coins and history arrive
          onSilentPaymentOutputs: async (data: Record<string, unknown>) => {
            const applied = await applySilentPaymentOutputs(walletBg.id, data);
            if (applied.refused) debugLog(`🔶 [BTC gero-sync] SP_OUTPUTS: ${applied.refused} output(s) refused`);
            if (applied.full) debugLog('🔶 [BTC gero-sync] SP_OUTPUTS: found-output store full, cursor held');
            await this.refreshSilentPayments(walletBg, applied.added.length > 0);
          },
          onSilentPaymentStatus: (status: string) => debugLog(`🔶 [BTC gero-sync] SP_STATUS ${status}`),
          // A failed server read: keep the last complete data, the server retries.
          onIncomplete: () => debugLog('🔶 [BTC gero-sync] BTC_INCOMPLETE: keeping last complete data'),
          onError: (code: string) => debugLog(`🔶 [BTC gero-sync] SUBSCRIBE refused: ${code}`),
          onForceResync: async () => {
            // Phase 4: deep reorg (beyond the server's window). Clear in-memory state,
            // reset the checkpoint to 0, and resubscribe from scratch (BTC branch of
            // resubscribe re-sends the address set).
            debugLog('🔶 [BTC gero-sync] FORCE_RESYNC — clearing and resubscribing');
            webSocketService.pauseSyncCheck();
            try {
              await walletBg.syncService.handleBitcoinForceResync();
              const syncPromise = webSocketService.waitForSync();
              webSocketService.resubscribe(0);
              await syncPromise;
            } finally {
              webSocketService.resumeSyncCheck();
            }
          },
        },
        undefined, // no Cardano credentials for BTC
        btcAddressSet.addresses,
        undefined,
        undefined,
        btcSilentPayments,
      );
    } else if (walletBg.chain === Blockchain.SOLANA) {
      // ── Solana via gero-sync (docs/solana-wire.md) ──────────────────────────
      // Same WS state machine: SUBSCRIBE by the account's base58 address with the
      // persisted slot cursor. websocket.service re-tags CATCH_UP_COMPLETE /
      // SYNC_CHECK_OK as SYNC; applySolanaSync keeps the cursor at the newest
      // delivered slot. Confirmed slots don't roll back, so there is no ROLLBACK.
      let solanaCursor = 0;
      try {
        const lastSyncInfo = await walletBg.getLastSyncInfo();
        if (lastSyncInfo && !Array.isArray(lastSyncInfo)) {
          solanaCursor = (lastSyncInfo as { height?: number }).height || 0;
        }
      } catch {
        solanaCursor = 0;
      }
      debugLog(`◎ [SOL gero-sync] connecting: address=${walletBg.baseAddress} cursor=${solanaCursor}`);
      webSocketService.connect(
        chain,
        network,
        walletBg.baseAddress,
        solanaCursor,
        {
          onSync: async (data: WsSyncMessage) => {
            await this.tipMutex.runExclusive(async () => {
              await walletBg.syncService.applySolanaSync(data);
            });
          },
          onAnnouncements: (seq: unknown) => announcementHooks.feedChanged(seq),
          onForceResync: async () => {
            // A devnet reset (the tip really went backwards): drop the history, rewind the
            // cursor to 0 and subscribe again from scratch.
            debugLog('◎ [SOL gero-sync] FORCE_RESYNC — clearing and resubscribing');
            webSocketService.pauseSyncCheck();
            try {
              await this.tipMutex.runExclusive(async () => {
                await walletBg.syncService.handleSolanaForceResync();
              });
              const syncPromise = webSocketService.waitForSync();
              webSocketService.resubscribe(0);
              await syncPromise;
            } finally {
              webSocketService.resumeSyncCheck();
            }
          },
        },
      );
    } else {
      // Reached by Midnight (its own sync path) and by BTC with the gero-sync
      // kill-switch off (the Esplora poller — seeded above + periodic sync below —
      // is the sync source). Neither uses the Cardano gero-sync WS.
      if (walletBg.chain === Blockchain.BITCOIN) {
        debugLog('🔶 [BTC] gero-sync kill-switch off — using Esplora poller');
      } else {
        debugLog(`Skipping Cardano gero-sync WebSocket for ${walletBg.chain} wallet`);
      }
    }

    // Wait for all initialization promises to complete
    LoadingState.setText('Initializing wallet...');
    await Promise.all(promises);

    LoadingState.setText('Wallet initialization complete');

    // Start the Esplora periodic poll ONLY in kill-switch mode. With WS enabled
    // (default) gero-sync pushes updates, so the poller stays off.
    if (walletBg.chain === Blockchain.BITCOIN && !btcWsEnabled) {
      debugLog('🔄 Starting Bitcoin periodic sync (poller fallback)...');
      walletBg.startBitcoinPeriodicSync();
    }

    // OPTIMIZATION: Load non-critical data in background after wallet is ready
    // This improves perceived performance by not blocking the login flow
    // Swap tokens (~17ms), blacklist policies (~9ms), BringCache (~349ms)
    setTimeout(async () => {
      if (networks.resolveSwapSupport(walletBg.chain, walletBg.network)) {
        // Load swap tokens first - this provides verification status
        await TokenMetadataStore.loadTokens().catch(err => console.warn('Failed to load swap tokens:', err));

        // Re-resolve assets after swap tokens are loaded to update verified status
        const utxos = walletStore.utxos;
        if (utxos && utxos.length > 0) {
          walletBg.setAssets(utxos as Cardano.Utxo[]);
        }

        TokenMetadataStore.loadBlacklistPolicies().catch(err => console.warn('Failed to load blacklist policies:', err));
      }
    }, 100); // Small delay to ensure wallet is fully initialized
  }

  /**
   * Puts the logged Bitcoin wallet's silent payment state into the socket (found addresses and the
   * scan request), and SUBSCRIBEs again when `resubscribe` (receiving just turned on, or a new
   * found address to watch). Only for the wallet the socket serves.
   */
  async refreshSilentPayments(walletBg: WalletBg, resubscribe: boolean): Promise<void> {
    if (walletBg.chain !== Blockchain.BITCOIN || this.getWallet() !== walletBg) return;
    const extras = await walletBg.silentPaymentSubscribeExtras().catch(() => null);
    if (!extras) return;
    webSocketService.setBitcoinExtraAddresses(extras.extraAddresses ?? []);
    webSocketService.setSilentPayments(extras.silentPayments ?? null);
    if (resubscribe && webSocketService.isConnected()) {
      webSocketService.resubscribe(webSocketService.getLastSyncedBlock());
    }
  }

  /**
   * Every wallet's MPC session (an explicit logout), or the outgoing wallet's (a
   * switch). Sessions are keyed by the record holding the secrets, which the
   * accounts of one wallet share, so a switch between them keeps it.
   */
  private async clearMpcCaches(clearAll: boolean, keepMpcSessionOf?: number): Promise<void> {
    if (clearAll) {
      mpcSessionCache.clearAll();
      await mpcLoginShareCache.clearAll();
      return;
    }
    if (this.currentWalletId === null) return;
    const outgoing = this.walletBg ? secretsWalletId(this.walletBg) : this.currentWalletId;
    if (outgoing === keepMpcSessionOf) return;
    mpcSessionCache.clear(outgoing);
    await mpcLoginShareCache.clear(outgoing);
  }

  /**
   * Logout current wallet and cleanup all resources
   */
  // `clearAllMpcCaches` is true for an explicit logout (wipe every wallet's MPC
  // session), but the internal logout that `login()` performs on a wallet SWITCH
  // passes false: the auth-then-switch flow reconstructs the INCOMING wallet's key
  // into mpcSessionCache BEFORE this runs, so a blanket clearAll would wipe the
  // target's just-authenticated session and re-lock it. On a switch we only clear
  // the OUTGOING wallet's caches.
  async logout(clearAllMpcCaches = true, keepMpcSessionOf?: number): Promise<void> {
    // Logout and every wallet switch (login() logs the outgoing wallet out): no verified Gero
    // Drops claim survives them. The remembered claim ids stay, so the id is refused, not widened.
    clearDropClaimSigning();
    await clearMidnightPrivateSession(clearAllMpcCaches ? undefined : this.currentWalletId ?? undefined);
    try {
      // Clear cached MPC root-key bytes and login shares for the logged-out wallet
      // (or all wallets on an explicit logout) — never survive a logout.
      await this.clearMpcCaches(clearAllMpcCaches, keepMpcSessionOf);

      // Clear database cache for the current wallet to prevent data leakage
      if (this.currentWalletId !== null) {
        debugLog('Clearing database cache for wallet:', this.currentWalletId);
        clearDbCache(this.currentWalletId);
      }

      // Close extension popups and cleanup subscriptions
      this.closeAllOtherExtensionPopups();

      // Clean up WebSocket service
      try {
        webSocketService.close();
        console.log('WebSocket service closed successfully');
      } catch (wsError) {
        console.warn('Failed to cleanup WebSocket service during logout:', wsError);
      }

      // Stop the Midnight sync bridge if it was active. This shuts down its
      // gero-sync subscription and clears midnightStore.
      try {
        if (midnightSyncService.isActive()) {
          midnightSyncService.stop();
        }
      } catch (midnightError) {
        console.warn('Failed to stop midnight sync during logout:', midnightError);
      }

      // Tear down the cross-device signing bridge (no-op when the flag is off).
      try {
        this.crossDevice?.dispose();
        this.crossDevice = null;
        // Reset ALL per-wallet cross-device state so nothing from the previous wallet
        // can leak into the next one (defense-in-depth: even if the load-order fix
        // regressed, a switch must never carry the prior wallet's trust list / proof /
        // enable state, which would auto-enable the feature for the wrong wallet and
        // authorize the wrong phone). Re-loaded per-wallet on the next login. The
        // relay-auth identity is per-install and intentionally NOT reset here.
        this.remoteSigning = defaultRemoteSigningSettings();
        this.remoteSigningReadFor = null;
        this.crossDeviceProof = null;
        this.xdevProofRejected = false;
        this.xdevWallet = null;
        this.xdevSession.reset();
        this.lastPairedDevice = null;
      } catch (xdError) {
        console.warn('Failed to cleanup cross-device signing during logout:', xdError);
      }

      // Clean up store messaging service
      try {
        const { storeMessaging } = await import('@/services/storeMessaging.service');
        if (storeMessaging && typeof storeMessaging.destroy === 'function') {
          storeMessaging.destroy();
          console.log('Store messaging service cleaned up successfully');
        }
      } catch (storeMessagingError) {
        console.warn('Failed to cleanup store messaging service during logout:', storeMessagingError);
      }

      // Note: Don't send a logout message to the background since this method
      // is already called FROM the background logout handler

      // Clear Chrome storage
      if (chrome?.storage) {
        try {
          const { clearSessionViewingKey } = await import('@/chains/midnight/midnightViewingKeySession');
          await Promise.all([
            chrome.storage.local.remove('loggedWallet'),
            // Drop any RAM-only Midnight viewing keys for the signed-out user.
            clearSessionViewingKey(),
          ]);
        } catch (storageError) {
          console.warn('Failed to clear Chrome storage during logout:', storageError);
        }
      }

      // Stop Bitcoin periodic sync before clearing wallet data
      try {
        if (this.walletBg && this.walletBg.chain === Blockchain.BITCOIN) {
          this.walletBg.stopBitcoinPeriodicSync();
          debugLog('Bitcoin periodic sync stopped during logout');
        }
      } catch (syncError) {
        console.warn('Failed to stop Bitcoin sync during logout:', syncError);
      }

      // Clear wallet store data
      try {
        WalletStore.logout();
        TapToolsStore.clear();
        NetworkStore.reset(); //TODO Reset only on network change
        await MusicStore.logout();
      } catch (storeError) {
        console.warn('Failed to logout from wallet store:', storeError);
      }

      // Reset service state
      try {
        if (this.walletBg && typeof this.walletBg.unsubscribeAll === 'function') {
          this.walletBg.unsubscribeAll();
        }
      } catch (walletBgError) {
        console.warn('Failed to unsubscribe from walletBg during logout:', walletBgError);
      }
      this.walletBg = null;
      this.currentWalletId = null;

      // Dispatch logout event
      try {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('gero:logout', {
              bubbles: true,
              cancelable: true,
              composed: false,
            })
          );
        }
      } catch (eventError) {
        console.warn('Failed to dispatch logout event:', eventError);
      }

      debugLog('WalletManager: Logout completed successfully');
    } catch (error) {
      console.error('Error during wallet logout:', error);
      // Force cleanup even if logout fails
      await this.clearMpcCaches(clearAllMpcCaches, keepMpcSessionOf);
      if (this.currentWalletId !== null) {
        clearDbCache(this.currentWalletId);
      }
      this.walletBg?.unsubscribeAll();
      this.walletBg = null;
      this.currentWalletId = null;
      WalletStore.logout();
      TapToolsStore.clear();
      await MusicStore.logout();
    }
  }

  /**
   * Lock the current wallet
   * Keeps WalletBg instance intact for CIP-30 functionality
   * User must unlock with PIN/Pattern/Spending Password + 2FA (not supported for now) to access UI
   */
  async lock(): Promise<void> {
    await this.applyLock();
  }

  /**
   * Locks only while `walletId` is the logged wallet, and says whether it did. For a lock that was
   * checked for one wallet and arrives later (a paired assistant's `lock_wallet`): the person may
   * have switched wallets meanwhile, and the lock must not land on the wallet that is open now.
   */
  async lockIfLogged(walletId: number): Promise<boolean> {
    return this.applyLock(walletId);
  }

  private async applyLock(onlyWalletId?: number): Promise<boolean> {
    const anotherWalletOpen = () => onlyWalletId !== undefined && walletStore.loggedWallet?.id !== onlyWalletId;
    if (anotherWalletOpen()) return false;
    // A verified Gero Drops claim is not signable across a lock: the user builds it again.
    clearDropClaimSigning();
    await clearMidnightPrivateSession();
    try {
      // Asked again in the step that sets the lock: the wait above lets a wallet switch in.
      if (anotherWalletOpen()) return false;
      // Clear cached MPC root-key bytes — signing an MPC wallet after a lock
      // requires re-unlock, same as PRF wallets require a fresh WebAuthn prompt.
      mpcSessionCache.clearAll();
      // Set locked state
      WalletStore.setLocked(true);
      // Drop the cached Google login shares too: an MPC wallet is 2-of-3, and a
      // cached login share plus the device secret would let a locked wallet be
      // reopened without Google. After a lock the unlock asks for Google again.
      // (A service-worker restart is not a lock: the cache survives that.)
      // Best-effort, after the lock is set, so a storage error never leaves it open.
      try {
        await mpcLoginShareCache.clearAll();
      } catch (e) {
        console.warn('Failed to clear MPC login shares on lock:', e);
      }
      // Note: Don't clear auto-lock-check alarm - it continues running to check when wallet is unlocked again
      debugLog('WalletManager: Wallet locked successfully');
      return true;
    } catch (error) {
      console.error('Error locking wallet:', error);
      throw error;
    }
  }

  /**
   * Shared verification logic for unlock credentials
   * Verifies PIN, Pattern, Password, a PassKey's PRF output, and optional 2FA
   * @param walletId - Wallet ID to verify against
   * @param unlockCredential - PIN, pattern or password (ignored for a PassKey unlock)
   * @param totpCode - Optional TOTP code if 2FA is enabled
   * @param password - Spending password to decrypt security data
   * @param providedUnlockMethod - Optional unlock method override
   * @param useWalletBg - If true, use walletBg for password verification (post-login); if false, use database (pre-login)
   * @param passKeyPrf - A PassKey unlock: the PassKey's PRF output, evaluated by the page
   * @returns True if verification successful
   */
  private async verifyUnlockCredentials(
    walletId: number,
    unlockCredential: string | number[],
    totpCode?: string,
    password?: string,
    providedUnlockMethod?: string,
    useWalletBg: boolean = false,
    passKeyPrf?: number[],
  ): Promise<boolean> {
    // Get security config from wallet database. An added account is unlocked
    // with its account #0's settings and secrets, which only that record holds.
    const { getAllWallets } = await import('@/db/gero-db');
    const walletsMap: Record<number, Wallet> = await getAllWallets();
    const settingsWalletId = walletsMap[walletId] ? secretsWallet(walletsMap[walletId], walletsMap).id : walletId;

    // Back-off after repeated wrong credentials, enforced here rather than in the
    // UI. A storage error reading the counter neither locks the user out nor lifts
    // a back-off the worker has already counted.
    await unlockThrottle.assertAllowed(settingsWalletId);

    const valid = await this.checkUnlockCredentials(
      walletId, settingsWalletId, walletsMap, unlockCredential, totpCode, password, providedUnlockMethod, useWalletBg, passKeyPrf,
    );
    try {
      if (valid) await unlockThrottle.recordSuccess(settingsWalletId);
      else await unlockThrottle.recordFailure(settingsWalletId);
    } catch {
      // Counting is best-effort; the answer stands.
    }
    return valid;
  }

  /** The credential check itself. Throws on a missing configuration (not counted as a wrong attempt). */
  private async checkUnlockCredentials(
    walletId: number,
    settingsWalletId: number,
    walletsMap: Record<number, Wallet>,
    unlockCredential: string | number[],
    totpCode: string | undefined,
    password: string | undefined,
    providedUnlockMethod: string | undefined,
    useWalletBg: boolean,
    passKeyPrf?: number[],
  ): Promise<boolean> {
    const { verifyPin, verifyPattern, decryptSecurityData } = await import('@/shared/utils/security');
    const { getDb } = await import('@/db/wallet-db');
    const db = await getDb(settingsWalletId);
    const configTable = db.table('config');

    const unlockMethodConfig = await configTable.where({ key: 'unlockMethod' }).first();
    const configuredMethod: string | null = unlockMethodConfig?.value || null;

    // The configured method decides. A request may name it, or fill in when none is
    // configured, but never swap a configured PIN for another check.
    if (providedUnlockMethod && configuredMethod && providedUnlockMethod !== configuredMethod) {
      return false;
    }
    const unlockMethod = configuredMethod || providedUnlockMethod;

    if (!unlockMethod) {
      // No unlock method set, verification succeeds
      return true;
    }

    // Verify unlock credential based on method
    let unlockValid = false;

    // Every credential is checked here, never trusted from the page. A PassKey unlock
    // arrives as the PassKey's PRF output (WebAuthn cannot run in the worker, so the
    // page evaluates it, salted with this secrets record's id); it counts only if it
    // opens something sealed with that PassKey for this record (passKeyUnlockProof.ts).
    const settingsRecord = walletsMap[settingsWalletId];
    const encryptionMethod = settingsRecord?.encryptionMethod;
    const passKeyUsed = passKeyPrf !== undefined;
    if (passKeyUsed) {
      if (!Array.isArray(passKeyPrf) || passKeyPrf.length !== 32
        || !passKeyPrf.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) {
        return false;
      }
      const row = async (key: string) => (await configTable.where({ key }).first())?.value;
      unlockValid = await verifyPassKeyUnlockProof(
        settingsRecord ?? {},
        {
          passKeyForUnlock: await row('passKeyForUnlock'),
          webAuthnCredentialId: await row('webAuthnCredentialId'),
          passKeyUnlockVerifier: await row('passKeyUnlockVerifier'),
          passKeyEncryptedSpendingPassword: await row('passKeyEncryptedSpendingPassword'),
        },
        settingsWalletId,
        Uint8Array.from(passKeyPrf),
      );
    } else if (unlockMethod === 'password') {
      if (encryptionMethod === 'prf') {
        // PRF wallet: its lock password, checked against lockPasswordHash (Web Crypto
        // PBKDF2, the same in the worker and the pages: security.ts verifyPin).
        const lockPasswordHashConfig = await configTable.where({ key: 'lockPasswordHash' }).first();
        if (!lockPasswordHashConfig?.value) {
          throw new Error('Lock password not configured for PRF wallet');
        }
        unlockValid = await verifyPin(unlockCredential as string, lockPasswordHashConfig.value);
      } else if (useWalletBg) {
        // NORMAL WALLET - Post-login: use walletBg instance
        if (!this.walletBg || !walletStore.loggedWallet) {
          throw new Error('Wallet instance not available for password verification');
        }

        const walletType = walletStore.loggedWallet.type;
        if (walletType !== WalletType.Normal) {
          console.warn('Password unlock not supported for wallet type:', walletType);
          throw new Error('Password unlock is only supported for Normal wallets');
        }

        const encryptedPrivateKey = walletStore.loggedWallet.encryptedPrivateKey;
        if (!encryptedPrivateKey || !unlockCredential) {
          throw new Error('Encrypted private key not found or password not provided');
        }

        // Counted once, by verifyUnlockCredentials.
        unlockValid = await this.walletBg.verifySpendingPassword(unlockCredential as string, { counted: false });
      } else {
        // NORMAL WALLET - Pre-login: the stored record holding the secrets
        const wallet = walletsMap[settingsWalletId];

        if (!wallet || wallet.type !== WalletType.Normal) {
          throw new Error('Password unlock is only supported for Normal wallets');
        }

        const encryptedPrivateKey = wallet.encryptedPrivateKey;
        if (!encryptedPrivateKey || !unlockCredential) {
          throw new Error('Encrypted private key not found or password not provided');
        }

        // Verify password by attempting to decrypt
        try {
          const { decryptPrivateKey } = await import('@/shared/utils/crypto');
          decryptPrivateKey(encryptedPrivateKey, unlockCredential as string);
          unlockValid = true;
        } catch (error) {
          unlockValid = false;
        }
        if (unlockValid) {
          // A verified password: move old stored secret formats forward. Never blocks or fails unlock.
          void import('@/chrome/secretMigration')
            .then(m => m.upgradeSecretsAfterPasswordDecrypt(settingsWalletId, unlockCredential as string))
            .catch(() => {});
        }
      }
    } else if (unlockMethod === 'pin') {
      // Check for new format (pinHash) or old format (encryptedPinHash)
      const pinHashConfig = await configTable.where({ key: 'pinHash' }).first();
      const encryptedPinHashConfig = await configTable.where({ key: 'encryptedPinHash' }).first();

      if (pinHashConfig) {
        // New format: PIN hash is stored directly (unencrypted)
        unlockValid = await verifyPin(unlockCredential as string, pinHashConfig.value);
      } else if (encryptedPinHashConfig && password) {
        // Old format: PIN hash is encrypted with password
        const pinHash = decryptSecurityData(encryptedPinHashConfig.value, password) as string;
        unlockValid = await verifyPin(unlockCredential as string, pinHash);
      } else {
        throw new Error('PIN configuration not found');
      }
    } else if (unlockMethod === 'pattern') {
      // Pattern hash is stored directly (unencrypted)
      const patternHashConfig = await configTable.where({ key: 'encryptedPatternHash' }).first();
      if (!patternHashConfig) {
        throw new Error('Pattern configuration not found');
      }

      // Verify pattern directly (no decryption needed)
      unlockValid = await verifyPattern(unlockCredential as number[], patternHashConfig.value);
    }

    if (!unlockValid) {
      return false;
    }

    // Verify 2FA if enabled
    if (!(await verifySecondFactor(configTable, totpCode, password))) {
      return false;
    }

    // Credentialed moment: re-derive the Midnight zswap keys and start the
    // on-device private sync. Only Normal password wallets qualify: their
    // `unlockCredential` IS the mnemonic-encrypting spending password. A PassKey or
    // a PRF wallet's lock password gives no usable secret here, and PIN/pattern
    // don't decrypt the mnemonic, so those start it at the next Midnight send.
    // Fire-and-forget: must never block or fail unlock.
    if (!passKeyUsed && unlockMethod === 'password' && encryptionMethod !== 'prf') {
      void this.startMidnightPrivateSessionAtUnlock(walletId, unlockCredential as string);
    }

    return true;
  }

  /**
   * Re-derive the Midnight zswap seed from the wallet's mnemonic and start the
   * on-device private sync, which finds this wallet's shielded notes by local
   * trial decryption. Nothing is persisted and no key leaves the background.
   * Self-gates on Midnight + Normal-password wallets and fully swallows errors
   * so it can never break the unlock path that calls it.
   */
  private async startMidnightPrivateSessionAtUnlock(walletId: number, password: string): Promise<void> {
    const privateEpoch = midnightPrivateSessionEpoch();
    try {
      // Resolve encrypted mnemonic + network: prefer the live walletBg
      // (post-login unlock), fall back to the DB record (pre-login).
      let encryptedMnemonic: string | undefined;
      let network: string | undefined;
      let chain: string | undefined;
      let accountIndex = 0;
      if (this.walletBg?.id === walletId) {
        encryptedMnemonic = this.walletBg.encryptedMnemonic;
        network = this.walletBg.network;
        chain = this.walletBg.chain;
        accountIndex = this.walletBg.accountIndex;
      } else {
        const { getAllWallets } = await import('@/db/gero-db');
        const wallets = await getAllWallets();
        const record = wallets[walletId];
        // An added account's phrase is stored on its account #0.
        encryptedMnemonic = record ? secretsWallet(record, wallets).encryptedMnemonic : undefined;
        network = record?.network;
        chain = record?.chain;
        if (record) accountIndex = resolveAccountIndex(record);
      }
      if (chain !== Blockchain.MIDNIGHT || !encryptedMnemonic || !network) return;

      const { decrypt, SecretPurpose } = await import('@/shared/utils/crypto');
      const mnemonic = decrypt(encryptedMnemonic, password, SecretPurpose.Mnemonic);
      // skipCardano: avoid the BG-bundle pbkdf2 polyfill path that
      // deriveCardanoMaterial hits (see walletBg.buildAndSignMidnightShieldedTransfer).
      // Only the zswap seed is consumed.
      const { deriveMidnightKeys } = await import('@/chains/midnight/midnightKeyManager');
      const derived = await deriveMidnightKeys(mnemonic, network, accountIndex, { skipCardano: true });
      try {
      prepareMidnightPrivateSession(walletId, network, derived.zswapSecretKey, privateEpoch);
      if (this.walletBg?.id === walletId && this.walletBg.network === network && !walletStore.isLocked) {
        await activateMidnightPrivateSession(walletId, network);
      }
      debugLog('🌙 Midnight private session prepared at unlock');
      } finally {
        derived.unshieldedSecretKey.fill(0);
        derived.dustSecretKey.fill(0);
        derived.zswapSecretKey.fill(0);
        derived.seed.fill(0);
      }
    } catch (e) {
      debugLog('🌙 startMidnightPrivateSessionAtUnlock failed (non-fatal):', (e as Error)?.message);
    }
  }

  /**
   * Unlock the wallet with PIN/Pattern/Password or a PassKey's PRF output + optional 2FA
   * @param unlockCredential - PIN, pattern or password (ignored for a PassKey unlock)
   * @param totpCode - Optional TOTP code if 2FA is enabled
   * @param password - Spending password to decrypt security data
   * @param passKeyPrf - A PassKey unlock: the PassKey's PRF output, evaluated by the page
   * @returns True if unlock successful
   */
  async unlock(unlockCredential: string | number[], totpCode?: string, password?: string, providedUnlockMethod?: string, passKeyPrf?: number[]): Promise<boolean> {
    debugLog('WalletManager: Starting unlock process');

    try {
      const walletBg = this.walletBg;
      const walletId = walletStore.loggedWallet?.id;
      if (!walletBg || walletId === undefined) {
        throw new Error('No wallet to unlock');
      }

      // Verify credentials using shared method (with walletBg for password verification)
      const isValid = await this.verifyUnlockCredentials(
        walletId,
        unlockCredential,
        totpCode,
        password,
        providedUnlockMethod,
        true, // Use walletBg for password verification
        passKeyPrf,
      );

      if (!isValid) {
        console.warn('Invalid unlock credential');
        return false;
      }

      // Password/PassKey verification is asynchronous. A wallet switch or
      // logout while it is pending must not unlock the replacement wallet.
      // Report it as a changed target, not as a wrong credential.
      if (this.walletBg !== walletBg || walletStore.loggedWallet?.id !== walletId) throw new UnlockTargetChangedError();

      // Unlock successful - restore keys and clear locked state
      WalletStore.setLocked(false);
      void activateMidnightPrivateSession(this.walletBg.id, this.walletBg.network).catch(() => {});

      // Initialize lastActivityTimestamp for auto-lock functionality
      await this.initializeLastActivityTimestamp(walletStore.loggedWallet.id);

      // Start auto-lock timer
      await this.startAutoLockTimer();

      debugLog('WalletManager: Wallet unlocked successfully');
      return true;
    } catch (error) {
      if (error instanceof UnlockTargetChangedError || error instanceof UnlockThrottledError
        || error instanceof PassKeyUnlockSetupRequiredError) throw error;
      console.error('Error unlocking wallet:', error);
      return false;
    }
  }

  /**
   * Verify pre-login unlock credentials for a wallet (without logging in)
   * This is used for the pre-login security check
   */
  async verifyPreLoginUnlock(walletId: number, unlockCredential: string | number[], totpCode?: string, password?: string, providedUnlockMethod?: string, passKeyPrf?: number[]): Promise<boolean> {
    debugLog('WalletManager: Starting pre-login unlock verification');

    try {
      // Verify credentials using shared method (without walletBg, loads from database)
      const isValid = await this.verifyUnlockCredentials(
        walletId,
        unlockCredential,
        totpCode,
        password,
        providedUnlockMethod,
        false, // Don't use walletBg, load from database instead
        passKeyPrf,
      );

      if (isValid) {
        debugLog('WalletManager: Pre-login unlock verification successful');
      } else {
        console.warn('Invalid pre-login unlock credential');
      }

      return isValid;
    } catch (error) {
      if (error instanceof UnlockThrottledError || error instanceof PassKeyUnlockSetupRequiredError) throw error;
      console.error('Error verifying pre-login unlock:', error);
      return false;
    }
  }

  /**
   * Start the auto-lock timer based on wallet configuration
   */
  private async startAutoLockTimer(): Promise<void> {
    try {
      if (!walletStore.loggedWallet) return;

      const { getDb } = await import('@/db/wallet-db');
      const db = await getDb(secretsWalletId(walletStore.loggedWallet));
      const configTable = db.table('config');

      const autoLockConfig = await configTable.where({ key: 'autoLockMinutes' }).first();

      if (autoLockConfig && autoLockConfig.value > 0) {
        const minutes = autoLockConfig.value;

        // Create Chrome alarm for auto-lock
        chrome.alarms.create('auto-lock', {
          delayInMinutes: minutes
        });

        debugLog(`Auto-lock timer set for ${minutes} minutes`);
      }
    } catch (error) {
      console.warn('Failed to start auto-lock timer:', error);
    }
  }

  /**
   * Initialize lastActivityTimestamp for auto-lock functionality
   * Called when wallet logs in or unlocks
   */
  private async initializeLastActivityTimestamp(walletId: number): Promise<void> {
    try {
      const { getDb } = await import('@/db/wallet-db');
      const db = await getDb(walletId);
      const configTable = db.table('config');

      const now = Date.now();
      await configTable.put({ key: 'lastActivityTimestamp', value: now });
      debugLog(`⏱️ Initialized lastActivityTimestamp: ${new Date(now).toISOString()}`);
    } catch (error) {
      console.warn('Failed to initialize lastActivityTimestamp:', error);
    }
  }

  /**
   * Get current wallet instance
   * @returns Current WalletBg instance or null
   */
  getWallet(): WalletBg | null {
    return this.walletBg;
  }

  /**
   * Get the cross-device signing bridge (requester side), or null when the
   * feature is off. Used by the REQUEST_CROSS_DEVICE_SIGNATURE background
   * handler to hand an unsigned tx to another device for signing.
   */
  getCrossDeviceSigning(): CrossDeviceSigning | null {
    return this.crossDevice?.signing ?? null;
  }

  /**
   * The deviceId to route a SIGN_REQUEST to (the `to` field), or null to broadcast.
   * Resolves from the PERSISTED trusted-device list (not the live DEVICES snapshot),
   * returning the single signing-capable pinned device whether it is online OR
   * offline. Targeting the offline case is what lets the relay APNs-wake a locked
   * phone (a broadcast never triggers the wake, which is gated on a `to`); an offline
   * target with no push token just times out fail-closed, never misdelivers. With >1
   * pinned signer we broadcast (a device picker is a later refinement); with 0 there
   * is nothing to target.
   *
   * Resolving from the pinned list (vs the live snapshot) also fixes a latent bug:
   * stale-duplicate relay sessions inflated the online signer count past 1, so the
   * old live-snapshot logic returned null (broadcast) even when the phone was the
   * only real signer — which is why the first locked-phone wake test broadcast
   * instead of targeting. The pinned list holds one entry per deviceId regardless of
   * how many sockets the relay reports. The pinned deviceId MUST equal the id iOS
   * uses in DEVICE_REGISTER (the relay PushTargetStore key) for the wake lookup to
   * hit — see the cross-repo key contract (commit f5cae184).
   */
  getDefaultCrossDeviceTarget(): string | null {
    return soleSignerDeviceId(this.remoteSigning);
  }

  /**
   * Whether a SIGN_REQUEST that says who asked (an AI app's payment request) may be sent
   * for this wallet: every paired signing phone said it verifies and shows one. From the
   * pinned list, so it holds for a locked phone too. A hint about what to SEND: a phone
   * that cannot read such a request drops it, and the request then goes unanswered.
   */
  phoneShowsAgentRequests(): boolean {
    return signersShowAgentRequests(this.remoteSigning);
  }

  /**
   * The paired signing devices that have not said so, by the label each was pinned with:
   * what keeps `phoneShowsAgentRequests` false. Only for telling the owner which device it is.
   */
  phonesLackingAgentRequests(): string[] {
    return signersNotShowingAgentRequests(this.remoteSigning).map((device) => device.label);
  }

  /**
   * Keeps what the relay's snapshot says the pinned devices can do, and stores it when
   * it changed. Nothing is stored for a wallet whose settings were not read (their
   * place is then held by the defaults, which pin no device).
   */
  private async noteCrossDeviceCapabilities(devices: readonly DeviceInfo[]): Promise<void> {
    const next = trustNoteCapabilities(this.remoteSigning, devices);
    if (next === this.remoteSigning) return;
    this.remoteSigning = next;
    try {
      await this.persistRemoteSigning();
    } catch (e) {
      // Kept in memory; the next snapshot that differs from what is stored writes again.
      debugLog('cross-device: storing device capabilities failed', e);
    }
  }

  /**
   * Why the relay would not carry this browser's cross-device frames right now, or
   * null. A relay that enforces registrations drops frames from and to a session it
   * did not register and answers nothing (relayRegistration.ts), so pairing is not
   * offered into that silence. Waits briefly for a registration ack that is in
   * flight. Null with the bridge off, and against a relay that does not report it.
   */
  async getRelayRefusal(): Promise<RelayRefusal | null> {
    const registration = this.crossDevice?.registration;
    if (!registration) return null;
    // An ack that never came: register again on this socket, as the signing service does.
    return relayRefusalAfterWait(registration, REGISTRATION_WAIT_MS, () => this.xdevSession.register({ force: true }));
  }

  // ---- QR pairing (scan-to-pair) -------------------------------------------

  /**
   * Build the QR payload the desktop renders in Remote Signing settings: this
   * device's relay-auth identity + wallet-control proof + a freshly minted single-use
   * nonce. Returns null when the wallet can't be paired (no cached proof yet / no
   * stake). The phone scans it, verifies the proof out of band, pins us, and replies
   * with a signed PAIR_CONFIRM echoing the nonce. The QR path HARD-REQUIRES the proof
   * (the payload carries it), so a wallet with no proof simply can't render a QR.
   */
  async buildPairingQrPayload(): Promise<PairingQrPayload | null> {
    const ownStake = this.walletBg?.stakeAddress;
    const identity = this.crossDeviceIdentity;
    if (!ownStake || !identity || !this.crossDeviceProof) return null;
    const now = Math.floor(Date.now() / 1000);
    const { nonce, exp } = await mintPairingNonce(ownStake, now, (n) => {
      const b = new Uint8Array(n);
      globalThis.crypto.getRandomValues(b);
      return b;
    });
    return buildPairingQrPayload({
      deviceId: identity.deviceId,
      pubKey: identity.pubKeyHex,
      stake: ownStake,
      proof: this.crossDeviceProof,
      nonce,
      exp,
    });
  }

  /**
   * Handle a frame-verified inbound PAIR_CONFIRM. The signing service already checked
   * the Ed25519 subject sig against frame.pubKey and that `to` == this device. This
   * enforces the WALLET binding + single-use, fail-closed:
   *
   *   1. Verify the phone's wallet-control proof against OUR stake (frame.stakeAddress
   *      is advisory — used only to reconstruct the subject the service verified). This
   *      is THE binding: an attacker on another wallet can sign a valid frame but cannot
   *      forge a proof tying their key to our stake key-hash. Pass ownStake, NEVER
   *      frame.stakeAddress / frame.proof.stakeAddress (that would be a tautology).
   *   2. Only then consume the single-use nonce (atomic burn). Deliberately AFTER the
   *      proof: consuming first would let anyone who photographed the QR burn the nonce
   *      with a bad-proof frame (its own-key sig passes the service check) and DoS the
   *      real pair. Proof-first drops that frame without touching the nonce, so the real
   *      phone still pairs; single-use/replay protection is unchanged (a replayed valid
   *      frame re-verifies the proof but the nonce is already used -> rejected).
   *   3. Pin verified:true. isDeviceIdConsistent kept as defense-in-depth (iOS uses the
   *      same sha256(pubKey)[0:16] deviceId rule as us).
   */
  async handlePairConfirm(frame: PairConfirm): Promise<void> {
    try {
      const ownStake = this.walletBg?.stakeAddress;
      if (!ownStake || this.walletBg?.chain !== Blockchain.CARDANO) return;
      if (!this.remoteSigning.enabled) return; // feature must be on for this wallet
      const now = Math.floor(Date.now() / 1000);

      // 0. Cheap, NON-CONSUMING early reject: no live matching nonce (e.g. no QR is
      //    displayed) => drop before the expensive proof verify. The desktop deviceId
      //    is public, so an untrusted relay could otherwise flood self-signed frames to
      //    force unbounded COSE/blake2b/Ed25519 work. Non-consuming, so it does NOT
      //    reintroduce the photographed-QR nonce-burn DoS; the consume in step 2 is the
      //    authoritative single-use gate.
      if (!(await peekPairingNonce(frame.nonce, ownStake, now))) {
        debugLog('QR pair rejected: no live nonce (flood/early reject)');
        return;
      }

      // 1. Wallet-control proof — the authoritative binding (verify vs OUR stake).
      const proofOk = await verifyDeviceRegisterProof(
        frame.proof,
        { deviceId: frame.from, pubKey: frame.pubKey },
        ownStake,
      );
      if (!proofOk) { debugLog('QR pair rejected: wallet-control proof invalid'); return; }

      // 2. Single-use nonce (bound to our wallet, MV3-durable). Burned here on success;
      //    proof-first so a photographed-QR bad-proof frame can't burn it. Authoritative.
      const nonceOk = await consumePairingNonce(frame.nonce, ownStake, now);
      if (!nonceOk) { debugLog('QR pair rejected: nonce invalid/used/expired'); return; }

      // 3. Defense-in-depth id/key check, then pin verified.
      if (!isDeviceIdConsistent(frame.from, frame.pubKey)) { debugLog('QR pair rejected: id/key mismatch'); return; }
      const label = frame.label || 'Paired device';
      this.remoteSigning = trustAddDevice(
        this.remoteSigning,
        {
          deviceId: frame.from,
          pubKey: frame.pubKey,
          label,
          platform: frame.platform || 'ios',
          verified: true,
          hasSigningKey: frame.hasSigningKey ?? true,
        },
        now,
      );
      // What the phone said about itself when it registered, a moment before this frame.
      this.remoteSigning = trustNoteCapabilities(this.remoteSigning, this.crossDevice?.getDevices() ?? []);
      await this.persistRemoteSigning();
      this.lastPairedDevice = { deviceId: frame.from, label, at: Date.now() };
      debugLog('QR pair: pinned', frame.from, `(${label})`);

      // Cosmetic: tell the phone we pinned it too, so it shows its own confirmed tick
      // instead of degrading after ~2.4s. Best-effort — trust is already committed; a
      // dropped ack never un-pairs. Signed with our relay-auth key; the phone verifies
      // it against the desktop pubKey it pinned from the QR.
      await this.crossDevice?.signing.sendPairAck(frame.from, frame.nonce);
    } catch (e) {
      debugLog('QR pair: handlePairConfirm error', e);
    }
  }

  /**
   * Poll target for the settings QR dialog: the last device paired via QR scan, then
   * clears it so a reopen never re-fires a stale success.
   */
  getPairingStatus(): { deviceId: string; label: string; at: number } | null {
    const last = this.lastPairedDevice;
    this.lastPairedDevice = null;
    return last;
  }

  // ---- Remote-signing settings API (backing the Security settings UI) -------

  /** Current per-wallet remote-signing settings (enable, policy, trusted devices). */
  getRemoteSigningSettings(): RemoteSigningSettings {
    return this.remoteSigning;
  }

  /** Reads a wallet's remote-signing settings and notes whether, and for whom, the read succeeded. */
  private async loadRemoteSigning(walletId: number): Promise<void> {
    const read = await readRemoteSigningSettings(walletId);
    this.remoteSigning = read || defaultRemoteSigningSettings();
    this.remoteSigningReadFor = read ? walletId : null;
  }

  /**
   * The open wallet's rule for a send ("Require a trusted device"), as far as it is reliably
   * known. 'unknown' until this wallet's own settings were read successfully: with no wallet
   * open, in the moment before they load at login, after a read that failed (the settings in
   * memory are then the disabled defaults), and after a switch until the new wallet's are read.
   * Whatever would sign on this computer must hold for 'unknown' as it does for 'required'.
   */
  trustedDeviceRuleForSend(): 'required' | 'not_required' | 'unknown' {
    if (this.currentWalletId == null || this.remoteSigningReadFor !== this.currentWalletId) return 'unknown';
    return requiresRemoteForSend(this.remoteSigning) ? 'required' : 'not_required';
  }

  /**
   * Handover A1: remote signing is on but this device has no wallet-control proof
   * to send (never produced, storage cleared, identity regenerated), or the relay
   * rejected the one it got (§5.5). The Security tab shows a re-confirm prompt;
   * the existing enable-time auth step produces the proof. Once the relay enforces
   * registrations, a frame without a valid proof is not registered and remote
   * signing from this browser stops, so this must be visible before then.
   */
  getNeedsProof(): boolean {
    return computeNeedsProof({
      enabled: this.remoteSigning.enabled,
      hasProof: !!this.crossDeviceProof,
      proofRejected: this.xdevProofRejected,
      isCardano: this.walletBg?.chain === Blockchain.CARDANO,
      stakeAddress: this.walletBg?.stakeAddress,
    });
  }

  /**
   * Devices currently visible in the relay registry, each tagged with whether it
   * is this device and whether it is trusted. Empty when the bridge is off.
   */
  getCrossDeviceDevices(): Array<{ device: DeviceInfo; trusted: boolean; isSelf: boolean }> {
    const selfId = this.crossDevice?.selfDeviceId ?? null;
    const devices = this.crossDevice?.getDevices() ?? [];
    return devices.map((device) => ({
      device,
      trusted: isDeviceTrusted(this.remoteSigning, device.deviceId, device.pubKey),
      isSelf: device.deviceId === selfId,
    }));
  }

  /** Persist the current settings mirror to this wallet's db. */
  private async persistRemoteSigning(): Promise<void> {
    if (this.currentWalletId != null) {
      await saveRemoteSigningSettings(this.currentWalletId, this.remoteSigning);
    }
  }

  /** Turn remote signing on/off for this wallet, restarting the bridge accordingly. */
  async setRemoteSigningEnabled(enabled: boolean): Promise<RemoteSigningSettings> {
    this.remoteSigning = trustSetEnabled(this.remoteSigning, enabled);
    await this.persistRemoteSigning();
    await this.reconfigureCrossDevice();
    return this.remoteSigning;
  }

  /** Set the signing policy (ask | require_remote). No re-bootstrap needed. */
  async setCrossDevicePolicy(policy: SigningPolicy): Promise<RemoteSigningSettings> {
    this.remoteSigning = trustSetPolicy(this.remoteSigning, policy);
    await this.persistRemoteSigning();
    return this.remoteSigning;
  }

  /**
   * XDP master switch. No re-bootstrap: the prove service reads the gate live,
   * exactly like the signing trust predicates. Re-registers so siblings learn
   * about the capability change without waiting for a reconnect.
   */
  async setServeProofsEnabled(serveProofs: boolean): Promise<RemoteSigningSettings> {
    this.remoteSigning = trustSetServeProofs(this.remoteSigning, serveProofs);
    await this.persistRemoteSigning();
    this.reAdvertiseProver();
    return this.remoteSigning;
  }

  /** XDP per-device switch. */
  async setDeviceServeProofs(deviceId: string, serveProofs: boolean): Promise<RemoteSigningSettings> {
    this.remoteSigning = trustSetDeviceServeProofs(this.remoteSigning, deviceId, serveProofs);
    await this.persistRemoteSigning();
    this.reAdvertiseProver();
    return this.remoteSigning;
  }

  /**
   * Re-publish DEVICE_REGISTER so `hasProver` reflects the toggles now. The
   * relay upserts by deviceId, so a repeat register is idempotent.
   */
  private reAdvertiseProver(): void {
    // Through the session so the frame carries the socket's current challenge (§5.3).
    this.xdevSession.register({ force: true });
  }

  /**
   * XDP: is the local proof server reachable? Always the LOCAL url, never the
   * zkPaaS gateway — proving a peer's tx against a third-party TEE would ship
   * their witness data off-machine, which is the exact thing XDP exists to stop.
   * The desktop's own `proofServer.mode` governs its own sends, not this.
   */
  private async checkLocalProverHealth(localUrl: string): Promise<boolean> {
    try {
      // Only a prover on this machine counts: a LAN host or tunnel would ship
      // the peer's witness data off-machine. Reported as "no prover" (PRIV-01).
      const { isLoopbackProverUrl } = await import('@/chains/midnight/midnightProvingTarget');
      if (!isLoopbackProverUrl(localUrl)) return false;
      const { checkProofServerHealth } = await import('@/chains/midnight/midnightLocalProver');
      return await checkProofServerHealth(localUrl);
    } catch (e) {
      debugLog('XDP health check failed:', e);
      return false;
    }
  }

  /**
   * XDP: prove a peer's signed-but-unproven unshielded tx locally.
   *
   * The payload buffer is zeroed by the caller once this settles (R8), so the
   * hex conversion below must happen — and does — before returning.
   */
  private async proveForPeer(payload: Uint8Array, localUrl: string): Promise<Uint8Array> {
    const { proveUnshieldedTransfer } = await import('@/chains/midnight/midnightUnshieldedProver');
    const { hexToBytes } = await import('@/chains/midnight/midnightTxBuilder');
    // Buffer, not proveSession's bytesToHex: this is the idiom the surrounding
    // Midnight code already uses (midnightUnshieldedProver, midnightShieldedBuilder).
    const { isLoopbackProverUrl } = await import('@/chains/midnight/midnightProvingTarget');
    if (!isLoopbackProverUrl(localUrl)) throw new Error('Cross-device proving needs a proof server on this computer');
    const signedTxHex = Buffer.from(payload).toString('hex');
    const { provenTxHex } = await proveUnshieldedTransfer({
      signedTxHex,
      proving: { url: localUrl },
    });
    return hexToBytes(provenTxHex);
  }

  /** Pair (trust) a device currently visible in the registry, pinning its pubKey. */
  async trustCrossDevice(deviceId: string): Promise<RemoteSigningSettings> {
    const found = this.crossDevice?.getDevices().find((d) => d.deviceId === deviceId);
    if (!found) return this.remoteSigning; // not visible; nothing to pin
    // Fail closed: refuse to pin a device whose id does not derive from its key
    // (a relay listing an attacker key under a plausible id/label).
    if (!isDeviceIdConsistent(found.deviceId, found.pubKey)) {
      debugLog('cross-device: refusing to pin id/key mismatch for', found.deviceId);
      return this.remoteSigning;
    }
    // If the device supplied a wallet-control proof, it MUST verify against this
    // wallet's reward address (a present-but-invalid proof is always a rejection).
    // When REQUIRE_PROOF_TO_PAIR is off (current rollout state) an ABSENT proof
    // falls back to SAS + pin; when it flips on (coordinated with iOS) a missing
    // proof is also rejected. See crossDeviceTrust.ts REQUIRE_PROOF_TO_PAIR.
    let proofVerified = false;
    if (found.proof) {
      const ownStake = this.walletBg?.stakeAddress ?? '';
      const ok = await verifyDeviceRegisterProof(
        found.proof,
        { deviceId: found.deviceId, pubKey: found.pubKey },
        ownStake,
      );
      if (!ok) {
        debugLog('cross-device: refusing to pin — wallet-control proof invalid for', found.deviceId);
        return this.remoteSigning;
      }
      proofVerified = true;
    } else if (REQUIRE_PROOF_TO_PAIR) {
      debugLog('cross-device: refusing to pin — no wallet-control proof (fail-closed)', found.deviceId);
      return this.remoteSigning;
    }
    this.remoteSigning = trustAddDevice(
      this.remoteSigning,
      {
        deviceId: found.deviceId,
        pubKey: found.pubKey,
        label: found.label,
        platform: found.platform,
        verified: proofVerified,
        // Persist signing-capability so the Send gate + offline to-targeting can
        // recognise this device as a signer without it being online.
        hasSigningKey: found.hasSigningKey,
      },
      Math.floor(Date.now() / 1000),
    );
    this.remoteSigning = trustNoteCapabilities(this.remoteSigning, [found]);
    await this.persistRemoteSigning();
    return this.remoteSigning;
  }

  /** Untrust a device. Its future requests/responses are dropped again. */
  async untrustCrossDevice(deviceId: string): Promise<RemoteSigningSettings> {
    this.remoteSigning = trustRemoveDevice(this.remoteSigning, deviceId);
    await this.persistRemoteSigning();
    return this.remoteSigning;
  }

  /**
   * Rebuild the cross-device bridge from the current server flag + per-wallet
   * settings without a full re-login. Used when the user toggles remote signing
   * on/off. If the socket is already open, re-register immediately (onSocketOpen
   * won't fire again for an existing connection).
   */
  private async createCrossDeviceBridge(serverFlagOn: boolean) {
    if (!this.crossDeviceIdentity) return null;
    const { midnightStore } = await import('@/stores/midnightStore');
    // Capture one server profile and URL for the bridge lifetime. A settings
    // change disposes this bridge before advertising the replacement.
    // Cross-device serving advertises the device's ledger 9 server: mainnet,
    // preprod and Preview all run ledger 9 (#1452 M13). One prover per bridge;
    // serving ledger 8 as well would need the bridge to advertise two.
    const profile = localProverProfile('ledger9');
    const localUrl = midnightStore.proofServer.localUrlLedger9 || DEFAULT_LOCAL_PROOF_SERVER_URL_LEDGER9;
    return bootstrapCrossDeviceSigning({
      label: 'Gero Extension',
      hasSigningKey: true,
      identity: this.crossDeviceIdentity,
      enabled: serverFlagOn && this.remoteSigning.enabled,
      isRequesterTrusted: (id, pk) => isDeviceTrusted(this.remoteSigning, id, pk),
      isResponderTrusted: (id, pk) => isDeviceTrusted(this.remoteSigning, id, pk),
      getProof: () => this.crossDeviceProof ?? undefined,
      // §5.2: the socket's current challenge, read at each register() like the proof.
      getChallenge: () => this.xdevSession.getChallenge(),
      // §5.5 ack outcomes. proofStatus absent/invalid -> the A1 re-confirm prompt;
      // stale_challenge -> re-register through the per-challenge dedupe.
      onRegisterRejected: () => { this.xdevProofRejected = true; },
      onStaleChallenge: () => this.xdevSession.onStaleChallenge(),
      // The registration or its ack was lost: the same challenge signs it again.
      onRegistrationStalled: () => this.xdevSession.register({ force: true }),
      onPairConfirm: (frame) => void this.handlePairConfirm(frame),
      onDevices: (devices) => void this.noteCrossDeviceCapabilities(devices),
      ...createLocalProverServingOptions(profile, {
        isAdvertised: () => this.remoteSigning.serveProofs && hasProofServingDevice(this.remoteSigning),
        isServingEnabled: (id) => isServingProofsTo(this.remoteSigning, id),
        checkProverHealth: () => this.checkLocalProverHealth(localUrl),
        prove: (payload) => this.proveForPeer(payload, localUrl),
      }),
    });
  }

  /** Refresh an existing Cardano pairing bridge after local prover settings change. */
  async refreshCrossDeviceProver(): Promise<void> {
    if (this.crossDevice) await this.reconfigureCrossDevice();
  }

  private async reconfigureCrossDevice(): Promise<void> {
    const serverFlagOn = await this.isCrossDeviceSigningEnabled();
    if (!this.crossDeviceIdentity) {
      this.crossDeviceIdentity = await loadOrCreateDeviceIdentity();
    }
    this.crossDevice?.dispose();
    this.crossDevice = await this.createCrossDeviceBridge(serverFlagOn);
    // The new bridge announces itself, signed with the socket's CURRENT challenge
    // (enabling after login, turning it back on, a prover-settings change). A
    // challenge that arrived while the bridge was null was kept by the session, so
    // this is a signed frame, not the legacy unsigned one. No-op when the feature is
    // off or the socket is down.
    this.xdevSession.register({ force: true });
  }

  /**
   * Produce this device's wallet-control proof: sign the DEVICE_REGISTER subject
   * with the wallet's STAKE key (CIP-8 signData over the reward address), cache it
   * for this (identity, wallet), and re-register so it rides immediately. Called
   * from the enable flow where the user has just authenticated (password / PRF
   * privateKeyBytes). Returns true on success; a wrong password / cancelled
   * biometric throws inside signData and yields false (the caller leaves the
   * wallet not enabled). Only for Cardano software wallets with a key-hash reward
   * address: mainnet `stake1…` or testnet `stake_test1…` (A2: preprod / preview
   * remote signing must survive relay enforcement too; the verifier is network-agnostic).
   */
  async produceDeviceRegisterProof(auth: { password?: string; privateKeyBytes?: Uint8Array }): Promise<boolean> {
    try {
      const walletBg = this.walletBg;
      if (!walletBg || walletBg.chain !== Blockchain.CARDANO) return false;
      const stakeAddress = walletBg.stakeAddress;
      if (!isProofEligibleStakeAddress(stakeAddress)) return false; // no reward addr (enterprise/BTC)
      if (!this.crossDeviceIdentity) {
        this.crossDeviceIdentity = await loadOrCreateDeviceIdentity();
      }
      const subject = buildDeviceRegisterSubject(
        this.crossDeviceIdentity.deviceId,
        this.crossDeviceIdentity.pubKeyHex,
        stakeAddress,
      );
      const subjectBytes = new TextEncoder().encode(subject);
      let payloadHex = '';
      for (let i = 0; i < subjectBytes.length; i++) payloadHex += subjectBytes[i].toString(16).padStart(2, '0');
      const { signature, key } = await walletBg.signData(
        stakeAddress,
        payloadHex,
        auth.password ?? '',
        WalletStore.state.keys,
        auth.privateKeyBytes,
      );
      const proof: DeviceRegisterProof = { coseSign1: signature, coseKey: String(key), stakeAddress };
      await saveDeviceRegisterProof(this.crossDeviceIdentity.deviceId, stakeAddress, proof);
      this.crossDeviceProof = proof;
      this.xdevProofRejected = false;
      // Re-send now so the relay + siblings get the proof without a reconnect,
      // signed with the socket's current challenge (§5.3).
      this.xdevSession.register({ force: true });
      return true;
    } catch (e) {
      debugLog('produceDeviceRegisterProof failed:', e);
      return false;
    }
  }

  /**
   * Live support chat: run the one-time identity handshake for the active wallet.
   * Nexus issues a nonce, the wallet's STAKE key CIP-8 signs the challenge subject
   * (same signData path as {@link produceDeviceRegisterProof}), and Nexus returns a
   * pseudonymous Chatwoot identifier + HMAC. Called from the UI right after the
   * user authenticated, so the caller supplies the password / PRF privateKeyBytes;
   * nothing is cached here. Throws on any failure — the message handler maps that
   * to a `success:false` reply. Cardano software wallets with a reward address only.
   */
  async runSupportChatAuth(auth: SupportChatAuthInput): Promise<SupportChatVerifiedIdentity> {
    return authenticateSupportChat(this.walletBg, WalletStore.state.keys, auth);
  }

  /**
   * Read isCrossDeviceSigningEnabled from chrome.storage.local. The UI's
   * featureFlagsStore mirrors flags there because the EventSource-based flag
   * service cannot initialize in this background service worker. Defaults to
   * false (feature dark) if storage is empty or unreadable.
   */
  private async isCrossDeviceSigningEnabled(): Promise<boolean> {
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime?.id) {
        return false;
      }
      const flags = await readFeatureFlagMirror();
      return flags['isCrossDeviceSigningEnabled'] === true;
    } catch {
      return false;
    }
  }

  /**
   * Read isBitcoinGeroSyncEnabled from chrome.storage.local (same mirror path as
   * isCrossDeviceSigningEnabled). Phase-5 cutover: BTC uses the gero-sync WS path
   * by DEFAULT — this returns true unless the flag is explicitly set to false
   * (the remote kill-switch that falls back to the Esplora poller). Also returns
   * true when storage is empty/unreadable, so a fresh wallet uses WS immediately.
   */
  async isBitcoinGeroSyncEnabled(): Promise<boolean> {
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime?.id) {
        return true;
      }
      const flags = await readFeatureFlagMirror();
      return flags['isBitcoinGeroSyncEnabled'] !== false; // default ON; only explicit false = poller
    } catch {
      return true;
    }
  }

  /**
   * Manual Bitcoin refresh (pull-to-refresh). Routes through the SAME path the wallet
   * is syncing on, so a refresh can't race the WS apply or leak a direct 3rd-party call:
   * - WS on (default): resubscribe from the current height. The server replies with a
   *   catch-up delta + current UTxOs/account/tip, applied via onSync under tipMutex.
   * - Kill-switch off: the Esplora one-shot fetch (poller fallback).
   */
  async refreshBitcoin(): Promise<void> {
    if (!this.walletBg || this.walletBg.chain !== Blockchain.BITCOIN) {
      return;
    }
    if (await this.isBitcoinGeroSyncEnabled()) {
      let height = 0;
      try {
        const info = await this.walletBg.getLastSyncInfo();
        if (info && typeof (info as { height?: number }).height === 'number') {
          height = (info as { height: number }).height;
        }
      } catch {
        height = 0;
      }
      // Await the catch-up the resubscribe triggers (mirrors the onForceResync
      // handlers) so the caller's refresh spinner reflects real completion and a
      // server error/timeout surfaces. waitForSync has its own safety timeout.
      webSocketService.pauseSyncCheck();
      try {
        const syncPromise = webSocketService.waitForSync();
        webSocketService.resubscribe(height);
        await syncPromise;
      } finally {
        webSocketService.resumeSyncCheck();
      }
    } else {
      await this.walletBg.syncBitcoinWalletComplete();
    }
  }

  /**
   * Close all other extension popup windows
   * TODO Close sideBar
   */
  private closeAllOtherExtensionPopups(): void {
    if (typeof chrome !== 'undefined' && chrome.windows) {
      chrome.windows.getCurrent(function (currentWindow) {
        const currentId = currentWindow.id;
        chrome.windows.getAll(function (windows) {
          windows.forEach(function (window) {
            if (window.id !== currentId && window.type === 'popup') {
              chrome.windows.remove(window.id!);
            }
          });
        });
      });
    }
  }
}

// Export singleton instance for convenience
export const walletManager = WalletManager.getInstance();
