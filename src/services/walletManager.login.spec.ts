import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => {
  const state = { loggedWallet: null as null | { id: number }, isSyncing: false, isLocked: false };
  const loading = { loading: false, isRestoring: false };
  return {
    state, loading, constructed: vi.fn(), lastSync: vi.fn(), waitForSync: vi.fn(),
    storedWallets: vi.fn(async (): Promise<Record<number, unknown>> => ({})),
    syncing: vi.fn((value: boolean) => { state.isSyncing = value; }),
    locked: vi.fn((value: boolean) => { state.isLocked = value; }),
  };
});
vi.mock('@/chrome/walletBg', () => ({
  WalletBg: class {
    id: number;
    chain: string;
    xfp?: string;
    firmwareVersion?: string;
    constructor(wallet: { id: number; chain?: string; xfp?: string; firmwareVersion?: string }) {
      this.id = wallet.id;
      this.chain = wallet.chain ?? 'Cardano';
      this.xfp = wallet.xfp;
      this.firmwareVersion = wallet.firmwareVersion;
      env.constructed(wallet.id);
    }
    getLastSyncInfo = env.lastSync;
  },
}));
vi.mock('@/stores/walletStore', () => ({
  walletStore: env.state,
  default: {
    setSyncing: env.syncing, setLocked: env.locked, clearForWalletSwitch: vi.fn(), resumeRestoredWallet: vi.fn(),
    setLoggedWallet: (wallet: { id: number }) => { env.state.loggedWallet = wallet; },
  },
}));
vi.mock('@/stores/loading', () => ({ default: {
  setLoading: (value: boolean) => { env.loading.loading = value; },
  setRestoring: (value: boolean) => { env.loading.isRestoring = value; },
  setText: vi.fn(), setProgress: vi.fn(),
} }));
vi.mock('@/services/websocket.service', () => ({ default: {
  waitForSync: env.waitForSync, pauseSyncCheck: vi.fn(), resumeSyncCheck: vi.fn(),
} }));
vi.mock('@/utils/networks', () => ({ default: {} }));
vi.mock('@/stores/tokenMetadataStore', () => ({ default: {} }));
vi.mock('@/stores/tapToolsStore', () => ({ default: { clear: vi.fn() } }));
vi.mock('@/db/wallet-db', () => ({ clearDbCache: vi.fn() }));
// Login reads the stored record (resolveGroupSecrets). None by default, so a wallet logs in as given.
vi.mock('@/db/gero-db', () => ({ getAllWallets: env.storedWallets }));
vi.mock('@/stores/musicStore', () => ({ default: {} }));
vi.mock('@/stores/networkStore', () => ({ default: {} }));
vi.mock('@/utils/debug', () => ({ debugLog: vi.fn() }));
vi.mock('@cardano-sdk/core', () => ({ Cardano: {} }));
vi.mock('@/services/crossDevice/crossDeviceBootstrap', () => ({ bootstrapCrossDeviceSigning: vi.fn() }));
vi.mock('@/services/crossDevice/localProverProfile', () => ({ createLocalProverServingOptions: vi.fn(), localProverProfile: {} }));
vi.mock('@/services/crossDevice/crossDeviceSettings', () => ({ loadRemoteSigningSettings: vi.fn(), readRemoteSigningSettings: vi.fn(), saveRemoteSigningSettings: vi.fn() }));
vi.mock('@/services/crossDevice/deviceIdentityStore', () => ({ loadOrCreateDeviceIdentity: vi.fn() }));
vi.mock('@/services/crossDevice/deviceIdentity', () => ({ isDeviceIdConsistent: vi.fn() }));
vi.mock('@/services/crossDevice/registerProof', () => ({ verifyDeviceRegisterProof: vi.fn(), buildDeviceRegisterSubject: vi.fn() }));
vi.mock('@/chrome/supportChatAuth', () => ({ authenticateSupportChat: vi.fn() }));
vi.mock('@/services/crossDevice/deviceProofStore', () => ({ loadDeviceRegisterProof: vi.fn(), saveDeviceRegisterProof: vi.fn() }));
vi.mock('@/services/crossDevice/pairingNonceStore', () => ({ mintPairingNonce: vi.fn(), consumePairingNonce: vi.fn(), peekPairingNonce: vi.fn() }));
vi.mock('@/services/crossDevice/pairingQr', () => ({ buildPairingQrPayload: vi.fn() }));
vi.mock('@/services/crossDevice/crossDeviceTrust', () => ({
  defaultRemoteSigningSettings: () => ({ enabled: false, policy: 'ask', trustedDevices: {} }),
  // The real rule: remote signing on, and the policy set to require it.
  requiresRemoteForSend: (settings: { enabled?: boolean; policy?: string }) => settings.enabled === true && settings.policy === 'require_remote',
}));
vi.mock('@/chrome/mpcSessionCache', () => ({ mpcSessionCache: {} }));
vi.mock('@/chrome/mpcLoginShareCache', () => ({ mpcLoginShareCache: {} }));
vi.mock('@/services/midnight-sync.service', () => ({ default: {} }));
vi.mock('@/chains/midnight/midnightPrivateSyncSession', () => ({}));

type Internals = {
  initializeWallet: () => Promise<void>;
  initializeLastActivityTimestamp: () => Promise<void>;
  verifyUnlockCredentials: () => Promise<boolean>;
};
const wallet = { id: 1, name: 'Test wallet', chain: 'Cardano', network: 'Preprod' };
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  Object.assign(env.state, { loggedWallet: null, isSyncing: false, isLocked: false });
  Object.assign(env.loading, { loading: false, isRestoring: false });
  env.lastSync.mockResolvedValue({ blockNo: 1 });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

async function manager() {
  const { WalletManager } = await import('./walletManager.service');
  const instance = WalletManager.getInstance();
  const internal = instance as unknown as Internals;
  const initialize = vi.spyOn(internal, 'initializeWallet').mockResolvedValue();
  vi.spyOn(internal, 'initializeLastActivityTimestamp').mockResolvedValue();
  vi.spyOn(instance, 'logout').mockImplementation(async () => { env.state.loggedWallet = null; });
  return { instance, initialize };
}

// The connector's checkout and anything else that would sign on this computer ask this before
// they do. "Not known" must hold them as "required" does: the settings loader answers the
// disabled defaults when its read fails, and the settings load a moment after the login.
describe('the trusted-device rule the worker reports for a send', () => {
  const rule = (enabled: boolean, policy: 'ask' | 'require_remote') => ({ enabled, policy, trustedDevices: {}, serveProofs: false });
  type Loader = { loadRemoteSigning(walletId: number): Promise<void>; currentWalletId: number | null };

  it('is unknown until the open wallet\'s own settings were read, and for a read that failed', async () => {
    const { instance } = await manager();
    const settings = await import('@/services/crossDevice/crossDeviceSettings');
    const read = vi.mocked(settings.readRemoteSigningSettings);
    const internal = instance as unknown as Loader;
    internal.currentWalletId = null;
    expect(instance.trustedDeviceRuleForSend()).toBe('unknown');
    internal.currentWalletId = wallet.id;
    expect(instance.trustedDeviceRuleForSend()).toBe('unknown');

    read.mockResolvedValueOnce(rule(true, 'require_remote'));
    await internal.loadRemoteSigning(wallet.id);
    expect(instance.trustedDeviceRuleForSend()).toBe('required');
    read.mockResolvedValueOnce(rule(true, 'ask'));
    await internal.loadRemoteSigning(wallet.id);
    expect(instance.trustedDeviceRuleForSend()).toBe('not_required');
    read.mockResolvedValueOnce(rule(false, 'require_remote'));
    await internal.loadRemoteSigning(wallet.id);
    expect(instance.trustedDeviceRuleForSend()).toBe('not_required');

    // The read fails: the settings in memory are the disabled defaults, and say nothing.
    read.mockResolvedValueOnce(null);
    await internal.loadRemoteSigning(wallet.id);
    expect(instance.trustedDeviceRuleForSend()).toBe('unknown');
    expect(instance.getRemoteSigningSettings()).toMatchObject({ enabled: false, policy: 'ask' });

    // Settings read for one wallet say nothing about another that is open by now.
    read.mockResolvedValueOnce(rule(true, 'ask'));
    await internal.loadRemoteSigning(wallet.id);
    internal.currentWalletId = wallet.id + 1;
    expect(instance.trustedDeviceRuleForSend()).toBe('unknown');
    internal.currentWalletId = null;
  });
});

describe('wallet login after worker startup', () => {
  it.each(['switch', 'logout'])('does not unlock after %s during credential verification', async action => {
    const { instance } = await manager();
    await instance.login(wallet);
    env.state.isLocked = true;
    const verified = deferred();
    vi.spyOn(instance as unknown as Internals, 'verifyUnlockCredentials')
      .mockImplementation(async () => { await verified.promise; return true; });
    const result = instance.unlock('public-test-password');
    if (action === 'switch') await instance.login({ ...wallet, id: 2 });
    else await instance.logout();
    env.locked.mockClear();
    verified.resolve();
    await expect(result).rejects.toThrow('unlock-target-changed');
    expect(env.locked).not.toHaveBeenCalled();
    expect(env.state.isLocked).toBe(true);
  });
  // The Keystone signers read both from loggedWallet (keystone.ts createKeystoneSignRequest).
  it('carries a Keystone\'s fingerprint and paired firmware version to the logged wallet', async () => {
    const { instance } = await manager();
    await instance.login({ ...wallet, type: 'Keystone', xfp: '0a1b2c3d', firmwareVersion: '3.2.0' });
    expect(env.state.loggedWallet).toMatchObject({ xfp: '0a1b2c3d', firmwareVersion: '3.2.0' });
  });

  // A worker restart logs in with the persisted loggedWallet, which may predate a re-pairing.
  it('logs a Keystone in with the firmware version stored on its record', async () => {
    const { instance } = await manager();
    const persisted = { ...wallet, type: 'Keystone', xfp: '0a1b2c3d', firmwareVersion: '1.7.2' };
    env.storedWallets.mockResolvedValueOnce({ [wallet.id]: { ...persisted, firmwareVersion: '3.2.0' } });
    await instance.login(persisted);
    expect(env.state.loggedWallet).toMatchObject({ xfp: '0a1b2c3d', firmwareVersion: '3.2.0' });
  });

  // The persisted loggedWallet is hydrated from chrome.storage.local, which any content script
  // can rewrite, and the Keystone signer gates pool registrations on the version.
  it('logs a Keystone whose record carries no firmware version in with none, whatever the login object says', async () => {
    const { instance } = await manager();
    const stored = { ...wallet, type: 'Keystone', xfp: '0a1b2c3d' };
    env.storedWallets.mockResolvedValueOnce({ [wallet.id]: stored });
    await instance.login({ ...stored, firmwareVersion: '9.9.9' });
    expect(env.state.loggedWallet).toMatchObject({ xfp: '0a1b2c3d' });
    expect(env.state.loggedWallet).not.toHaveProperty('firmwareVersion', '9.9.9');
  });

  it('does not restart syncing or unlock an already initialized wallet', async () => {
    const { instance } = await manager();
    const first = await instance.login(wallet);
    env.state.isLocked = true;
    env.syncing.mockClear();
    const again = await instance.login(wallet);
    expect(again).toBe(first);
    expect(env.constructed).toHaveBeenCalledTimes(1);
    expect(env.syncing).not.toHaveBeenCalled();
    expect(env.locked).not.toHaveBeenCalled();
    expect(env.state).toMatchObject({ isLocked: true, isSyncing: false });
    expect(env.loading).toEqual({ loading: false, isRestoring: false });
  });

  it('joins automatic startup when the user clicks the same wallet before initialization completes', async () => {
    const { instance, initialize } = await manager();
    const ready = deferred();
    initialize.mockReturnValue(ready.promise);
    const automatic = instance.login(wallet);
    const click = instance.login(wallet);
    // Construction follows the stored-record read (resolveGroupSecrets).
    await vi.waitFor(() => expect(env.constructed).toHaveBeenCalled());
    expect(env.constructed).toHaveBeenCalledTimes(1);
    expect(env.state.isSyncing).toBe(true);
    ready.resolve();
    const [first, second] = await Promise.all([automatic, click]);
    expect(first).toBe(second);
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(env.state.isSyncing).toBe(false);
  });

  it('keeps repeated callers waiting through the initial chain catch-up', async () => {
    const { instance } = await manager();
    const caughtUp = deferred();
    env.lastSync.mockResolvedValue(null);
    env.waitForSync.mockReturnValue(caughtUp.promise);
    const automatic = instance.login(wallet);
    await vi.waitFor(() => expect(instance.getWalletBg()).not.toBeNull());
    let clickedReady = false;
    const click = instance.login(wallet).then(value => { clickedReady = true; return value; });
    await Promise.resolve();
    expect(clickedReady).toBe(false);
    expect(env.state.isSyncing).toBe(true);
    caughtUp.resolve();
    const [first, second] = await Promise.all([automatic, click]);
    expect(first).toBe(second);
    expect(env.constructed).toHaveBeenCalledTimes(1);
    expect(env.state.isSyncing).toBe(false);
  });

  it('releases transient state after failure and permits a new attempt', async () => {
    const { instance, initialize } = await manager();
    initialize.mockRejectedValueOnce(new Error('initialization failed'));
    const results = await Promise.allSettled([instance.login(wallet), instance.login(wallet)]);
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
    expect(instance.logout).toHaveBeenCalledTimes(1);
    expect(env.state.isSyncing).toBe(false);
    expect(env.loading).toEqual({ loading: false, isRestoring: false });
    await expect(instance.login(wallet)).resolves.not.toBeNull();
    expect(env.constructed).toHaveBeenCalledTimes(2);
  });
});

// A worker that starts again logs the persisted wallet back in. Emptying the store first sent every open
// page an empty wallet and then the whole wallet again (26M code units for a large one), so the data the
// store was restored with stays when it is this same Cardano wallet. Everything else is a switch.
describe('the store a worker restart logs back in to', () => {
  async function storeCalls() {
    const store = (await import('@/stores/walletStore')).default as unknown as {
      clearForWalletSwitch: ReturnType<typeof vi.fn>;
      resumeRestoredWallet: ReturnType<typeof vi.fn>;
    };
    return store;
  }

  it('keeps the data restored for this Cardano wallet', async () => {
    const { instance } = await manager();
    env.state.loggedWallet = { id: 1, chain: 'Cardano' } as { id: number };
    await instance.login(wallet);
    const store = await storeCalls();
    expect(store.resumeRestoredWallet).toHaveBeenCalledTimes(1);
    expect(store.clearForWalletSwitch).not.toHaveBeenCalled();
  });

  it.each([
    ['no wallet was restored', null, wallet],
    ['another wallet was restored', { id: 2, chain: 'Cardano' }, wallet],
    ['the wallet is not a Cardano wallet', { id: 1, chain: 'Bitcoin' }, { ...wallet, chain: 'Bitcoin' }],
  ])('empties it when %s', async (_case, restored, requested) => {
    const { instance } = await manager();
    env.state.loggedWallet = restored as { id: number } | null;
    await instance.login(requested);
    const store = await storeCalls();
    expect(store.clearForWalletSwitch).toHaveBeenCalledTimes(1);
    expect(store.resumeRestoredWallet).not.toHaveBeenCalled();
  });

  it('empties it for a switch made after startup, even back to a wallet logged in before', async () => {
    const { instance } = await manager();
    env.state.loggedWallet = { id: 1, chain: 'Cardano' } as { id: number };
    await instance.login(wallet);
    await instance.login({ ...wallet, id: 2 });
    await instance.login(wallet);
    const store = await storeCalls();
    expect(store.resumeRestoredWallet).toHaveBeenCalledTimes(1);
    expect(store.clearForWalletSwitch).toHaveBeenCalledTimes(2);
  });
});

describe('a Bitcoin login, whose store every login empties', () => {
  const bitcoin = { ...wallet, chain: 'Bitcoin', network: 'Testnet' };

  it('waits for the catch-up before the dashboard opens, not only on the first restore', async () => {
    const { instance } = await manager();
    const caughtUp = deferred();
    env.waitForSync.mockReturnValue(caughtUp.promise);
    let loggedIn = false;
    const login = instance.login(bitcoin).then(() => { loggedIn = true; });
    await vi.waitFor(() => expect(env.waitForSync).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(loggedIn).toBe(false);
    expect(env.state.isSyncing).toBe(true);
    caughtUp.resolve();
    await login;
    expect(env.state.isSyncing).toBe(false);
  });

  it('opens the dashboard anyway when the catch-up takes too long', async () => {
    vi.useFakeTimers();
    try {
      const { instance } = await manager();
      const { BTC_LOGIN_CATCH_UP_WAIT_MS } = await import('./walletManager.service');
      env.waitForSync.mockReturnValue(new Promise<void>(() => undefined));
      const login = instance.login(bitcoin);
      await vi.waitFor(() => expect(env.waitForSync).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(BTC_LOGIN_CATCH_UP_WAIT_MS);
      await login;
      expect(env.state.isSyncing).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['a logout', null],
    ['a switch to another wallet', { id: 2 }],
  ])('does not restart the sync check when the catch-up lands after %s', async (_case, next) => {
    vi.useFakeTimers();
    try {
      const { instance } = await manager();
      const { BTC_LOGIN_CATCH_UP_WAIT_MS } = await import('./walletManager.service');
      const socket = (await import('@/services/websocket.service')).default as unknown as { resumeSyncCheck: ReturnType<typeof vi.fn> };
      const caughtUp = deferred();
      env.waitForSync.mockReturnValue(caughtUp.promise);
      const login = instance.login(bitcoin);
      await vi.waitFor(() => expect(env.waitForSync).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(BTC_LOGIN_CATCH_UP_WAIT_MS);
      await login;
      (instance as unknown as { walletBg: unknown }).walletBg = next;
      caughtUp.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(socket.resumeSyncCheck).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not wait on a Cardano login that has synced before', async () => {
    const { instance } = await manager();
    await instance.login(wallet);
    expect(env.waitForSync).not.toHaveBeenCalled();
  });
});
