import { nextTick } from 'vue';
import { beforeEach, expect, it, vi } from 'vitest';
import { Network } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { PortfolioCacheService } from '@/db/portfolio-cache';
import { useWalletPnl } from './useWalletPnl';

const market = vi.hoisted(() => ({ getWalletPnl: vi.fn(), getWalletHistory: vi.fn() }));
vi.mock('@/api/market-api', () => ({ default: market }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return { walletStore: reactive({ loggedWallet: null }) };
});
vi.mock('@/shared/utils/lastKnown', () => ({ readLastKnown: () => null, writeLastKnown: vi.fn() }));

beforeEach(async () => {
  walletStore.loggedWallet = null;
  await nextTick();
  vi.clearAllMocks();
});

it('skips automatic, manual and history requests for a Musashi watch address', async () => {
  const pnl = useWalletPnl();
  walletStore.loggedWallet = { network: Network.MUSASHI, stakeAddress: 'stake_test1musashi' };
  await nextTick();
  pnl.ensurePnl();
  await pnl.fetchPnl();
  const history = await new PortfolioCacheService().loadForTimeframe('addr_test1watch', '7d');
  expect(history).toEqual({ adaData: [], usdData: [], eurData: [] });
  expect(market.getWalletPnl).not.toHaveBeenCalled();
  expect(market.getWalletHistory).not.toHaveBeenCalled();
});

it('clears prior analytics and ignores a late result when only the network changes', async () => {
  const pnl = useWalletPnl();
  const wallet = { network: Network.PREVIEW, stakeAddress: 'stake_test1shared' };
  const data = { totalRealizedPnlAda: 1, totalUnrealizedPnlAda: 2, tokens: [] };
  market.getWalletPnl.mockResolvedValueOnce({ state: 'ready', data });
  walletStore.loggedWallet = wallet;
  await nextTick();
  expect(pnl.pnlSummary.value).toEqual(data);
  let complete!: () => void;
  market.getWalletPnl.mockImplementationOnce(() => new Promise(resolve => {
    complete = () => resolve({ state: 'ready', data });
  }));
  const pending = pnl.fetchPnl();
  walletStore.loggedWallet = { ...wallet, network: Network.MUSASHI };
  await nextTick();
  expect(pnl.pnlSummary.value).toBeNull();
  expect(pnl.pnlLoading.value).toBe(false);
  complete();
  await pending;
  expect(pnl.pnlSummary.value).toBeNull();
  expect(market.getWalletPnl).toHaveBeenCalledTimes(2);
});
