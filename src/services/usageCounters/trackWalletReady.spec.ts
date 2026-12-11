import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  wallets: {} as Record<number, { id: number; parentWalletId?: number }>,
  trackFunnel: vi.fn(),
  trackUsage: vi.fn(),
}));
vi.mock('@/stores/geroStore', () => ({ geroStore: { get wallets() { return h.wallets; } } }));
vi.mock('./trackFunnel', () => ({ trackFunnel: h.trackFunnel }));
vi.mock('./trackUsage', () => ({ trackUsage: h.trackUsage }));

beforeEach(() => {
  h.wallets = {};
  h.trackFunnel.mockReset();
  h.trackUsage.mockReset();
});

describe('trackWalletReady', () => {
  it('the first wallet on the device is wallet_ready, a later one is wallet_add', async () => {
    const { trackWalletReady } = await import('./trackWalletReady');
    h.wallets = { 1: { id: 1 }, 2: { id: 2, parentWalletId: 1 } };
    trackWalletReady('hardware', { id: 1 });
    expect(h.trackFunnel).toHaveBeenCalledWith({ type: 'wallet_ready', subject: 'hardware' });
    expect(h.trackUsage).not.toHaveBeenCalled();
    h.trackFunnel.mockClear();
    h.wallets = { 1: { id: 1 }, 3: { id: 3 } };
    trackWalletReady('restore', { id: 3 });
    expect(h.trackFunnel).not.toHaveBeenCalled();
    expect(h.trackUsage).toHaveBeenCalledWith({ type: 'feature_done', subject: 'wallet_add' });
  });

  it('an added account or a missing record counts as neither', async () => {
    const { trackWalletReady } = await import('./trackWalletReady');
    h.wallets = { 1: { id: 1 }, 2: { id: 2, parentWalletId: 1 } };
    trackWalletReady('hardware', { id: 2, parentWalletId: 1 });
    trackWalletReady('create', undefined);
    expect(h.trackFunnel).not.toHaveBeenCalled();
    expect(h.trackUsage).not.toHaveBeenCalled();
  });
});
