/**
 * What the Tax view shows of a read: events by type, the sums of Nexus's own values, coverage, and
 * the list rows. Pure.
 *
 * Only arithmetic over Nexus's data happens here: a count, or the sum of the values Nexus gave each
 * leg at the time. Nothing here is a gain, a cost basis or tax due (DECISION 11). A leg Nexus could
 * not value is left out of every sum and counted, never taken as zero. A reward withdrawal is never
 * valued (the reward was already reported) and is left out of the value sums.
 */
import type { TaxEvent, TaxLeg, TaxPage, TaxWindow } from './taxPage';
import { sumDecimals, subtractDecimals } from './taxDecimal';

export type TaxGroup =
  | 'received' | 'sent' | 'reward' | 'withdrawal' | 'deposit' | 'refund' | 'internal' | 'fee' | 'trade' | 'unclassified' | 'other';

/** The order the By type table lists them in. */
export const TAX_GROUP_ORDER: readonly TaxGroup[] = [
  'received', 'sent', 'reward', 'withdrawal', 'trade', 'deposit', 'refund', 'internal', 'fee', 'unclassified', 'other',
];

const GROUP_OF: Readonly<Record<string, TaxGroup>> = {
  RECEIVE: 'received',
  SEND: 'sent',
  REWARD: 'reward',
  REWARD_WITHDRAWAL: 'withdrawal',
  DEPOSIT: 'deposit',
  DEPOSIT_REFUND: 'refund',
  INTERNAL_TRANSFER: 'internal',
  FEE: 'fee',
  TRADE: 'trade',
  UNCLASSIFIED: 'unclassified',
};

export function taxGroupOf(type: string): TaxGroup {
  return GROUP_OF[type] ?? 'other';
}

/**
 * Groups whose value only goes one way (into the vault, or out of it), so a signed sum is what
 * moved. A trade, an internal transfer and anything unclassified move value both ways: their in
 * minus out would read as a gain or loss, which this screen never shows, so they show each way.
 */
const ONE_WAY: ReadonlySet<TaxGroup> = new Set<TaxGroup>(['received', 'reward', 'refund', 'sent', 'fee', 'deposit']);
export function isOneWay(group: TaxGroup): boolean {
  return ONE_WAY.has(group);
}

/** Where a leg's price came from, as the screen names it. */
export type TaxPriceSource = 'ada' | 'pool' | 'trade' | 'stale' | 'none' | 'notValued' | 'other';

export function priceSourceOf(leg: TaxLeg): TaxPriceSource {
  switch (leg.priceQuality) {
    case null: return 'notValued';
    case 'ADA': return 'ada';
    case 'POOL_PRICE': return 'pool';
    case 'TRADE_PRICE': return 'trade';
    case 'STALE_POOL_PRICE': return 'stale';
    case 'NO_PRICE': return 'none';
    default: return 'other';
  }
}

/** A leg that is meant to carry a value (all but a reward withdrawal's). */
const isValuedLeg = (leg: TaxLeg): boolean => leg.priceQuality !== null;
const isPricedLeg = (leg: TaxLeg): boolean => isValuedLeg(leg) && leg.valueFiat !== null;

export interface TaxAmount {
  readonly unit: string;
  readonly ticker: string | null;
  readonly decimals: number | null;
  /** Raw on-chain quantities. */
  readonly inRaw: bigint;
  readonly outRaw: bigint;
}

export interface TaxGroupSummary {
  readonly group: TaxGroup;
  readonly events: number;
  /** Events whose every valued leg has a value. */
  readonly pricedEvents: number;
  /** Whether the group carries values at all (a reward withdrawal does not). */
  readonly valued: boolean;
  readonly amounts: readonly TaxAmount[];
  /** Sums of the priced legs' values, exact decimal strings. */
  readonly fiatIn: string;
  readonly fiatOut: string;
}

export interface TaxCoverage {
  readonly legs: number;
  readonly pricedLegs: number;
  readonly noPriceLegs: number;
  /** The assets (ticker, else unit) of the legs without a value. */
  readonly noPriceAssets: readonly string[];
  readonly staleLegs: number;
  readonly staleAssets: readonly string[];
  readonly unclassified: number;
  /** Events with any coverage flag (`MULTI_TOKEN_TX`, `SHARED_FEE_TX`, …). */
  readonly flagged: number;
  /** Sends with no fee event: a vault's fee is inside what it sent (Nexus gives a fee only for key-locked inputs). */
  readonly feesInsideSends: boolean;
}

export interface TaxSummary {
  readonly currency: string;
  readonly window: TaxWindow;
  readonly classifierVersion: number;
  readonly pages: number;
  readonly events: number;
  readonly groups: readonly TaxGroupSummary[];
  readonly coverage: TaxCoverage;
}

/** Every event of the read, in chain order. */
export function allEvents(pages: readonly TaxPage[]): TaxEvent[] {
  return pages.flatMap(p => [...p.events]);
}

export function assetName(leg: Pick<TaxLeg, 'unit' | 'ticker'>): string {
  if (leg.unit === 'lovelace') return 'ADA';
  return leg.ticker ?? `${leg.unit.slice(0, 8)}…${leg.unit.slice(-4)}`;
}

function amountsOf(legs: readonly TaxLeg[]): TaxAmount[] {
  const byUnit = new Map<string, { ticker: string | null; decimals: number | null; inRaw: bigint; outRaw: bigint }>();
  for (const leg of legs) {
    const a = byUnit.get(leg.unit) ?? { ticker: leg.ticker, decimals: leg.decimals, inRaw: 0n, outRaw: 0n };
    const q = BigInt(leg.quantityRaw);
    if (leg.direction === 'in') a.inRaw += q;
    else a.outRaw += q;
    a.ticker ??= leg.ticker;
    a.decimals ??= leg.decimals;
    byUnit.set(leg.unit, a);
  }
  // ADA first, then tokens as they came.
  return [...byUnit.entries()]
    .sort(([a], [b]) => (a === 'lovelace' ? -1 : b === 'lovelace' ? 1 : 0))
    .map(([unit, a]) => ({ unit, ...a }));
}

function fiatSum(legs: readonly TaxLeg[], direction: 'in' | 'out'): string {
  return sumDecimals(legs.filter(l => l.direction === direction && isPricedLeg(l)).map(l => l.valueFiat as string));
}

const eventPriced = (e: TaxEvent): boolean => e.legs.filter(isValuedLeg).every(isPricedLeg);

export function summarize(pages: readonly TaxPage[]): TaxSummary | null {
  if (pages.length === 0) return null;
  const events = allEvents(pages);
  const groups: TaxGroupSummary[] = [];
  for (const group of TAX_GROUP_ORDER) {
    const list = events.filter(e => taxGroupOf(e.type) === group);
    if (list.length === 0) continue;
    const legs = list.flatMap(e => [...e.legs]);
    groups.push({
      group,
      events: list.length,
      pricedEvents: list.filter(eventPriced).length,
      valued: group !== 'withdrawal',
      amounts: amountsOf(legs),
      fiatIn: fiatSum(legs, 'in'),
      fiatOut: fiatSum(legs, 'out'),
    });
  }
  const legs = events.flatMap(e => [...e.legs]).filter(isValuedLeg);
  const noPrice = legs.filter(l => l.valueFiat === null);
  const stale = legs.filter(l => l.priceQuality === 'STALE_POOL_PRICE');
  const unique = (list: readonly TaxLeg[]): string[] => [...new Set(list.map(assetName))];
  const has = (g: TaxGroup): boolean => groups.some(s => s.group === g);
  return {
    currency: pages[0].currency,
    window: pages[0].window,
    classifierVersion: Math.max(...pages.map(p => p.classifierVersion)),
    pages: pages.length,
    events: events.length,
    groups,
    coverage: {
      legs: legs.length,
      pricedLegs: legs.length - noPrice.length,
      noPriceLegs: noPrice.length,
      noPriceAssets: unique(noPrice),
      staleLegs: stale.length,
      staleAssets: unique(stale),
      unclassified: events.filter(e => e.type === 'UNCLASSIFIED' || e.flags.includes('UNCLASSIFIED')).length,
      flagged: events.filter(e => e.flags.some(f => f !== 'UNCLASSIFIED')).length,
      feesInsideSends: has('sent') && !has('fee'),
    },
  };
}

// -------------------------------------------------------------------------------------------------
// The list

export type TaxFilter = 'all' | 'received' | 'sent' | 'rewards' | 'deposits' | 'attention';
export const TAX_FILTERS: readonly TaxFilter[] = ['all', 'received', 'sent', 'rewards', 'deposits', 'attention'];

export interface TaxRow {
  readonly key: string;
  readonly group: TaxGroup;
  /** Raw type, as Nexus names it (for Details). */
  readonly type: string;
  /** Several rewards of one month and wallet, shown as one row; the CSV keeps one row each. */
  readonly rewardCount: number;
  readonly firstEpoch: number | null;
  readonly lastEpoch: number | null;
  /** The pools a reward row's rewards came from, as Nexus gives them. */
  readonly pools: readonly string[];
  readonly blockTimeUnix: number;
  readonly txHash: string | null;
  readonly wallet: string;
  readonly ids: readonly string[];
  readonly legs: readonly TaxLeg[];
  readonly amounts: readonly TaxAmount[];
  /** Net of the priced legs (in − out), or null when no valued leg has a value. Shown only for one-way groups. */
  readonly value: string | null;
  /** Sums of the priced legs each way, exact decimal strings. */
  readonly fiatIn: string;
  readonly fiatOut: string;
  /** Some valued legs have no value. */
  readonly partlyPriced: boolean;
  /** The weakest price source among its legs. */
  readonly price: TaxPriceSource;
  readonly flags: readonly string[];
  /** Whether it needs a look: unclassified, flagged or with a leg Nexus could not value. */
  readonly attention: boolean;
}

const PRICE_RANK: readonly TaxPriceSource[] = ['none', 'stale', 'other', 'pool', 'trade', 'ada', 'notValued'];

function weakest(legs: readonly TaxLeg[]): TaxPriceSource {
  const sources = legs.map(priceSourceOf);
  return PRICE_RANK.find(s => sources.includes(s)) ?? 'notValued';
}

function rowOf(key: string, list: readonly TaxEvent[]): TaxRow {
  const first = list[0];
  const legs = list.flatMap(e => [...e.legs]);
  const valued = legs.filter(isValuedLeg);
  const priced = valued.filter(isPricedLeg);
  const group = taxGroupOf(first.type);
  const flags = [...new Set(list.flatMap(e => [...e.flags]))];
  const epochs = list.map(e => e.reward?.earnedEpoch).filter((n): n is number => typeof n === 'number');
  return {
    key,
    group,
    type: first.type,
    rewardCount: group === 'reward' ? list.length : 0,
    firstEpoch: epochs.length > 0 ? Math.min(...epochs) : null,
    lastEpoch: epochs.length > 0 ? Math.max(...epochs) : null,
    pools: [...new Set(list.map(e => e.reward?.poolId).filter((p): p is string => typeof p === 'string'))],
    blockTimeUnix: first.blockTimeUnix,
    txHash: first.txHash,
    wallet: first.wallet,
    ids: list.map(e => e.id),
    legs,
    amounts: amountsOf(legs),
    value: priced.length > 0 ? subtractDecimals(fiatSum(priced, 'in'), fiatSum(priced, 'out')) : null,
    fiatIn: fiatSum(priced, 'in'),
    fiatOut: fiatSum(priced, 'out'),
    partlyPriced: priced.length < valued.length,
    price: weakest(legs),
    flags,
    attention: group === 'unclassified' || group === 'other' || flags.length > 0 || priced.length < valued.length,
  };
}

/** The month (in the window's time zone) a reward is grouped by. */
export function monthKey(unix: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit' }).format(new Date(unix * 1000));
  } catch {
    return new Date(unix * 1000).toISOString().slice(0, 7);
  }
}

/** The rows, newest first, staking rewards grouped by month and wallet. */
export function taxRows(events: readonly TaxEvent[], timezone: string): TaxRow[] {
  const rows: TaxRow[] = [];
  const rewardGroups = new Map<string, TaxEvent[]>();
  for (const e of events) {
    if (taxGroupOf(e.type) === 'reward') {
      const key = `rewards:${e.wallet}:${monthKey(e.blockTimeUnix, timezone)}`;
      const list = rewardGroups.get(key);
      if (list) list.push(e);
      else {
        const fresh = [e];
        rewardGroups.set(key, fresh);
        rows.push(rowOf(key, fresh));
      }
    } else {
      rows.push(rowOf(e.id, [e]));
    }
  }
  // The reward rows were made with their first event only: make them again whole.
  const whole = rows.map(r => (r.group === 'reward' ? rowOf(r.key, rewardGroups.get(r.key) ?? []) : r));
  return whole.reverse();
}

export function matchesFilter(row: TaxRow, filter: TaxFilter): boolean {
  switch (filter) {
    case 'all': return true;
    case 'received': return row.group === 'received';
    case 'sent': return row.group === 'sent';
    case 'rewards': return row.group === 'reward' || row.group === 'withdrawal';
    case 'deposits': return row.group === 'deposit' || row.group === 'refund';
    case 'attention': return row.attention;
  }
}
