/**
 * One page of Nexus's tax data (`GET /api/tax/cardano/{stakeAddress}/events`, the add-on's docs in
 * the Nexus repo: `docs/api/addons/tax-data.mdx`), read back strictly. Pure.
 *
 * Nexus labels what happened on chain and values every leg at the time; it does not work out gains,
 * cost basis or tax (its phase 2), and neither does the wallet (DECISION 11). An event or a field
 * this reader cannot read fails the whole page: a tax read with an event left out is wrong, so it is
 * never shown as complete. Enum values Nexus may add later (a new event type, price source or flag)
 * are kept as written and shown as "other", never dropped.
 *
 * Strict only where Nexus itself writes the value (shapes, quantities, values, ids of transactions
 * and wallets). What comes from someone else (a token's ticker and decimals, an exchange's name, a
 * reward's type and pool as the chain records them) is kept when it reads and dropped when it does
 * not: anyone can send a vault a token, and that must never break the year's read. Nexus's own text (the `note` of an
 * exclusion) is never kept: the screen says it in the wallet's own words.
 */
import { sameDecimal, scaleQuantity } from './taxDecimal';

export type TaxDirection = 'in' | 'out';

/** The event types the docs name. Another upper-case name is kept as it is. */
export const KNOWN_TAX_TYPES = [
  'TRADE', 'REWARD', 'REWARD_WITHDRAWAL', 'RECEIVE', 'SEND', 'INTERNAL_TRANSFER', 'FEE', 'DEPOSIT', 'DEPOSIT_REFUND', 'UNCLASSIFIED',
] as const;
export type KnownTaxType = (typeof KNOWN_TAX_TYPES)[number];

export interface TaxLeg {
  readonly direction: TaxDirection;
  /** `lovelace`, or the policy id followed by the asset name in hex. */
  readonly unit: string;
  readonly ticker: string | null;
  readonly decimals: number | null;
  /** The raw on-chain quantity, an integer string, never negative. */
  readonly quantityRaw: string;
  /** `quantityRaw` scaled by the decimals, an exact decimal string. */
  readonly quantity: string;
  /** Exact decimal strings, or null when Nexus has no value: never zero in its place. */
  readonly valueAda: string | null;
  readonly valueFiat: string | null;
  /** `TRADE_PRICE`, `POOL_PRICE`, `STALE_POOL_PRICE`, `ADA`, `NO_PRICE`; null for a leg never valued. */
  readonly priceQuality: string | null;
  readonly priceTime: string | null;
}

export interface TaxTrade {
  readonly tradeKind: string;
  readonly venues: readonly string[];
  readonly tradePriceAda: string | null;
}

export interface TaxReward {
  readonly earnedEpoch: number;
  readonly spendableEpoch: number;
  readonly rewardType: string;
  readonly poolId: string | null;
}

export interface TaxTransfer {
  readonly fromWallet: string;
  readonly toWallet: string;
}

export interface TaxEvent {
  readonly id: string;
  /** The stake address the event belongs to. */
  readonly wallet: string;
  /** Null for a staking reward. */
  readonly txHash: string | null;
  readonly blockTime: string;
  readonly blockTimeUnix: number;
  readonly type: string;
  readonly role: string;
  readonly legs: readonly TaxLeg[];
  readonly trade: TaxTrade | null;
  readonly reward: TaxReward | null;
  readonly transfer: TaxTransfer | null;
  readonly flags: readonly string[];
}

export interface TaxWindow {
  readonly from: string;
  readonly toExclusive: string;
  readonly timezone: string;
}

export interface TaxPage {
  readonly events: readonly TaxEvent[];
  readonly nextCursor: string | null;
  readonly currency: string;
  readonly window: TaxWindow;
  readonly classifierVersion: number;
}

/** A page that could not be read whole. */
export class TaxPageError extends Error {
  constructor(readonly field: string) {
    super(`Unreadable tax page: ${field}`);
    this.name = 'TaxPageError';
  }
}

const ENUM = /^[A-Za-z_]{1,40}$/;
const CHAIN_WORD = /^[A-Za-z0-9_-]{1,40}$/;
const UPPER = /^[A-Z_]{1,40}$/;
const INTEGER = /^\d{1,80}$/;
/** `BigDecimal.toPlainString()`: no exponent, and as many digits as the value has. */
const DECIMAL = /^\d{1,80}(\.\d{1,120})?$/;
const UNIT = /^(lovelace|[0-9a-f]{56}[0-9a-f]{0,64})$/;
const TX_HASH = /^[0-9a-f]{64}$/;
const STAKE = /^stake1[0-9a-z]{53}$/;
const CURRENCY = /^[A-Z]{3}$/;
const CURSOR = /^[A-Za-z0-9_\-=+/.]{1,2048}$/;
/** Built by Nexus from facts, one of which (the reward type) is the chain's: printable, no spaces. */
const ID = /^[!-~]{1,600}$/;
/** yaci-store keeps a pool as its 28-byte hash in hex; a bech32 id is accepted too. */
const POOL = /^([0-9a-f]{56}|pool1[0-9a-z]{50,60})$/;
/** Exchange names as Nexus lists them. */
const VENUE = /^[\p{L}\p{N} ._-]{1,40}$/u;
/** Decimals as a token's metadata states them; above this a quantity is shown raw. */
const MAX_DECIMALS = 255;
/** Tickers are on-chain metadata, someone else's text: short and printable only. */
const TICKER = /^[\p{L}\p{N} ._\-$]{1,24}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function instant(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length > 40 || Number.isNaN(Date.parse(value))) throw new TaxPageError(field);
  return value;
}

function stringOf(value: unknown, pattern: RegExp, field: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new TaxPageError(field);
  return value;
}

function nullable<T>(value: unknown, read: (v: unknown) => T): T | null {
  return value === null || value === undefined ? null : read(value);
}

function intOf(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new TaxPageError(field);
  return value;
}

function readLeg(raw: unknown): TaxLeg {
  if (!isRecord(raw)) throw new TaxPageError('leg');
  const direction = raw['direction'];
  if (direction !== 'in' && direction !== 'out') throw new TaxPageError('leg.direction');
  const ticker = nullable(raw['ticker'], v => (typeof v === 'string' && TICKER.test(v) ? v : null));
  // A token's own metadata: kept when it reads, else unknown (the quantity is then shown raw).
  const stated = raw['decimals'] ?? null;
  const decimals = nullable(stated, v => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MAX_DECIMALS ? v : null));
  const quantityRaw = stringOf(raw['quantityRaw'], INTEGER, 'leg.quantityRaw');
  const quantity = stringOf(raw['quantity'], DECIMAL, 'leg.quantity');
  // Nexus writes both: the quantity is the raw amount scaled by the decimals it sent, or the raw
  // amount when it sent none. A leg whose two disagree fails (the screen shows one, the files the
  // other). Decimals dropped above as unreadable leave nothing to check against.
  if ((stated === null || decimals !== null) && !sameDecimal(quantity, scaleQuantity(BigInt(quantityRaw), decimals))) {
    throw new TaxPageError('leg.quantity');
  }
  return {
    direction,
    unit: stringOf(raw['unit'], UNIT, 'leg.unit'),
    ticker,
    decimals,
    quantityRaw,
    quantity,
    valueAda: nullable(raw['valueAda'], v => stringOf(v, DECIMAL, 'leg.valueAda')),
    valueFiat: nullable(raw['valueFiat'], v => stringOf(v, DECIMAL, 'leg.valueFiat')),
    priceQuality: nullable(raw['priceQuality'], v => stringOf(v, ENUM, 'leg.priceQuality')),
    priceTime: nullable(raw['priceTime'], v => instant(v, 'leg.priceTime')),
  };
}

function readEvent(raw: unknown): TaxEvent {
  if (!isRecord(raw)) throw new TaxPageError('event');
  const legs = raw['legs'];
  if (!Array.isArray(legs)) throw new TaxPageError('event.legs');
  const flags = raw['flags'] ?? [];
  if (!Array.isArray(flags)) throw new TaxPageError('event.flags');
  const trade = nullable(raw['trade'], v => {
    if (!isRecord(v) || !Array.isArray(v['venues'])) throw new TaxPageError('event.trade');
    const kind = v['tradeKind'];
    return {
      tradeKind: typeof kind === 'string' && ENUM.test(kind) ? kind : 'UNKNOWN',
      venues: v['venues'].filter((x): x is string => typeof x === 'string' && VENUE.test(x)),
      tradePriceAda: nullable(v['tradePriceAda'], x => (typeof x === 'string' && DECIMAL.test(x) ? x : null)),
    };
  });
  const reward = nullable(raw['reward'], v => {
    if (!isRecord(v)) throw new TaxPageError('event.reward');
    return {
      earnedEpoch: intOf(v['earnedEpoch'], 'event.reward.earnedEpoch'),
      spendableEpoch: intOf(v['spendableEpoch'], 'event.reward.spendableEpoch'),
      rewardType: typeof v['rewardType'] === 'string' && CHAIN_WORD.test(v['rewardType']) ? v['rewardType'] : 'unknown',
      poolId: nullable(v['poolId'], x => (typeof x === 'string' && POOL.test(x) ? x : null)),
    };
  });
  const transfer = nullable(raw['transfer'], v => {
    if (!isRecord(v)) throw new TaxPageError('event.transfer');
    return { fromWallet: stringOf(v['fromWallet'], STAKE, 'event.transfer.fromWallet'), toWallet: stringOf(v['toWallet'], STAKE, 'event.transfer.toWallet') };
  });
  return {
    id: stringOf(raw['id'], ID, 'event.id'),
    wallet: stringOf(raw['wallet'], STAKE, 'event.wallet'),
    txHash: nullable(raw['txHash'], v => stringOf(v, TX_HASH, 'event.txHash')),
    blockTime: instant(raw['blockTime'], 'event.blockTime'),
    blockTimeUnix: intOf(raw['blockTimeUnix'], 'event.blockTimeUnix'),
    type: stringOf(raw['type'], UPPER, 'event.type'),
    role: nullable(raw['role'], v => stringOf(v, ENUM, 'event.role')) ?? '',
    legs: legs.map(readLeg),
    trade,
    reward,
    transfer,
    flags: flags.map(f => stringOf(f, UPPER, 'event.flags')),
  };
}

/** The page as Nexus answered it, or a `TaxPageError` naming the first field that did not read. */
export function readTaxPage(raw: unknown): TaxPage {
  if (!isRecord(raw)) throw new TaxPageError('page');
  const events = raw['events'];
  if (!Array.isArray(events)) throw new TaxPageError('events');
  const window = raw['window'];
  if (!isRecord(window)) throw new TaxPageError('window');
  return {
    events: events.map(readEvent),
    nextCursor: nullable(raw['nextCursor'], v => (v === '' ? null : stringOf(v, CURSOR, 'nextCursor'))),
    currency: stringOf(raw['currency'], CURRENCY, 'currency'),
    window: {
      from: instant(window['from'], 'window.from'),
      toExclusive: instant(window['toExclusive'], 'window.toExclusive'),
      timezone: stringOf(window['timezone'], /^[A-Za-z0-9_+\-/]{1,64}$/, 'window.timezone'),
    },
    classifierVersion: intOf(raw['classifierVersion'], 'classifierVersion'),
  };
}
