import { computed, shallowRef, type ShallowRef } from 'vue';
import marketApi from '@/api/market-api';
import marketTerminalApi, {
  type AssetFlow,
  type CurrencyRate,
  type DexSwap,
  type MarketReadResult,
} from '@/api/market-terminal-api';
import { walletStore } from '@/stores/walletStore';
import { Blockchain, Network } from '@/models/types';
import { indexFlows, indexRsi, largestTrades, topInflows } from '@/modules/market/utils/marketTableMetrics';

// The market table's API-backed extras: RSI, 24h order flow, the ADA row's past prices and 7-day
// line, and the largest recent trade. Module-level state, read by the table, the stat bar and useMarketData
// (which stamps the figures on the rows). useMarketData's poll calls refreshMarketTableExtras()
// on each cycle; each route is asked at most once per EXTRAS_MIN_INTERVAL_MS.
//
// Availability (market-terminal-api.ts contract): a route that answers 'unavailable' (not deployed
// or not granted) is never asked again in this page and its feature stays hidden; a failure keeps
// the last good data and is retried on a later cycle. Cardano mainnet only: on any other wallet
// nothing is fetched and every slot is idle.

/** Each route at most once a minute (the price poll runs every 15 s). */
export const EXTRAS_MIN_INTERVAL_MS = 60_000;
/** Trades below this many ADA are not asked for: the route then returns the last 7 days' large trades. */
export const LARGEST_TRADE_MIN_ADA = 25_000;
/** The most rows the trades route serves; sorted newest first. */
export const LARGEST_TRADE_LIMIT = 500;
/** The flows route's maximum. */
export const FLOWS_LIMIT = 200;
/** ADA's 7-day line: 4-hour candles, the same 42 points the sparkline feed gives each token. */
const ADA_SPARKLINE_RESOLUTION = '4H';
const ADA_SPARKLINE_SECONDS = 7 * 86400;
const NO_POINTS: number[] = [];

export type ExtraStatus = 'idle' | 'ready' | 'unavailable';

export interface ExtraSlot<T> {
  status: ExtraStatus;
  data: T | null;
  /** When the route was last asked (ms); 0 = never. */
  askedAt: number;
}

const idle = <T>(): ExtraSlot<T> => ({ status: 'idle', data: null, askedAt: 0 });

const rsiSlot: ShallowRef<ExtraSlot<Map<string, number>>> = shallowRef(idle());
const flowSlot: ShallowRef<ExtraSlot<Map<string, AssetFlow>>> = shallowRef(idle());
const rateSlot: ShallowRef<ExtraSlot<CurrencyRate>> = shallowRef(idle());
const largestTradeSlot: ShallowRef<ExtraSlot<DexSwap[]>> = shallowRef(idle());
const adaSparklineSlot: ShallowRef<ExtraSlot<number[]>> = shallowRef(idle());

// Bumped by reset(): an answer that arrives for an earlier generation is dropped.
let generation = 0;
let inFlight: Promise<boolean> | null = null;

/** The only wallets the extras are fetched for: Cardano mainnet, like the rest of the market data. */
export function isMarketExtrasWallet(): boolean {
  const wallet = walletStore.loggedWallet;
  return wallet?.chain === Blockchain.CARDANO && wallet?.network === Network.MAINNET;
}

async function load<R, T>(
  slot: ShallowRef<ExtraSlot<T>>,
  request: () => Promise<MarketReadResult<R>>,
  toData: (data: R) => T,
  now: number,
  gen: number,
): Promise<boolean> {
  const current = slot.value;
  if (current.status === 'unavailable') return false;
  if (current.askedAt && now - current.askedAt < EXTRAS_MIN_INTERVAL_MS) return false;
  slot.value = { ...current, askedAt: now };
  try {
    const result = await request();
    if (gen !== generation) return false;
    if (result.state === 'unavailable') {
      slot.value = { status: 'unavailable', data: null, askedAt: now };
      return current.status === 'ready';
    }
    slot.value = { status: 'ready', data: toData(result.data), askedAt: now };
    return true;
  } catch (e) {
    // A real failure: keep what we had, ask again on a later cycle.
    console.debug('Market: extra market data unavailable this cycle', e);
    return false;
  }
}

/** Forget everything (wallet left Cardano mainnet). */
export function resetMarketTableExtras(): void {
  generation += 1;
  inFlight = null;
  rsiSlot.value = idle();
  flowSlot.value = idle();
  rateSlot.value = idle();
  largestTradeSlot.value = idle();
  adaSparklineSlot.value = idle();
}

/** The sparkline feed lists tokens only, so ADA's line comes from its own USD candles. */
async function readAdaSparkline(now: number): Promise<MarketReadResult<number[]>> {
  const to = Math.floor(now / 1000);
  const candles = await marketApi.getCandles(
    'lovelace', ADA_SPARKLINE_RESOLUTION, String(to - ADA_SPARKLINE_SECONDS), String(to), 'usd');
  const points = candles.map(c => c.close).filter(close => close != null);
  // An answer with no line in it counts as a failure, so the last good one stays.
  if (points.length < 2) throw new Error('No ADA candles');
  return { state: 'ready', data: points };
}

/**
 * Ask every route that is due. Never rejects. Resolves true when some slot's data changed, so the
 * caller re-stamps the rows. A call while one is running shares it.
 */
export function refreshMarketTableExtras(now: number = Date.now()): Promise<boolean> {
  if (!isMarketExtrasWallet()) {
    const hadData = [rsiSlot, flowSlot, rateSlot, largestTradeSlot, adaSparklineSlot].some(s => s.value.status !== 'idle');
    if (hadData) resetMarketTableExtras();
    return Promise.resolve(hadData);
  }
  if (inFlight) return inFlight;
  const gen = generation;
  const run = Promise.all([
    load(rsiSlot, () => marketTerminalApi.getRsi('1h'), indexRsi, now, gen),
    load(flowSlot, () => marketTerminalApi.getFlows({ window: '24h', sort: 'volume', limit: FLOWS_LIMIT }),
      report => indexFlows(report?.tokens), now, gen),
    load(rateSlot, () => marketTerminalApi.getCurrencyRate(), rate => rate, now, gen),
    load(largestTradeSlot, () => marketTerminalApi.getRecentSwaps({ minAda: LARGEST_TRADE_MIN_ADA, limit: LARGEST_TRADE_LIMIT }),
      swaps => largestTrades(swaps), now, gen),
    load(adaSparklineSlot, () => readAdaSparkline(now), points => points, now, gen),
  ])
    .then(changed => changed.some(Boolean))
    .catch(() => false)
    .finally(() => { if (inFlight === run) inFlight = null; });
  inFlight = run;
  return run;
}

/** RSI of a token, or undefined when the route is not ready or does not list it. */
export function rsiOf(unit: string): number | undefined {
  return rsiSlot.value.status === 'ready' ? rsiSlot.value.data?.get(unit) : undefined;
}

/** 24h flow of a token, or undefined when the route is not ready or the token is outside the returned set. */
export function flowOf(unit: string): AssetFlow | undefined {
  return flowSlot.value.status === 'ready' ? flowSlot.value.data?.get(unit) : undefined;
}

/** The currency-rate answer, or null until it is ready. */
export function currencyRateOrNull(): CurrencyRate | null {
  return rateSlot.value.status === 'ready' ? rateSlot.value.data : null;
}

/** ADA's USD price over the last 7 days, oldest first; [] until it is ready. */
export function adaSparkline(): number[] {
  return adaSparklineSlot.value.data ?? NO_POINTS;
}

/** Read-only view for components. Fetching is driven by useMarketData's poll, never from here. */
export function useMarketTableData() {
  const rsiReady = computed(() => rsiSlot.value.status === 'ready');
  const flowsReady = computed(() => flowSlot.value.status === 'ready');
  /** Every token with a positive 24h net flow, largest first; [] until the flows route is ready. */
  const inflows = computed<AssetFlow[]>(() =>
    flowSlot.value.status === 'ready' && flowSlot.value.data
      ? topInflows(flowSlot.value.data.values(), Number.POSITIVE_INFINITY) : []);
  /** The largest recent trades (>= LARGEST_TRADE_MIN_ADA, last 7 days), largest first; [] until ready. */
  const largeTrades = computed<DexSwap[]>(() =>
    largestTradeSlot.value.status === 'ready' ? largestTradeSlot.value.data ?? [] : []);
  return { rsiReady, flowsReady, inflows, largeTrades };
}
