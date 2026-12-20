import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FluidLendingSnapshot } from '../types';

const pending: Array<(s: FluidLendingSnapshot) => void> = [];
vi.mock('../fluidLendingClient', () => ({
  FluidLendingUnavailableError: class extends Error {},
  loadFluidLending: vi.fn(() => new Promise<FluidLendingSnapshot>((resolve) => { pending.push(resolve); })),
}));
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: { stakeAddress: 'stake1u8test' } } }));

const { useFluidLending } = await import('./useFluidLending');

const snap = (updatedAt: string): FluidLendingSnapshot => ({ source: 'sample', updatedAt, markets: [], lending: [], loans: [] });

describe('useFluidLending', () => {
  beforeEach(() => { pending.length = 0; });

  it('keeps the latest load when an older one answers last', async () => {
    const lending = useFluidLending();
    const first = lending.load();
    const second = lending.load();
    pending[1]!(snap('new'));
    await second;
    expect(lending.isLoading.value).toBe(false);
    pending[0]!(snap('old'));
    await first;
    expect(lending.snapshot.value?.updatedAt).toBe('new');
  });

  it('stays loading until the latest load answers', async () => {
    const lending = useFluidLending();
    const first = lending.load();
    const second = lending.load();
    pending[0]!(snap('old'));
    await first;
    expect(lending.isLoading.value).toBe(true);
    pending[1]!(snap('new'));
    await second;
    expect(lending.isLoading.value).toBe(false);
  });
});
