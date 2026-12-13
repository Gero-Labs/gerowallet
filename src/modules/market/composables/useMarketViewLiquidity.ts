/**
 * The wallet's liquidity positions, from GET /api/wallet/{stake}/holdings (market-api
 * getWalletHoldings, `lpPositions`). Read once per stake address and kept for a few minutes, so
 * the chip-availability probe and the card's Liquidity view share one request.
 *
 * Units (WalletLpPosition): `lpShare` is a FRACTION 0..1, `underlyingA/B` are whole units
 * (decimals applied, ADA in ADA), `valueAda` is ADA or null for a token/token pool without TVL.
 */
import { computed, ref, watch } from 'vue';
import axios from 'axios';
import marketApi, { type WalletLpPosition } from '@/api/market-api';
import { MARKET_UNAVAILABLE_STATUSES } from '@/api/market-terminal-api';
import { walletStore } from '@/stores/walletStore';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import { formatPercentOfFraction } from '@/shared/utils/format';
import { isMarketViewWallet } from './useMarketViewTokens';

export type LiquidityLoad =
  | { state: 'ready'; positions: WalletLpPosition[]; lpValueAda: number }
  | { state: 'unavailable' };

/** How long one read of the holdings answers for the page. */
export const LIQUIDITY_CACHE_MS = 5 * 60_000;

const cache = new Map<string, { at: number; promise: Promise<LiquidityLoad> }>();

/** Test hook: forget every cached read. */
export function resetMarketViewLiquidity(): void {
  cache.clear();
}

/**
 * The positions of one stake address. 'unavailable' when the route is not served here (403, 404,
 * 405, 501); other failures reject and are not cached, so the next caller asks again.
 */
export function loadWalletLiquidity(stakeAddress: string, force = false): Promise<LiquidityLoad> {
  const hit = cache.get(stakeAddress);
  if (hit && !force && Date.now() - hit.at < LIQUIDITY_CACHE_MS) return hit.promise;
  const promise = marketApi.getWalletHoldings(stakeAddress).then(
    (holdings): LiquidityLoad => ({
      state: 'ready',
      positions: Array.isArray(holdings?.lpPositions) ? holdings.lpPositions : [],
      lpValueAda: Number(holdings?.lpValueAda) || 0,
    }),
    (err: unknown): LiquidityLoad => {
      if (axios.isAxiosError(err) && err.response && MARKET_UNAVAILABLE_STATUSES.includes(err.response.status)) {
        return { state: 'unavailable' };
      }
      cache.delete(stakeAddress);
      throw err;
    },
  );
  cache.set(stakeAddress, { at: Date.now(), promise });
  return promise;
}

export interface LiquidityRow {
  key: string;
  poolId: string;
  dex: string;
  tokenAName: string;
  tokenBName: string;
  /** Pool share as a PERCENT (0..100), converted from the API's fraction. */
  sharePercent: number;
  /** The share for display, without the % sign ('<0.01' for a dust share). */
  shareLabel: string;
  underlyingA: number;
  underlyingB: number;
  valueAda: number | null;
}

const MIN_SHOWN_PERCENT = 0.01;

/**
 * A position worth less than this (ADA), or with no value at all, is dust and is not listed. The
 * service (cardano-market-data WalletService.buildLpPositions) matches the wallet's LP tokens to
 * pools by LP policy id only, so a wallet holding one LP token of a shared-policy DEX gets a row
 * for every pool of that DEX, nearly all of them near zero.
 */
export const LIQUIDITY_DUST_MIN_ADA = 1;

/** True when the position is worth listing: valued, and at or above LIQUIDITY_DUST_MIN_ADA. */
export function isListedPosition(p: WalletLpPosition | null | undefined): p is WalletLpPosition {
  return !!p
    && Number.isFinite(p.lpShare) && p.lpShare > 0
    && p.valueAda != null && Number.isFinite(p.valueAda) && p.valueAda >= LIQUIDITY_DUST_MIN_ADA;
}

/** True when at least one position is worth listing (the card's Liquidity chip). */
export function hasListedPosition(positions: readonly WalletLpPosition[]): boolean {
  return positions.some(isListedPosition);
}

/**
 * API positions → table rows: dust left out (counted in `hiddenCount`), the rest biggest value
 * first. Pure.
 */
export function splitLiquidityRows(
  positions: readonly WalletLpPosition[],
  localeCode = 'en-US',
): { rows: LiquidityRow[]; hiddenCount: number } {
  const real = positions.filter(p => p && Number.isFinite(p.lpShare) && p.lpShare > 0);
  const listed = real.filter(isListedPosition);
  return { rows: toLiquidityRows(listed, localeCode), hiddenCount: real.length - listed.length };
}

/** API positions → table rows (no dust filter), biggest value first (unvalued last). Pure. */
export function toLiquidityRows(positions: readonly WalletLpPosition[], localeCode = 'en-US'): LiquidityRow[] {
  return positions
    .filter(p => p && Number.isFinite(p.lpShare) && p.lpShare > 0)
    .map((p) => {
      const fraction = Math.min(p.lpShare, 1);
      const sharePercent = fraction * 100;
      return {
        key: p.poolId,
        poolId: p.poolId,
        dex: p.dex,
        tokenAName: p.tokenAName,
        tokenBName: p.tokenBName,
        sharePercent,
        shareLabel: sharePercent < MIN_SHOWN_PERCENT
          ? `<${(MIN_SHOWN_PERCENT).toLocaleString(localeCode)}`
          : formatPercentOfFraction(fraction, localeCode),
        underlyingA: Number(p.underlyingA) || 0,
        underlyingB: Number(p.underlyingB) || 0,
        valueAda: p.valueAda != null && Number.isFinite(p.valueAda) ? p.valueAda : null,
      };
    })
    .sort((a, b) => (b.valueAda ?? -1) - (a.valueAda ?? -1));
}

/**
 * The logged wallet's positions for the card's Liquidity view: dust left out (`hiddenCount`),
 * `totalAda` the sum of the listed rows. Empty (and silent) on any failure.
 */
export function useMarketViewLiquidity() {
  const rows = ref<LiquidityRow[]>([]);
  const hiddenCount = ref(0);
  const totalAda = ref(0);
  const loading = ref(false);
  let seq = 0;

  const stakeAddress = computed(() => (isMarketViewWallet() ? walletStore.loggedWallet?.stakeAddress || '' : ''));

  function clear() {
    rows.value = [];
    hiddenCount.value = 0;
    totalAda.value = 0;
  }

  async function load(force = false) {
    const stake = stakeAddress.value;
    const mine = ++seq;
    if (!stake) {
      clear();
      return;
    }
    loading.value = true;
    try {
      const result = await loadWalletLiquidity(stake, force);
      if (mine !== seq) return;
      if (result.state === 'ready') {
        const split = splitLiquidityRows(result.positions, getLocaleCode(i18n.locale));
        rows.value = split.rows;
        hiddenCount.value = split.hiddenCount;
        totalAda.value = split.rows.reduce((sum, r) => sum + (r.valueAda ?? 0), 0);
      } else {
        clear();
      }
    } catch {
      // The view renders nothing when the read fails (its chip is not offered then either).
      if (mine === seq) clear();
    } finally {
      if (mine === seq) loading.value = false;
    }
  }

  watch(stakeAddress, () => void load(), { immediate: true });

  return { rows, hiddenCount, totalAda, loading, reload: () => load(true) };
}
