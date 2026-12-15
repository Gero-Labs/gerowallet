import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageTypes } from '@/models/MessageTypes';
import { loginFromPanel } from './panelLogin';

const { send, subscribe, unsubscribe } = vi.hoisted(() => ({
  send: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn(),
}));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: send } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe } }));

const wallet = { id: 7, name: 'Test', chain: 'Cardano', network: 'Preprod' };

describe('Mini Gero login across worker restarts', () => {
  let update: (values: Record<string, unknown>) => void;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    subscribe.mockImplementation((_store, listener) => {
      update = listener;
      return unsubscribe;
    });
    send.mockResolvedValue({ error: 'The message channel closed before a response was received' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([true, false])('honours a definitive login reply (%s) without waiting for the store', async success => {
    send.mockResolvedValue({ data: { success } });
    await expect(loginFromPanel(wallet)).resolves.toBe(success);
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('closes the switcher on a fresh unlocked snapshot for the selected wallet without repeating LOGIN', async () => {
    const login = loginFromPanel(wallet);
    await Promise.resolve();
    expect(subscribe).toHaveBeenCalledWith('walletStore', expect.any(Function), { refresh: true });
    update({ loggedWallet: wallet });
    update({ isLocked: false });
    expect(unsubscribe).not.toHaveBeenCalled();
    update({ loggedWallet: wallet, isLocked: false });
    await expect(login).resolves.toBe(true);
    expect(send).toHaveBeenCalledExactlyOnceWith({ method: MessageTypes.LOGIN, data: { wallet } });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { loggedWallet: { ...wallet, id: 8 }, isLocked: false },
    { loggedWallet: null, isLocked: false },
    { loggedWallet: wallet, isLocked: true },
    { loggedWallet: wallet, isLocked: undefined },
  ])('does not claim success when the worker restores %o', async snapshot => {
    const login = loginFromPanel(wallet);
    await Promise.resolve();
    update(snapshot);
    await expect(login).resolves.toBe(false);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('stops waiting and releases its listener when no snapshot arrives', async () => {
    send.mockResolvedValue(undefined);
    const login = loginFromPanel(wallet);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(login).resolves.toBe(false);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
