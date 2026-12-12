/**
 * Liquidity pools with their figures over a window (GET /api/dex/pools/stats). Units
 * (PoolStats): tvlAda, volumeAda, feesAda in ADA; feeAprPct is a PERCENT; tokenA is 'lovelace'
 * for an ADA pool, otherwise policy id + hex asset name.
 *
 * Fee attribution on the engine starts in December 2026, so a longer window undercounts fees,
 * APR and (for the first weeks) volume; the view says so.
 */
import { ref, watch } from 'vue';
import terminalApi, { type MarketWindow, type PoolStats } from '@/api/market-terminal-api';
import { isAdaUnit, isMarketViewWallet, type TokenLabel } from './useMarketViewTokens';

export const POOL_WINDOWS: readonly MarketWindow[] = ['24h', '7d', '30d'];
/** The route's maximum: pools are listed by volume, so this is the busiest 200. */
export const POOLS_LIMIT = 200;
/** How long one window's answer is shown before it is asked again. */
export const POOLS_CACHE_MS = 2 * 60_000;

export interface PoolRow {
  key: string;
  poolId: string;
  dex: string;
  /** The side a row opens and is named after first: the non-ADA token (tokenB of a token/token pool). */
  tokenUnit: string;
  other: TokenLabel;
  token: TokenLabel;
  pairLabel: string;
  tvlAda: number | null;
  volumeAda: number;
  trades: number;
  feesAda: number;
  feeAprPct: number | null;
}

/** The non-ADA side of a pool; for a token/token pool, tokenB. */
export function poolTokenSide(pool: Pick<PoolStats, 'tokenA' | 'tokenB'>): { token: string; other: string } {
  if (isAdaUnit(pool.tokenB) && !isAdaUnit(pool.tokenA)) return { token: pool.tokenA, other: pool.tokenB };
  return { token: pool.tokenB, other: pool.tokenA };
}

/** API pools → rows, labelled through the market list. Pure. */
export function toPoolRows(pools: readonly PoolStats[], tokenLabel: (unit: string) => TokenLabel): PoolRow[] {
  return pools.map((pool) => {
    const side = poolTokenSide(pool);
    const token = tokenLabel(side.token);
    const other = tokenLabel(side.other);
    return {
      key: `${pool.poolId}:${pool.dex}`,
      poolId: pool.poolId,
      dex: pool.dex,
      tokenUnit: token.unit,
      token,
      other,
      pairLabel: `${token.ticker} / ${other.ticker}`,
      tvlAda: pool.tvlAda ?? null,
      volumeAda: Number(pool.volumeAda) || 0,
      trades: Number(pool.trades) || 0,
      feesAda: Number(pool.feesAda) || 0,
      feeAprPct: pool.feeAprPct ?? null,
    };
  });
}

const cache = new Map<MarketWindow, { at: number; pools: PoolStats[] }>();

/** Test hook. */
export function resetMarketViewPools(): void {
  cache.clear();
}

export function useMarketViewPools() {
  const windowChoice = ref<MarketWindow>('24h');
  const pools = ref<PoolStats[]>([]);
  const loading = ref(false);
  const failed = ref(false);
  const unavailable = ref(false);
  let seq = 0;

  async function load(force = false) {
    const win = windowChoice.value;
    const mine = ++seq;
    if (!isMarketViewWallet()) {
      pools.value = [];
      loading.value = false;
      return;
    }
    const hit = cache.get(win);
    if (hit && !force && Date.now() - hit.at < POOLS_CACHE_MS) {
      pools.value = hit.pools;
      failed.value = false;
      loading.value = false;
      return;
    }
    loading.value = true;
    failed.value = false;
    try {
      const result = await terminalApi.getPoolStats({ window: win, limit: POOLS_LIMIT });
      if (mine !== seq) return;
      if (result.state === 'unavailable') {
        unavailable.value = true;
        pools.value = [];
        return;
      }
      unavailable.value = false;
      const list = Array.isArray(result.data?.pools) ? result.data.pools : [];
      cache.set(win, { at: Date.now(), pools: list });
      pools.value = list;
    } catch {
      if (mine === seq) {
        failed.value = true;
        pools.value = [];
      }
    } finally {
      if (mine === seq) loading.value = false;
    }
  }

  watch(windowChoice, () => void load(), { immediate: true });

  return { windowChoice, pools, loading, failed, unavailable, load };
}
