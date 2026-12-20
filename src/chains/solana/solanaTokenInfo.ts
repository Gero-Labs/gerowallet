/**
 * Solana token names, logos and prices: Nexus `POST /api/sol/tokens/info`, which answers from
 * Gero's Solana market engine (solana-market-data). The Solana counterpart of what the market API
 * gives Cardano tokens (useMarketData): the page reads it, the worker never does.
 *
 * Everything here but the price is the token creator's own metadata: anyone can mint a token
 * called "USDC" with the USDC logo. So the wallet
 * - reads every row strictly (the mint must be the one asked, text is cleaned of control,
 *   bidirectional and zero-width characters and cut to size, an image must be https),
 * - decides itself which tokens are the well-known ones (SOLANA_MAJOR_TOKENS, reviewed constants
 *   by mint, never the engine's flag), and
 * - marks a token that takes a well-known token's symbol or name under another mint
 *   (`solanaTokenLookalike`). Its mint stays on screen next to the name.
 */
import { Network } from '@/models/types';

/** Wrapped SOL: the engine prices SOL under this mint. */
export const SOLANA_WRAPPED_SOL_MINT = 'So11111111111111111111111111111111111111112';

/**
 * The well-known Solana Mainnet tokens, by mint. Reviewed constants: a token is "the" USDC only
 * when its mint is listed here. Mainnet only (Devnet has no market data).
 */
export const SOLANA_MAJOR_TOKENS: ReadonlyArray<{ mint: string; symbol: string; name: string }> = [
  { mint: SOLANA_WRAPPED_SOL_MINT, symbol: 'SOL', name: 'Wrapped SOL' },
  { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', name: 'USD Coin' },
  { mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', symbol: 'USDT', name: 'USDT' },
];

/** Mints per Nexus call (the engine's limit). */
export const SOLANA_TOKEN_INFO_BATCH = 100;
const MAX_SYMBOL = 16;
const MAX_NAME = 64;
const MAX_URL = 2048;

export interface SolanaTokenInfo {
  mint: string;
  /** The creator's own text, cleaned; null when the token has none. */
  symbol: string | null;
  name: string | null;
  /** What the engine read from the mint. A holding with other decimals ignores this row. */
  decimals: number;
  /** https only; loaded through Gero's image proxy (assets.resolveIcon). */
  image: string | null;
  /** USD per whole token; null when unpriced or the engine marks the price suspect. Never 0 for unknown. */
  priceUsd: number | null;
  /** The engine's price is older than it would like (its writer is behind). */
  stale: boolean;
}

/** Characters that let text pose as something else: controls, bidirectional marks, zero-width. */
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f­؜ᅟᅠ឴឵᠎​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ]/g;

/** Third-party text for display: hidden characters removed, spaces collapsed, cut to `max`. */
export function cleanSolanaTokenText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  // Line breaks and tabs separate words: a space first, then the hidden characters go.
  const text = value.replace(/[\t\n\r\f\v]+/g, ' ').replace(HIDDEN, '').replace(/\s+/g, ' ').trim();
  return text ? Array.from(text).slice(0, max).join('') : null;
}

/** An https image URL with no credentials or spaces, or null. */
export function solanaTokenImage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  if (!url || url.length > MAX_URL || /[\s"'<>\\]/.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) return null;
  } catch {
    return null;
  }
  return url;
}

function price(value: unknown): number | null {
  const n = typeof value === 'string' && /^\d+(\.\d+)?([eE][-+]?\d+)?$/.test(value.trim()) ? Number(value)
    : typeof value === 'number' ? value : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Nexus's answer, one entry per mint asked, in order: the token, `null` for a mint the engine does
 * not know (it lists only tokens that trade), or `undefined` for a row that could not be read.
 * Throws when the answer is not one row per mint.
 */
export function parseSolanaTokenInfoRows(body: unknown, mints: readonly string[]): Array<SolanaTokenInfo | null | undefined> {
  const rows = (body as { tokens?: unknown } | null)?.tokens;
  if (!Array.isArray(rows) || rows.length !== mints.length) throw new Error('Unexpected Nexus token answer');
  return rows.map((row, i): SolanaTokenInfo | null | undefined => {
    if (row === null) return null;
    if (!row || typeof row !== 'object') return undefined;
    const r = row as Record<string, unknown>;
    if (r['mint'] !== mints[i]) return undefined;
    const decimals = r['decimals'];
    if (typeof decimals !== 'number' || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) return undefined;
    return {
      mint: mints[i],
      symbol: cleanSolanaTokenText(r['symbol'], MAX_SYMBOL),
      name: cleanSolanaTokenText(r['name'], MAX_NAME),
      decimals,
      image: solanaTokenImage(r['imageUrl']),
      priceUsd: r['suspect'] === true ? null : price(r['priceUsd']),
      stale: r['stale'] === true,
    };
  });
}

/** One of the reviewed well-known tokens (Mainnet only). */
export function isMajorSolanaToken(mint: string, network: string | undefined): boolean {
  return network === Network.MAINNET && SOLANA_MAJOR_TOKENS.some((t) => t.mint === mint);
}

/** Folded for comparison: compatibility forms, case, and everything but letters and digits. */
function fold(text: string): string {
  return text.normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');
}

const MAJOR_SYMBOLS = new Set([...SOLANA_MAJOR_TOKENS.map((t) => fold(t.symbol)), 'WSOL']);
const MAJOR_NAMES = new Set([...SOLANA_MAJOR_TOKENS.map((t) => fold(t.name)), 'SOLANA', 'TETHER', 'TETHERUSD']);

/** A token that is not a well-known one but calls itself by a well-known token's symbol or name. */
export function solanaTokenLookalike(info: Pick<SolanaTokenInfo, 'mint' | 'symbol' | 'name'>, network: string | undefined): boolean {
  if (isMajorSolanaToken(info.mint, network)) return false;
  return (!!info.symbol && MAJOR_SYMBOLS.has(fold(info.symbol))) || (!!info.name && MAJOR_NAMES.has(fold(info.name)));
}

/** USD value of a raw amount, or null when the price is unknown or the decimals disagree. */
export function solanaTokenValueUsd(rawAmount: string | bigint, decimals: number, info: SolanaTokenInfo | null | undefined): number | null {
  if (!info || info.priceUsd === null || info.decimals !== decimals) return null;
  const units = Number(BigInt(rawAmount)) / 10 ** decimals;
  return Number.isFinite(units) ? units * info.priceUsd : null;
}
