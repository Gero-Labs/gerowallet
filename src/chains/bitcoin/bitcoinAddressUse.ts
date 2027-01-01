/**
 * Which addresses of a Bitcoin account are used, which one comes next, and how deep to derive
 * them. Shared by the worker (the change address of a send) and the pages (Receive, the balance
 * card, the wallet's own addresses in a transaction), so both read the same history alike.
 */
import type * as bitcoin from 'bitcoinjs-lib';
import {
  DEFAULT_BITCOIN_GAP_LIMIT, deriveBitcoinAddress,
  type BitcoinAddressTypeName, type BitcoinChainIndex, type BitcoinDerivationInfo,
} from './bitcoinKeyManager';
import {
  BITCOIN_WATCH_GROW_MARGIN, BITCOIN_WATCHED_TYPE_COUNT, bitcoinWatchDepthGrew, DEFAULT_BITCOIN_WATCH_DEPTH, maxBitcoinWatchDepth,
  requiredBitcoinWatchDepth, usedBitcoinDerivations, type BitcoinWatchDepth,
} from './bitcoinWatchDepth';

export interface BitcoinAccountKey {
  /** Account xpub, m/purpose'/coinType'/account' */
  xpub: string;
  network: string;
  addressType: BitcoinAddressTypeName;
}

export interface BitcoinAddressUse {
  /** How far the account's addresses are watched, going by this use */
  depth: BitcoinWatchDepth;
  derivationMap: Record<string, BitcoinDerivationInfo>;
  used: BitcoinDerivationInfo[];
}

/** Addresses derived so far, per account and chain: a page asks again on every sync. */
const derived = new Map<string, [string[], string[]]>();

function chainAddresses({ xpub, network, addressType }: BitcoinAccountKey, chain: BitcoinChainIndex, count: number): string[] {
  const key = `${xpub}|${network}|${addressType}`;
  const chains = derived.get(key) ?? [[], []];
  derived.set(key, chains);
  const addresses = chains[chain];
  while (addresses.length < count) addresses.push(deriveBitcoinAddress(xpub, network, addressType, chain, addresses.length));
  return addresses.slice(0, count);
}

function derivationsTo(account: BitcoinAccountKey, depth: Readonly<BitcoinWatchDepth>): Record<string, BitcoinDerivationInfo> {
  const map: Record<string, BitcoinDerivationInfo> = {};
  for (const chain of [0, 1] as const) {
    chainAddresses(account, chain, depth[chain]).forEach((address, index) => {
      map[address] = { addressType: account.addressType, chain, index };
    });
  }
  return map;
}

/**
 * The account's used addresses, following them past the first 20 as the watched set does. `from`
 * is the depth to start at. `lookahead` also reads that many addresses past it: only for a caller
 * that then watches them, since an address outside the watched set must never be shown.
 */
export function bitcoinAddressUse(
  account: BitcoinAccountKey,
  transactions: Parameters<typeof usedBitcoinDerivations>[1],
  utxoAddresses: Parameters<typeof usedBitcoinDerivations>[2] = [],
  { from = DEFAULT_BITCOIN_WATCH_DEPTH, lookahead = 0 }: { from?: Readonly<BitcoinWatchDepth>; lookahead?: number } = {},
): BitcoinAddressUse {
  const max = maxBitcoinWatchDepth(BITCOIN_WATCHED_TYPE_COUNT);
  let depth: BitcoinWatchDepth = { 0: from[0], 1: from[1] };
  for (;;) {
    const derivationMap = derivationsTo(account, { 0: Math.min(max, depth[0] + lookahead), 1: Math.min(max, depth[1] + lookahead) });
    const used = usedBitcoinDerivations(derivationMap, transactions, utxoAddresses);
    const next = requiredBitcoinWatchDepth(depth, used, BITCOIN_WATCHED_TYPE_COUNT);
    if (!bitcoinWatchDepthGrew(depth, next)) return { depth, derivationMap, used };
    depth = next;
  }
}

/**
 * The first address of `chain` after the last used one, and not before `floor`. At the end of the
 * watched set (`depth`) it stays on the last address: money sent past it would not be seen.
 */
export function nextUnusedBitcoinIndex(chain: BitcoinChainIndex, used: ReadonlyArray<BitcoinDerivationInfo>, depth: number, floor = 0): number {
  const next = used.reduce((n, at) => (at.chain === chain ? Math.max(n, at.index + 1) : n), floor);
  return Math.min(next, depth - 1);
}

/**
 * How far the worker surely watches, going by the used addresses alone. Its real depth depends on
 * the order they were used in, but it always keeps more than `BITCOIN_WATCH_GROW_MARGIN` addresses
 * past the last used one, or it grows. For a page, which cannot ask: it must never show more.
 */
export function surelyWatchedDepth(used: ReadonlyArray<BitcoinDerivationInfo>): BitcoinWatchDepth {
  const max = maxBitcoinWatchDepth(BITCOIN_WATCHED_TYPE_COUNT);
  const reach = (chain: BitcoinChainIndex) => Math.max(DEFAULT_BITCOIN_GAP_LIMIT, nextUnusedBitcoinIndex(chain, used, max) + BITCOIN_WATCH_GROW_MARGIN);
  return { 0: Math.min(max, reach(0)), 1: Math.min(max, reach(1)) };
}

/** Where `address` sits in the account, as deep as an address can be watched. */
export function findBitcoinDerivation(account: BitcoinAccountKey, address: string): BitcoinDerivationInfo | undefined {
  const max = maxBitcoinWatchDepth(BITCOIN_WATCHED_TYPE_COUNT);
  for (let count = DEFAULT_BITCOIN_GAP_LIMIT; ; count = Math.min(max, count * 2)) {
    for (const chain of [0, 1] as const) {
      const index = chainAddresses(account, chain, count).indexOf(address);
      if (index >= 0) return { addressType: account.addressType, chain, index };
    }
    if (count === max) return undefined;
  }
}

/**
 * How deep to derive for `psbt`: the first 20, or deeper when the key path of an input or of the
 * change names a later index. A path only sets how far to look; whose an address is, the account's
 * xpub decides.
 */
export function psbtDerivationDepth(psbt: bitcoin.Psbt, atLeast = 0): number {
  const paths = [...psbt.data.inputs, ...psbt.data.outputs]
    .flatMap((data) => [...(data.bip32Derivation ?? []), ...(data.tapBip32Derivation ?? [])])
    .map(({ path }) => Number(path.split('/').pop()));
  const depth = paths.reduce((d, index) => (Number.isSafeInteger(index) && index >= 0 ? Math.max(d, index + 1) : d), atLeast);
  return Math.min(Math.max(depth, DEFAULT_BITCOIN_GAP_LIMIT), maxBitcoinWatchDepth(BITCOIN_WATCHED_TYPE_COUNT));
}
