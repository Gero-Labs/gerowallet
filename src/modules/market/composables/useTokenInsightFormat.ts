/** Display helpers shared by the token drawer's market blocks (not number formatting: that is shared/utils/format.ts). */

/** A DEX name as the order book, cross-DEX and trades blocks render it ('MINSWAP_V2' → 'MINSWAP  V2'; HTML collapses the double space). */
export function formatDexLabel(dex: string | null | undefined): string {
  if (!dex) return '—';
  return dex.replace(/_/g, ' ').replace(/V(\d)/g, ' v$1').replace(/\b\w/g, l => l.toUpperCase());
}

/** An address or credential with its middle cut: 'stake1u9x…k3p0qa'. */
export function shortenAddress(value: string | null | undefined): string {
  if (!value) return '—';
  return value.length > 18 ? `${value.slice(0, 10)}…${value.slice(-6)}` : value;
}

/**
 * A trade of at least this many ADA is marked in the trades list. 10,000 ADA is where the order
 * flow's '10k-100k' size band starts, so "large" means the same thing in both blocks.
 */
export const LARGE_TRADE_ADA = 10_000;

/**
 * Organic (non-arbitrage) share of a token's 24h volume as a fraction 0..1; null without a
 * volume or an organic figure. Both come from the same price feed, in the same unit.
 */
export function organicShareOf(organic: number | null | undefined, volume: number | null | undefined): number | null {
  if (typeof organic !== 'number' || typeof volume !== 'number') return null;
  if (!Number.isFinite(organic) || !Number.isFinite(volume) || volume <= 0 || organic < 0) return null;
  return Math.min(organic / volume, 1);
}

export function isLargeTrade(volumeAda: number | null | undefined): boolean {
  return typeof volumeAda === 'number' && Number.isFinite(volumeAda) && volumeAda >= LARGE_TRADE_ADA;
}
