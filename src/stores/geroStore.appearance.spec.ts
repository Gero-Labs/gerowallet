import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { APPEARANCE_MIRROR_KEY, currentTheme } from '@/shared/appearance/appearance';

const env = vi.hoisted(() => ({ setConfiguration: vi.fn(async () => undefined), broadcast: vi.fn() }));
vi.mock('@/utils/storageSync', () => ({ getContextType: () => 'background' }));
vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: env.broadcast, registerSnapshot: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/db/gero-db', () => ({
  deleteWallet: vi.fn(), createNewWallet: vi.fn(), createNewHardwareWallet: vi.fn(), createAccountWallet: vi.fn(),
  DuplicateWalletError: class extends Error {}, getAllWallets: vi.fn(), setWalletName: vi.fn(), setWalletIcon: vi.fn(),
  updatePrivateKeyAndMnemonic: vi.fn(), setConfiguration: env.setConfiguration,
}));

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
});
