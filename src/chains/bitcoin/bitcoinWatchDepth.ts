/**
 * How deep the Gero Sync watched address set reaches on each derivation chain, and
 * when it has to grow (issue 1624).
 *
 * The set starts at {@link DEFAULT_BITCOIN_GAP_LIMIT} receive and change addresses per
 * address type. When an address with history lands among the last
 * {@link BITCOIN_WATCH_GROW_MARGIN} of a chain, that chain is extended to
 * {@link DEFAULT_BITCOIN_GAP_LIMIT} unused addresses past it, so a coin at a later index
 * (sent there by another wallet holding the same recovery phrase, say) is still seen.
 * The margin keeps a wallet that only uses its first addresses at the default set:
 * every growth costs a re-SUBSCRIBE, which the server answers with a full catch-up. gero-sync
 * refuses a set larger than {@link MAX_BITCOIN_WATCHED_ADDRESSES} (`TOO_MANY_ADDRESSES`),
 * which is the ceiling.
 */
import { DEFAULT_BITCOIN_GAP_LIMIT, type BitcoinDerivationInfo } from './bitcoinKeyManager';

/** A chain grows once history reaches this close to its end. */
export const BITCOIN_WATCH_GROW_MARGIN = 10;

/** gero-sync's limit on a SUBSCRIBE's `addresses` (docs/bitcoin-wire.md). */
export const MAX_BITCOIN_WATCHED_ADDRESSES = 1000;

/**
 * Address types in the extension's watched set: only the type of the stored account xpub
 * (`WalletBg.deriveBitcoinAddressSet`), so each chain may reach 500 addresses.
 */
export const BITCOIN_WATCHED_TYPE_COUNT = 1;

/** Addresses watched on the receive (`0`) and change (`1`) chains. */
export interface BitcoinWatchDepth {
  0: number;
  1: number;
}

export const DEFAULT_BITCOIN_WATCH_DEPTH: Readonly<BitcoinWatchDepth> = Object.freeze({
  0: DEFAULT_BITCOIN_GAP_LIMIT,
  1: DEFAULT_BITCOIN_GAP_LIMIT,
});

/** The deepest a chain may reach when `typeCount` address types are watched. */
export function maxBitcoinWatchDepth(typeCount: number): number {
  return Math.floor(MAX_BITCOIN_WATCHED_ADDRESSES / (2 * Math.max(1, typeCount)));
}

/** A stored depth, or the default when it is missing or malformed. */
export function parseBitcoinWatchDepth(raw: unknown, typeCount: number): BitcoinWatchDepth {
  const max = maxBitcoinWatchDepth(typeCount);
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  }
  const read = (n: unknown): number =>
    Number.isSafeInteger(n) && (n as number) >= DEFAULT_BITCOIN_GAP_LIMIT
      ? Math.min(n as number, max)
      : DEFAULT_BITCOIN_GAP_LIMIT;
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return { 0: read(record['0']), 1: read(record['1']) };
}

/**
 * The derivation of every watched address the wallet's history or coins touch.
 * Addresses outside `derivationMap` (counterparties) are skipped.
 */
export function usedBitcoinDerivations(
  derivationMap: Readonly<Record<string, BitcoinDerivationInfo>>,
  transactions: ReadonlyArray<{ inputs?: ReadonlyArray<{ address?: string | null }>; outputs?: ReadonlyArray<{ address?: string | null }> } | null | undefined>,
  utxoAddresses: ReadonlyArray<string | null | undefined> = [],
): BitcoinDerivationInfo[] {
  const seen = new Set<string>();
  const used: BitcoinDerivationInfo[] = [];
  const note = (address: string | null | undefined): void => {
    if (!address || seen.has(address) || !Object.hasOwn(derivationMap, address)) return;
    seen.add(address);
    used.push(derivationMap[address]);
  };
  for (const tx of transactions) {
    tx?.inputs?.forEach((input) => note(input?.address));
    tx?.outputs?.forEach((output) => note(output?.address));
  }
  utxoAddresses.forEach(note);
  return used;
}

/**
 * The depth the watched set needs: `current`, except on a chain where a used address is
 * among its last {@link BITCOIN_WATCH_GROW_MARGIN}, which grows to keep
 * {@link DEFAULT_BITCOIN_GAP_LIMIT} addresses past the deepest used one. Capped by
 * {@link maxBitcoinWatchDepth}. Equal to `current` when nothing has to grow.
 */
export function requiredBitcoinWatchDepth(
  current: Readonly<BitcoinWatchDepth>,
  used: ReadonlyArray<BitcoinDerivationInfo>,
  typeCount: number,
): BitcoinWatchDepth {
  const max = maxBitcoinWatchDepth(typeCount);
  const next: BitcoinWatchDepth = { 0: current[0], 1: current[1] };
  for (const { chain, index } of used) {
    if ((chain !== 0 && chain !== 1) || !Number.isSafeInteger(index) || index < 0) continue;
    if (index < current[chain] - BITCOIN_WATCH_GROW_MARGIN) continue;
    next[chain] = Math.min(max, Math.max(next[chain], index + 1 + DEFAULT_BITCOIN_GAP_LIMIT));
  }
  return next;
}

export function bitcoinWatchDepthGrew(current: Readonly<BitcoinWatchDepth>, next: Readonly<BitcoinWatchDepth>): boolean {
  return next[0] > current[0] || next[1] > current[1];
}
