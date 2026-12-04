// The backup dialog closes when setBackup resolves, and whoever opened it (the invitation review)
// asks the worker, which reads the wallet DB's `backup` row. So setBackup must not resolve before
// that row is written.
import { describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ write: vi.fn() }));
vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));
vi.mock('@/db/wallet-db', async (original) => ({ ...(await original<object>()), setWalletConfiguration: db.write }));

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- minimal stand-in for the chrome namespace
(globalThis as any).chrome = {
  alarms: { getAll: (cb: (alarms: unknown[]) => void) => cb([]), clear: vi.fn() },
  tabs: { query: vi.fn() },
};

import WalletStore, { walletStore } from './walletStore';

describe('WalletStore.setBackup', () => {
  it('resolves only after the backup row is written', async () => {
    let written!: () => void;
    db.write.mockReturnValue(new Promise<void>(resolve => { written = resolve; }));
    Object.assign(walletStore, { loggedWallet: { id: 7 }, config: { backup: false } });

    let done = false;
    const pending = WalletStore.setBackup(true).then(() => { done = true; });
    await Promise.resolve();
    expect(db.write).toHaveBeenCalledWith(7, 'backup', true);
    expect(walletStore.config.backup).toBe(true);
    expect(done).toBe(false);

    written();
    await pending;
    expect(done).toBe(true);
  });

  it('rejects when the row cannot be written', async () => {
    db.write.mockRejectedValue(new Error('closed'));
    Object.assign(walletStore, { loggedWallet: { id: 7 }, config: { backup: false } });
    await expect(WalletStore.setBackup(true)).rejects.toThrow('closed');
  });
});
