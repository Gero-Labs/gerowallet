import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { APPEARANCE_MIRROR_KEY, currentTheme } from '@/shared/appearance/appearance';

const env = vi.hoisted(() => ({ setConfiguration: vi.fn(async () => undefined), broadcast: vi.fn() }));
vi.mock('@/utils/storageSync', () => ({ getContextType: () => 'background' }));
vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: env.broadcast, registerSnapshot: vi.fn(), registerBulkSnapshot: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/db/gero-db', () => ({
  deleteWallet: vi.fn(), createNewWallet: vi.fn(), createNewHardwareWallet: vi.fn(), createAccountWallet: vi.fn(),
  DuplicateWalletError: class extends Error {}, getAllWallets: vi.fn(), setWalletName: vi.fn(), setWalletIcon: vi.fn(),
  updatePrivateKeyAndMnemonic: vi.fn(), setConfiguration: env.setConfiguration,
}));

// Lets the store's dynamic import of gero-db reach setConfiguration.
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('setAppearance', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('stores the choice in gero-db and shows it at once', async () => {
    vi.stubGlobal('chrome', { storage: { local: { set: vi.fn(async () => undefined) } }, runtime: {} });
    const { default: store, geroStore } = await import('./geroStore');

    await store.setAppearance('light');
    expect(geroStore.config.appearance).toBe('light');
    expect(env.setConfiguration).toHaveBeenLastCalledWith('appearance', 'light');
  });

  it("puts the previous choice back when it can't be saved", async () => {
    vi.stubGlobal('chrome', { storage: { local: { set: vi.fn(async () => undefined) } }, runtime: {} });
    const { default: store, geroStore } = await import('./geroStore');
    geroStore.config.appearance = 'dark';
    env.setConfiguration.mockRejectedValueOnce(new Error('database closed'));

    await expect(store.setAppearance('system')).rejects.toThrow('database closed');
    expect(geroStore.config.appearance).toBe('dark');
  });

  it('puts the shown theme back when the first ever save fails', async () => {
    vi.stubGlobal('chrome', { storage: { local: { set: vi.fn(async () => undefined) } }, runtime: {} });
    const { default: store, geroStore } = await import('./geroStore');
    const { startAppearanceSync } = await import('@/shared/appearance/useAppearance');
    localStorage.clear();
    document.documentElement.dataset['theme'] = 'dark';
    delete geroStore.config.appearance;
    startAppearanceSync();
    env.setConfiguration.mockImplementationOnce(async () => {
      await nextTick();
      await nextTick();
      expect(currentTheme()).toBe('light'); // the optimistic choice was applied
      throw new Error('database closed');
    });

    await expect(store.setAppearance('light')).rejects.toThrow('database closed');
    expect(geroStore.config.appearance).toBeUndefined();
    expect(currentTheme()).toBe('dark');
    expect(localStorage.getItem(APPEARANCE_MIRROR_KEY)).toBeNull();
  });

  it('ignores an older save that fails once a newer choice was made', async () => {
    vi.stubGlobal('chrome', { storage: { local: { set: vi.fn(async () => undefined) } }, runtime: {} });
    const { default: store, geroStore } = await import('./geroStore');
    geroStore.config.appearance = 'dark';
    let failA: (error: Error) => void = () => {};
    env.setConfiguration.mockImplementationOnce(() => new Promise((_resolve, reject) => { failA = reject; }));
    const broadcasts = () => env.broadcast.mock.calls.length;

    const a = store.setAppearance('light');
    await settle();
    const b = store.setAppearance('system');
    const before = broadcasts();
    failA(new Error('database closed'));

    // A is superseded: it neither rejects nor puts 'dark' back over the newer choice.
    await expect(a).resolves.toBeUndefined();
    expect(geroStore.config.appearance).toBe('system');
    expect(broadcasts()).toBe(before);
    await b;
    expect(geroStore.config.appearance).toBe('system');
    expect(env.setConfiguration).toHaveBeenLastCalledWith('appearance', 'system');
  });

  it('rolls back to the last saved choice when the newest save fails', async () => {
    vi.stubGlobal('chrome', { storage: { local: { set: vi.fn(async () => undefined) } }, runtime: {} });
    const { default: store, geroStore } = await import('./geroStore');
    geroStore.config.appearance = 'dark';
    let saveA: () => void = () => {};
    env.setConfiguration.mockImplementationOnce(() => new Promise<undefined>((resolve) => { saveA = () => resolve(undefined); }));
    env.setConfiguration.mockRejectedValueOnce(new Error('database closed'));

    env.setConfiguration.mockClear();

    const a = store.setAppearance('light');
    await settle();
    const b = store.setAppearance('system');
    await settle();
    // Serialized: B's write has not started while A's is still pending.
    expect(env.setConfiguration).toHaveBeenCalledTimes(1);
    expect(env.setConfiguration).toHaveBeenLastCalledWith('appearance', 'light');
    const bFails = expect(b).rejects.toThrow('database closed');
    saveA();
    await a;
    await bFails;
    expect(env.setConfiguration).toHaveBeenCalledTimes(2);
    expect(geroStore.config.appearance).toBe('light');
  });

  it('does not let a hung write block a later save', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('chrome', { storage: { local: { set: vi.fn(async () => undefined) } }, runtime: {} });
      const { default: store, geroStore } = await import('./geroStore');
      geroStore.config.appearance = 'dark';
      env.setConfiguration.mockClear();
      env.setConfiguration.mockImplementationOnce(() => new Promise<undefined>(() => {}));

      const a = store.setAppearance('light');
      const aSettled = expect(a).resolves.toBeUndefined();
      await vi.advanceTimersByTimeAsync(0);
      const b = store.setAppearance('system');
      await vi.advanceTimersByTimeAsync(11_000);
      await aSettled;
      await b;

      expect(env.setConfiguration).toHaveBeenLastCalledWith('appearance', 'system');
      expect(geroStore.config.appearance).toBe('system');
    } finally {
      vi.useRealTimers();
    }
  });
});
