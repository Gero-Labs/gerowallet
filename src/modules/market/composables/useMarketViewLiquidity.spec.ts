// The card's Liquidity view. The API's lpShare is a FRACTION (0..1): the view shows a percent.
// Positions under LIQUIDITY_DUST_MIN_ADA (or unvalued) are dust: left out and counted. A failed
// read renders nothing; a route not served here is "unavailable".
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, type AxiosResponse } from 'axios';
import type { WalletLpPosition } from '@/api/market-api';

const getWalletHoldings = vi.hoisted(() => vi.fn());
vi.mock('@/api/market-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/market-api')>(),
  default: { getWalletHoldings },
}));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return { walletStore: reactive({ loggedWallet: { chain: 'Cardano', network: 'Mainnet', stakeAddress: 'stake1u' }, config: {} }) };
});
vi.mock('@/modules/market/composables/useMarketData', async () => {
  const { ref } = await import('vue');
  return { marketTokensRef: ref([]) };
});

import {
  LIQUIDITY_DUST_MIN_ADA, hasListedPosition, loadWalletLiquidity, resetMarketViewLiquidity, splitLiquidityRows, toLiquidityRows,
} from './useMarketViewLiquidity';

const position = (extra: Partial<WalletLpPosition>): WalletLpPosition => ({
  poolId: 'p1', dex: 'MINSWAP_V2', tokenAName: 'ADA', tokenBName: 'SNEK', lpHeld: 10, lpShare: 0.0125,
  underlyingA: 100, underlyingB: 5_000, valueAda: 200, ...extra,
});
const httpError = (status: number) => new AxiosError('x', 'ERR', undefined, undefined, { status } as AxiosResponse);

describe('toLiquidityRows', () => {
  it('turns the fraction into a percent', () => {
    const [row] = toLiquidityRows([position({ lpShare: 0.0125 })]);
    expect(row.sharePercent).toBeCloseTo(1.25);
    expect(row.shareLabel).toBe('1.25');
  });

  it('shows a dust share as below 0.01 and drops an empty one', () => {
    const rows = toLiquidityRows([position({ poolId: 'dust', lpShare: 0.00000001 }), position({ poolId: 'none', lpShare: 0 })]);
    expect(rows.map(r => r.poolId)).toEqual(['dust']);
    expect(rows[0].shareLabel).toBe('<0.01');
  });

  it('uses the locale separator and puts the biggest value first, unvalued last', () => {
    const rows = toLiquidityRows([
      position({ poolId: 'small', valueAda: 5 }),
      position({ poolId: 'tt', valueAda: null }),
      position({ poolId: 'big', valueAda: 900, lpShare: 0.5 }),
    ], 'de-DE');
    expect(rows.map(r => r.poolId)).toEqual(['big', 'small', 'tt']);
    expect(rows[1].shareLabel).toBe('1,25');
  });
});

describe('splitLiquidityRows (dust threshold)', () => {
  it('is 1 ADA', () => {
    expect(LIQUIDITY_DUST_MIN_ADA).toBe(1);
  });

  it('lists positions at or above the threshold, biggest first, and counts the rest as hidden', () => {
    const { rows, hiddenCount } = splitLiquidityRows([
      position({ poolId: 'dust', valueAda: 0.0001, lpShare: 0.00000001 }),
      position({ poolId: 'edge', valueAda: LIQUIDITY_DUST_MIN_ADA }),
      position({ poolId: 'below', valueAda: 0.99 }),
      position({ poolId: 'big', valueAda: 900 }),
      position({ poolId: 'unvalued', valueAda: null }),
      position({ poolId: 'mid', valueAda: 42 }),
    ]);
    expect(rows.map(r => r.poolId)).toEqual(['big', 'mid', 'edge']);
    expect(hiddenCount).toBe(3);
  });

  it('does not count an empty share (no position at all) as hidden dust', () => {
    const { rows, hiddenCount } = splitLiquidityRows([position({ poolId: 'none', lpShare: 0, valueAda: 50 })]);
    expect(rows).toEqual([]);
    expect(hiddenCount).toBe(0);
  });

  it('hasListedPosition: none, only dust, one real', () => {
    expect(hasListedPosition([])).toBe(false);
    expect(hasListedPosition([position({ valueAda: 0.0001 }), position({ valueAda: null })])).toBe(false);
    expect(hasListedPosition([position({ valueAda: 0.0001 }), position({ valueAda: 3 })])).toBe(true);
  });
});

describe('loadWalletLiquidity', () => {
  beforeEach(() => {
    resetMarketViewLiquidity();
    getWalletHoldings.mockReset();
  });

  it('reads once per stake address for a while', async () => {
    getWalletHoldings.mockResolvedValue({ lpPositions: [position({})], lpValueAda: 200 });
    await loadWalletLiquidity('stake1u');
    const second = await loadWalletLiquidity('stake1u');
    expect(getWalletHoldings).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({ state: 'ready', lpValueAda: 200 });
  });

  it('answers unavailable on 404 and rejects (uncached) on a 500', async () => {
    getWalletHoldings.mockRejectedValueOnce(httpError(404));
    expect(await loadWalletLiquidity('a')).toEqual({ state: 'unavailable' });

    getWalletHoldings.mockRejectedValueOnce(httpError(500));
    await expect(loadWalletLiquidity('b')).rejects.toBeTruthy();
    getWalletHoldings.mockResolvedValueOnce({ lpPositions: [], lpValueAda: 0 });
    expect(await loadWalletLiquidity('b')).toMatchObject({ state: 'ready', positions: [] });
  });
});
