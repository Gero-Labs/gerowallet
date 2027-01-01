// After the stored secrets of a wallet move to `gpw2`, the copies in memory follow:
// the signing wallet, and the store's logged wallet, which is persisted. A password
// change that finishes during the upgrade wins over it, in both.
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ migrate: vi.fn() }));
vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(async () => undefined), disconnect: vi.fn() } }));
vi.mock('@/chrome/secretMigration', () => ({ migrateWalletSecrets: env.migrate }));

import { WalletBg } from './walletBg';
import WalletStore from '@/stores/walletStore';
import { Blockchain, Network, WalletType } from '@/models/types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- minimal stand-in for the chrome namespace
(globalThis as any).chrome = {
  alarms: {
    getAll: (cb: (alarms: unknown[]) => void) => cb([]),
    clear: vi.fn(),
    create: vi.fn(),
    onAlarm: { addListener: vi.fn(), removeListener: vi.fn(), hasListener: () => false },
  },
  storage: { local: { set: vi.fn(), get: vi.fn() } },
  runtime: {},
};

// A public preprod account key: the worker parses it on construction.
const XPUB = 'acct_xvk14hczmhwlqeadp0f3m7vzgda9suxdpl73hvwzk9jhmfm3kzv05hwhyxdd40a0hac6u39ws58ek3y0kkcvwx08ds6s80qhasqqgmtgyzcreur64';
const OLD = { encryptedPrivateKey: 'old-key', encryptedMnemonic: 'old-phrase' };
const UPGRADED = { encryptedPrivateKey: 'gpw2-key', encryptedMnemonic: 'gpw2-phrase' };
const ROTATED = { encryptedPrivateKey: 'new-password-key', encryptedMnemonic: 'new-password-phrase' };

const record = (id: number, extra: Record<string, unknown> = {}) => ({
  id, name: 'upgrade', chain: Blockchain.CARDANO, network: Network.PREPROD, type: WalletType.Normal,
  publicKey: XPUB, accountIndex: 0, encryptionMethod: 'password' as const, ...OLD, ...extra,
});
const blobs = (holder: unknown) => {
  const { encryptedPrivateKey, encryptedMnemonic } = holder as typeof OLD;
  return { encryptedPrivateKey, encryptedMnemonic };
};
const logged = () => WalletStore.state.loggedWallet;
const upgrade = (wallet: WalletBg) => (wallet as unknown as { upgradeStoredSecrets(p: string): Promise<void> }).upgradeStoredSecrets('pw');

describe('WalletBg after the stored-secret upgrade', () => {
  beforeEach(() => {
    env.migrate.mockReset();
    WalletStore.setLoggedWallet(null);
  });

  it.each(['migrated', 'already-current'])('replaces the old blobs in the wallet and in the logged wallet (%s)', async (outcome) => {
    env.migrate.mockResolvedValue({ outcome, ...UPGRADED });
    const wallet = new WalletBg(record(961_001));
    WalletStore.setLoggedWallet(record(961_001));
    await upgrade(wallet);
    expect(blobs(wallet)).toEqual(UPGRADED);
    expect(blobs(logged())).toEqual(UPGRADED);
    expect(logged()).toMatchObject({ id: 961_001, name: 'upgrade' });
  });

  it('keeps the blobs of a password change that finished during the upgrade', async () => {
    const wallet = new WalletBg(record(961_002));
    WalletStore.setLoggedWallet(record(961_002));
    env.migrate.mockImplementation(async () => {
      Object.assign(wallet, ROTATED);
      WalletStore.setLoggedWallet({ ...logged(), ...ROTATED });
      return { outcome: 'cas_conflict', ...UPGRADED };
    });
    await upgrade(wallet);
    expect(blobs(wallet)).toEqual(ROTATED);
    expect(blobs(logged())).toEqual(ROTATED);
  });

  it('an added account takes the blobs of its account #0', async () => {
    env.migrate.mockResolvedValue({ outcome: 'migrated', ...UPGRADED });
    const added = record(961_004, { secretsWalletId: 961_003 });
    const wallet = new WalletBg(added);
    WalletStore.setLoggedWallet(added);
    await upgrade(wallet);
    expect(env.migrate).toHaveBeenCalledWith(961_003, 'pw');
    expect(blobs(logged())).toEqual(UPGRADED);
  });

  it('leaves another wallet, logged in meanwhile, alone', async () => {
    const wallet = new WalletBg(record(961_005));
    WalletStore.setLoggedWallet(record(961_005));
    env.migrate.mockImplementation(async () => {
      WalletStore.setLoggedWallet(record(961_006));
      return { outcome: 'migrated', ...UPGRADED };
    });
    await upgrade(wallet);
    expect(blobs(logged())).toEqual(OLD);
  });

  it('changes nothing when the upgrade hands back no blobs', async () => {
    env.migrate.mockResolvedValue({ outcome: 'readback_fail' });
    const wallet = new WalletBg(record(961_007));
    WalletStore.setLoggedWallet(record(961_007));
    await upgrade(wallet);
    expect(blobs(wallet)).toEqual(OLD);
    expect(blobs(logged())).toEqual(OLD);
  });
});
