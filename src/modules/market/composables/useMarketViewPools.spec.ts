// The Pools view names a pool after its non-ADA token (tokenB of a token/token pool), from the
// market list the wallet already holds, and falls back to the decoded asset name or a short unit.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import type { PoolStats } from '@/api/market-terminal-api';

const POLICY = 'cd'.repeat(28);
const SNEK = `${POLICY}534e454b`;
const OTHER = `${'ef'.repeat(28)}00ff`;

const getPoolStats = vi.hoisted(() => vi.fn());
vi.mock('@/api/market-terminal-api', () => ({ default: { getPoolStats } }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return { walletStore: reactive({ loggedWallet: { chain: 'Cardano', network: 'Mainnet' }, config: {} }) };
});
vi.mock('@/modules/market/composables/useMarketData', async () => {
  const { ref } = await import('vue');
  return { marketTokensRef: ref([]) };
});
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (v: number) => v, getCurrencySymbol: () => '$' }),
}));

import { poolTokenSide, resetMarketViewPools, toPoolRows, useMarketViewPools } from './useMarketViewPools';
import { labelOfUnit } from './useMarketViewTokens';

const pool = (extra: Partial<PoolStats>): PoolStats => ({
  poolId: 'p1', dex: 'MINSWAP_V2', tokenA: 'lovelace', tokenB: SNEK, tvlAda: 1_000, volumeAda: 500,
  trades: 3, feesAda: 1.5, feeAprPct: 54.75, ...extra,
});
const lookup = (unit: string) => labelOfUnit(unit, u => (u === SNEK ? { unit: u, ticker: 'SNEK', name: 'Snek', img: 'snek.png', decimals: 0 } as never : undefined));

describe('pool token side', () => {
  it('is the non-ADA token, on either side', () => {
    expect(poolTokenSide(pool({}))).toEqual({ token: SNEK, other: 'lovelace' });
    expect(poolTokenSide(pool({ tokenA: SNEK, tokenB: 'lovelace' }))).toEqual({ token: SNEK, other: 'lovelace' });
  });

  it('is tokenB of a token/token pool', () => {
    expect(poolTokenSide(pool({ tokenA: OTHER, tokenB: SNEK }))).toEqual({ token: SNEK, other: OTHER });
  });

  it('labels rows from the market list, ADA as ADA, an unknown token by a short unit', () => {
    const [row] = toPoolRows([pool({ tokenA: OTHER, tokenB: SNEK })], lookup);
    expect(row.pairLabel).toMatch(/^SNEK \/ /);
    expect(row.token.img).toBe('snek.png');
    expect(row.other.ticker).toContain('...');
    expect(row.tokenUnit).toBe(SNEK);
    expect(toPoolRows([pool({})], lookup)[0].pairLabel).toBe('SNEK / ADA');
  });

  it('keeps the units the API sends: ADA amounts and the APR percent untouched', () => {
    const [row] = toPoolRows([pool({})], lookup);
    expect(row).toMatchObject({ tvlAda: 1_000, volumeAda: 500, feesAda: 1.5, feeAprPct: 54.75, trades: 3 });
  });
});

describe('useMarketViewPools', () => {
  beforeEach(() => {
    resetMarketViewPools();
    getPoolStats.mockReset();
  });

  it('asks for the chosen window, and keeps each answer for a while', async () => {
    getPoolStats.mockResolvedValue({ state: 'ready', data: { window: '24h', from: 0, to: 0, pools: [pool({})] } });
    const view = effectScope().run(() => useMarketViewPools())!;
    await vi.waitFor(() => expect(view.pools.value).toHaveLength(1));
    expect(getPoolStats).toHaveBeenCalledWith({ window: '24h', limit: 200 });

    view.windowChoice.value = '7d';
    await vi.waitFor(() => expect(getPoolStats).toHaveBeenCalledWith({ window: '7d', limit: 200 }));
    view.windowChoice.value = '24h';
    await view.load();
    expect(getPoolStats).toHaveBeenCalledTimes(2);
  });

  it('hides on unavailable', async () => {
    getPoolStats.mockResolvedValue({ state: 'unavailable', status: 404 });
    const view = effectScope().run(() => useMarketViewPools())!;
    await vi.waitFor(() => expect(view.unavailable.value).toBe(true));
  });
});
