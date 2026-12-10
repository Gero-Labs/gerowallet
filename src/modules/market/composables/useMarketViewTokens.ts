/**
 * Shared helpers of the dashboard card's market views (Orders, Pools, Large trades, Liquidity).
 *
 * Token names and logos come from the market token list the wallet already holds in memory
 * (`marketTokensRef`, the read-only view of useMarketData's cache: reading it starts no polling of
 * its own). A unit the list does not know falls back to its decoded asset name, else a shortened
 * unit, so a row is never nameless.
 */
import { computed, type ComputedRef } from 'vue';
import { marketTokensRef, type MarketToken } from '@/modules/market/composables/useMarketData';
import { walletStore } from '@/stores/walletStore';
import { Blockchain, Network } from '@/models/types';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { formatCompact } from '@/shared/utils/format';
import filters from '@/shared/utils/filters';

/** The market list's key for ADA. The engines also write ADA as an empty policy id and name. */
export const ADA_UNIT = 'lovelace';
export const ADA_DECIMALS = 6;
const POLICY_HEX_LENGTH = 56;

export function isAdaUnit(unit: string | null | undefined): boolean {
  return !unit || unit === ADA_UNIT;
}

/** policy id + hex asset name, or 'lovelace' for ADA (empty policy id). */
export function unitOf(policyId: string, assetName: string): string {
  return policyId ? policyId + (assetName || '') : ADA_UNIT;
}

/** The wallet the market views read for: Cardano mainnet only (the market data has no testnet). */
export function isMarketViewWallet(): boolean {
  const wallet = walletStore.loggedWallet;
  return wallet?.chain === Blockchain.CARDANO && wallet?.network === Network.MAINNET;
}

export interface TokenLabel {
  unit: string;
  ticker: string;
  name: string;
  img: string;
  /** Null when the market list does not know the token (amounts then stay unconverted). */
  decimals: number | null;
}

/** A printable ASCII asset name, or null (CIP-68 labels and binary names are not shown). */
function decodeAssetName(unit: string): string | null {
  const hex = unit.slice(POLICY_HEX_LENGTH);
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  let text = '';
  for (let i = 0; i < hex.length; i += 2) {
    const code = parseInt(hex.slice(i, i + 2), 16);
    if (code < 0x20 || code > 0x7e) return null;
    text += String.fromCharCode(code);
  }
  return text.trim() || null;
}

/** Label of one unit from a lookup of the market list. Pure: the specs call it directly. */
export function labelOfUnit(unit: string, lookup: (unit: string) => MarketToken | undefined): TokenLabel {
  if (isAdaUnit(unit)) {
    const ada = lookup(ADA_UNIT);
    return { unit: ADA_UNIT, ticker: 'ADA', name: 'Cardano', img: ada?.img || '', decimals: ADA_DECIMALS };
  }
  const token = lookup(unit);
  const fallback = decodeAssetName(unit) || filters.truncate(unit);
  return {
    unit,
    ticker: token?.ticker || token?.name || fallback,
    name: token?.name || token?.ticker || fallback,
    img: token?.img || '',
    decimals: token && Number.isFinite(token.decimals) ? token.decimals : null,
  };
}

/** Raw integer amount in whole units; null when the decimals are unknown. */
export function wholeAmount(raw: number, decimals: number | null): number | null {
  if (decimals == null || !Number.isFinite(raw)) return null;
  return raw / Math.pow(10, decimals);
}

/** 'MINSWAP_V2' → 'Minswap v2', 'GENIUS_YIELD' → 'Genius Yield'. */
export function dexLabel(dex: string | null | undefined): string {
  if (!dex) return '—';
  return dex.split('_').filter(Boolean)
    .map(part => (/^V\d+$/i.test(part) ? part.toLowerCase() : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()))
    .join(' ');
}

/** True when the search term is empty or found in any of the given texts (case-insensitive). */
export function matchesSearch(term: string | null | undefined, ...texts: (string | null | undefined)[]): boolean {
  const q = (term || '').trim().toLowerCase();
  if (!q) return true;
  return texts.some(text => !!text && text.toLowerCase().includes(q));
}

/** Sort by one key, nulls last whatever the direction (the sibling tables' rule). Returns a copy. */
export function sortRows<T>(rows: readonly T[], key: keyof T | '', desc: boolean): T[] {
  const copy = [...rows];
  if (!key) return copy;
  copy.sort((a, b) => {
    const va = a[key];
    const vb = b[key];
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === 'string' && typeof vb === 'string') return desc ? vb.localeCompare(va) : va.localeCompare(vb);
    return desc ? Number(vb) - Number(va) : Number(va) - Number(vb);
  });
  return copy;
}

/** Compact amount for a table cell: up to 4 decimals below 1, compact above 1,000. */
export function formatAmount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (value === 0) return '0';
  if (value < 0.0001) return '<0.0001';
  if (value < 1000) return value.toLocaleString('en-US', { maximumFractionDigits: value < 1 ? 4 : 2 });
  return formatCompact(value);
}

/** Token lookup over the in-memory market list, plus ADA → user fiat as the sibling tables convert. */
export function useMarketViewTokens(): {
  tokenLabel: (unit: string) => TokenLabel;
  adaUsd: ComputedRef<number>;
  adaToFiat: (ada: number | null | undefined) => string | null;
} {
  const byUnit = computed(() => {
    const map = new Map<string, MarketToken>();
    for (const token of marketTokensRef.value) map.set(token.unit, token);
    return map;
  });
  const { convertFiat, getCurrencySymbol } = useCurrencyConverter();
  // Same ADA price the dashboard totals use (useHoldingsValuation.nativePriceUsd).
  const adaUsd = computed(() => byUnit.value.get(ADA_UNIT)?.price || 0);

  return {
    tokenLabel: (unit: string) => labelOfUnit(unit, u => byUnit.value.get(u)),
    adaUsd,
    adaToFiat: (ada) => {
      if (ada == null || !Number.isFinite(ada) || adaUsd.value <= 0) return null;
      return getCurrencySymbol() + formatCompact(convertFiat(ada * adaUsd.value));
    },
  };
}
