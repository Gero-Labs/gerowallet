import { ref, computed, effectScope, watch, onUnmounted, getCurrentInstance, type Ref, type ComputedRef, type WatchStopHandle } from 'vue';
import marketApi, { type TokenPriceResponse, type CandleResponse } from '@/api/market-api';
import { tokenMetadataStore } from '@/stores/tokenMetadataStore';
import { walletStore } from '@/stores/walletStore';
import { Blockchain } from '@/models/types';
import networks from '@/utils/networks';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { applyTokenImageOverride } from '@/shared/utils/resolver';
import { isRealFiAsset } from '@/modules/realfi/assets';
import { launchpadOf } from '@/modules/market/utils/launchpads';
import { parseTokenSunset, type TokenSunset } from '@/shared/utils/tokenSunset';

export interface MarketToken {
  unit: string;
  name: string;
  ticker: string;
  img: string;
  verified: boolean;
  price: number;
  priceAda: number;
  priceEur: number;
  change1h: number;
  change24h: number;
  change7d: number;
  change30d?: number;
  volume24h: number;
  volume7d?: number;
  txnCount24h?: number | null;
  makerCount24h?: number | null;
  totalSupply?: number | null;
  sparkline?: number[];
  mcap: number | null;
  tvl: number | null;
  liquidity: number;
  holders: number | null;
  isNew: boolean;
  policyLocked: boolean;
  fingerprint: string;
  decimals: number;
  // True when decimals could not be resolved from registry metadata or any
  // market fallback, so `decimals`/`balance` above fell back to raw units
  // instead of a wrong divided-by-decimals value (issue 1003).
  decimalsUnknown?: boolean;
  description?: string;
  // Populated when cross-referencing with wallet holdings
  balance?: number;
  value?: number;
  allocation?: number;
  // Additional fields from API
  organicVolume24h?: number;
  dex?: string;
  // Raw feed origin (TokenPriceResponse.source), e.g. 'SOLADA_GRADUATE'.
  source?: string | null;
  avgCostBasis?: number | null;
  totalPnl?: number | null;
  realizedPnl?: number | null;
  unrealizedPnl?: number | null;
  isNative?: boolean;
  isSnekFun?: boolean;
  // Same as isSnekFun, for Solada (solada.fun). Carry both wherever one travels.
  isSolada?: boolean;
  // Visible but not sendable. Carry it wherever isSnekFun travels — missing here
  // means the verified-only filter silently strips the row.
  isProgrammable?: boolean;
  /** Holdings rows only: the ADA held by the wallet's own Gero listings (their deposits), owned
   *  but not spendable until the listing is bought or cancelled. */
  isListed?: boolean;
  /** Holdings rows only: the part of `balance` staked in each dApp (decimals applied), valued at
   *  the row's price. Absent when nothing of the unit is staked. */
  stakedInDapps?: { dappName: string; balance: number; value: number }[];
  /** Holdings rows only: the spendable part of `balance` (decimals applied). Set where part or all
   *  of the row is not spendable through Gero. The token detail shows it as the Available line;
   *  Send, swap and max never read a holdings row: they size from walletStore.tokens, whose
   *  records hold only this part. */
  availableBalance?: number;
  /** Holdings rows only: locked at the PLB address AND listed in the CIP-113 registry (issue 1267). */
  cip113Registered?: boolean;
  // Stable row identity: a unit can appear twice (spendable + locked), and `unit`
  // alone collides as a v-data-table item-key.
  rowKey?: string;
  // Carried so the programmable exemption cannot override a hide-scam preference.
  isScam?: boolean;
  /** The issuer is winding this token down (issue 1780). Carry it wherever a row is rebuilt. */
  sunset?: TokenSunset | null;
}

export interface CandlestickDataPoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface AdaMarketData {
  priceUsd: number;
  priceEur: number;
  priceChange24h: number;
  marketCap: number;
  volume24h: number;
}

// --- Singleton state (shared across all component instances) ---

const allTokens: Ref<MarketToken[]> = ref([]);
// Read-only view of the module-level market cache, for passive watchers (see below).
export const marketTokensRef: Readonly<Ref<MarketToken[]>> = allTokens;
const snekTokens: Ref<MarketToken[]> = ref([]);
const soladaTokens: Ref<MarketToken[]> = ref([]);
const adaData: Ref<AdaMarketData | null> = ref(null);
const loading = ref(false);
const error: Ref<string | null> = ref(null);

let initialized = false;
let refreshInterval: ReturnType<typeof setInterval> | null = null;
let fetchSeq = 0;
let cacheScope: string | undefined;
let inFlight: { scope: string; request: Promise<void> } | undefined;
let sparklineMap: Record<string, number[]> = {};
// Moves when the market changes or polling stops: nothing requested before it may publish.
let marketEpoch = 0;
// The request each optional feed last published. A slower, older reply never replaces it.
const feedSeq = { sparklines: 0, snekfun: 0, solada: 0 };
type OptionalFeed = keyof typeof feedSeq;

/**
 * What the rows depend on: prices are per chain and network, not per wallet. Another
 * account on the same network keeps the table, so its totals never fall to zero while
 * the bulk price read (several seconds) runs again. The one field a wallet does own,
 * `isProgrammable`, follows the wallet through restampProgrammable().
 */
function marketScope(): string {
  const wallet = walletStore.loggedWallet;
  return JSON.stringify([wallet?.chain, wallet?.network]);
}

/** A unit the wallet holds at a CIP-113 address: the same test enrichWithStores() stamps rows with. */
function isHeldProgrammable(unit: string): boolean {
  return Object.prototype.hasOwnProperty.call(walletStore.programmableTokens || {}, unit);
}

/** Re-stamps the rows on screen when the wallet, or what it holds, changes between two polls. */
function restampProgrammable(): void {
  for (const rows of [allTokens, snekTokens, soladaTokens]) {
    for (const token of rows.value) {
      if (token.isNative) continue;
      const held = isHeldProgrammable(token.unit);
      if (!!token.isProgrammable !== held) token.isProgrammable = held;
    }
  }
}

// Load the shared USD→EUR rate as soon as the market module is in use.
const { loadExchangeRate: _loadExchangeRate } = useCurrencyConverter();
_loadExchangeRate();
let consumerCount = 0;

// --- Helper: enrich API data with store data (token registry as fallback) ---

function enrichWithStores(apiToken: TokenPriceResponse, sparklineMap?: Record<string, number[]>): MarketToken {
  const assetId = apiToken.assetId;

  // Token-registry data as fallback for fields the backend doesn't yet provide
  const dhToken = (tokenMetadataStore.tokens as Record<string, {
    fingerprint?: string;
    name?: string;
    ticker?: string;
    verified?: boolean;
    holders?: number | null;
    decimals?: number;
  } | undefined>)[assetId];

  // Fingerprint: prefer API, fallback to the token registry
  const fingerprint = apiToken.fingerprint || dhToken?.fingerprint || '';

  // Market cap: trust the backend value. The backend already suppresses implausible /
  // placeholder-supply market caps (isPlausibleMarketCapAda) and returns null for them, so
  // we surface that null as-is ('—'). the token registry is metadata-only — no numeric mcap fallback.
  const mcap = apiToken.marketCap ?? null;

  const launchpad = launchpadOf(apiToken.source, apiToken.dex);

  // Market rows are built from the price feed, which knows nothing about CIP-113. The
  // wallet does: a unit held at the programmable-logic-base address is one Gero refuses
  // to move, so the badge and — more importantly — the swap-widget suppression in
  // TokenDetailPanel have to hold for the row opened from Market too, not just for the
  // holdings rows useHoldingsValuation stamps.
  const isProgrammable = isHeldProgrammable(assetId);

  return {
    unit: assetId,
    rowKey: assetId,
    isProgrammable,
    name: apiToken.name || dhToken?.name || apiToken.assetNameAscii || assetId,
    ticker: apiToken.ticker || dhToken?.ticker || apiToken.assetNameAscii || '',
    img: apiToken.logo || '',
    // Same rule as useHoldingsValuation: RealFi's canonical assets count as verified
    // before any market source has caught up with them.
    verified: (apiToken.verified ?? dhToken?.verified ?? false) || isRealFiAsset(assetId),
    price: apiToken.priceUsd,
    priceAda: apiToken.priceAda,
    priceEur: apiToken.priceEur ?? 0,
    change1h: apiToken.priceChange1h ?? 0,
    change24h: apiToken.priceChange24h ?? 0,
    change7d: apiToken.priceChange7d ?? 0,
    change30d: apiToken.priceChange30d ?? 0,
    volume24h: apiToken.volume24h ?? 0,
    volume7d: apiToken.volume7d ?? 0,
    txnCount24h: apiToken.txnCount24h ?? null,
    makerCount24h: apiToken.makerCount24h ?? null,
    totalSupply: apiToken.totalSupply ?? null,
    sparkline: sparklineMap?.[assetId] ?? [],
    mcap,
    tvl: apiToken.tvl ?? null,
    liquidity: apiToken.liquidity ?? 0,
    // The bulk /api/market/prices endpoint does not return a holders count, so
    // this is null (renders "—") unless the token registry happens to have it. Showing 0
    // would be misleading. (A real count needs the backend to add holders to the
    // bulk endpoint, or proxy /api/dex/tokens/{p}/{n}/holders.)
    holders: apiToken.holders ?? dhToken?.holders ?? null,
    isNew: apiToken.isNew ?? false,
    policyLocked: false, // TODO: get from API — default false until backend provides minting policy status
    fingerprint,
    decimals: apiToken.decimals ?? dhToken?.decimals ?? 0,
    organicVolume24h: apiToken.organicVolume24h ?? 0,
    dex: apiToken.dex ?? undefined,
    source: apiToken.source ?? null,
    // Match both the pre-graduation feed (source 'SNEKFUN' / 'SOLADA') and graduated
    // tokens that have moved to the bulk /prices feed (source '<MARKER>_GRADUATE').
    // Without the prefix match (launchpadOf), graduated launchpad tokens (which are
    // unverified) get stripped by the verified/scam filter and only their stale
    // bonding-curve snapshot survives.
    isSnekFun: launchpad === 'snekfun',
    isSolada: launchpad === 'solada',
    sunset: parseTokenSunset(apiToken.sunset),
  };
}

// --- Fetch all tokens ---

function fetchAllTokens(silent = false): Promise<void> {
  const scope = marketScope();
  // A slow poll must get a chance to publish before another poll starts.
  if (inFlight?.scope === scope) return inFlight.request;

  const seq = ++fetchSeq;
  const isStale = () => seq !== fetchSeq || scope !== marketScope();
  if (scope !== cacheScope) {
    ++marketEpoch;
    inFlight = undefined;
    cacheScope = scope;
    allTokens.value = [];
    snekTokens.value = [];
    soladaTokens.value = [];
    adaData.value = null;
    sparklineMap = {};
    error.value = null;
    loading.value = false;
    wsConnected.value = false;
  }
  if (walletStore.loggedWallet?.chain === Blockchain.BITCOIN) return Promise.resolve();

  // Charts and launchpad lists are requested after the table is published, so the next
  // poll has usually started by the time they answer. They still describe this market:
  // only another market, a stopped poll or a newer reply of the same feed drops one.
  const epoch = marketEpoch;
  const takeFeed = (feed: OptionalFeed): boolean => {
    if (epoch !== marketEpoch || seq < feedSeq[feed]) return false;
    feedSeq[feed] = seq;
    return true;
  };

  const request = loadPrices(silent, isStale, takeFeed).finally(() => {
    if (inFlight?.request === request) inFlight = undefined;
    if (!isStale()) {
      loading.value = false;
      wsConnected.value = !error.value;
    }
  });
  inFlight = { scope, request };
  return request;
}

async function loadPrices(
  silent: boolean,
  isStale: () => boolean,
  takeFeed: (feed: OptionalFeed) => boolean,
): Promise<void> {
  if (!silent) loading.value = true;
  error.value = null;

  try {
    const chain = walletStore.loggedWallet?.chain;

    let nativePrice: { priceUsd: number; priceEur: number; priceChange24h: number; marketCap: number; volume24h: number };

    // Native ADA price. The backend Nexus market upstream intermittently
    // returns a transient 502/503/504 — a single blip must NOT blank the whole
    // market view for a poll cycle. Degrade to the last-known native price
    // (kept in adaData) and let the next poll refill. Only surface a hard error
    // when we have no cached native price at all (genuine first-load failure).
    try {
      const adaPrice = await marketApi.getAdaPrice();
      nativePrice = {
        priceUsd: adaPrice.priceUsd,
        priceEur: adaPrice.priceEur ?? 0,
        priceChange24h: adaPrice.priceChange24h ?? 0,
        marketCap: adaPrice.marketCap ?? 0,
        volume24h: adaPrice.volume24h ?? 0,
      };
    } catch (e) {
      if (!adaData.value) throw e; // no cached price to fall back on — surface it
      console.debug('Market: ADA price unavailable, reusing last-known native price', e);
      nativePrice = {
        priceUsd: adaData.value.priceUsd,
        priceEur: adaData.value.priceEur,
        priceChange24h: adaData.value.priceChange24h,
        marketCap: adaData.value.marketCap ?? 0,
        volume24h: adaData.value.volume24h ?? 0,
      };
    }

    if (isStale()) return;
    // A temporary failure of the bulk endpoint should only delay token updates.
    let allPrices: TokenPriceResponse[] | undefined;
    try {
      allPrices = await marketApi.getAllPrices();
    } catch (e) {
      console.debug('Market: token list unavailable (prices endpoint slow/unreachable)', e);
    }
    if (isStale()) return;
    const tokens = allPrices?.length
      ? allPrices.map(tp => enrichWithStores(tp, sparklineMap))
      : allTokens.value;

    // Build the native token at position 0
    const nativeName = networks.resolveCurrencyName(chain, walletStore.loggedWallet?.network) || 'Cardano';
    const nativeTicker = networks.resolveCurrencyTicker(chain, walletStore.loggedWallet?.network) || 'ADA';
    const nativeImg = networks.resolveCurrencyImage(chain, walletStore.loggedWallet?.network) || '';
    const nativeToken: MarketToken = {
      unit: 'lovelace',
      rowKey: 'lovelace',
      name: nativeName,
      ticker: nativeTicker,
      img: nativeImg,
      verified: true,
      price: nativePrice.priceUsd,
      priceAda: 1,
      priceEur: nativePrice.priceEur,
      change1h: 0,
      change24h: nativePrice.priceChange24h,
      change7d: 0,
      change30d: 0,
      volume24h: nativePrice.volume24h,
      volume7d: 0,
      txnCount24h: null,
      makerCount24h: null,
      totalSupply: null,
      sparkline: [],
      mcap: nativePrice.marketCap,
      tvl: null,
      liquidity: 0,
      holders: null,
      isNew: false,
      policyLocked: true,
      fingerprint: '',
      decimals: 6,
      isNative: true,
    };

    const filtered = tokens.filter(t => t.unit !== 'lovelace');
    allTokens.value = [nativeToken, ...filtered];

    // Charts and bonding curves have independent endpoints. They can finish in
    // either order, and neither should hold up the table or a future price poll.
    void marketApi.getSparklines('7d').then(resp => {
      if (!resp?.data || !takeFeed('sparklines')) return;
      sparklineMap = resp.data;
      for (const rows of [allTokens, snekTokens, soladaTokens]) {
        for (const token of rows.value) {
          const points = sparklineMap[token.unit];
          if (points) token.sparkline = points;
        }
      }
    }).catch(e => console.debug('Market: sparklines unavailable', e));

    const publishLaunchpad = (feed: OptionalFeed, target: Ref<MarketToken[]>) => (rows: TokenPriceResponse[]) => {
      if (!takeFeed(feed)) return;
      // Graduated tokens already have richer rows in the bulk feed: the table as it is
      // when the reply lands, which a later poll may have replaced.
      const existing = new Set(allTokens.value.map(t => t.unit));
      target.value = (rows ?? [])
        .map(tp => enrichWithStores(tp, sparklineMap))
        .filter(t => !existing.has(t.unit));
    };
    void marketApi.getSnekFunTokens().then(publishLaunchpad('snekfun', snekTokens)).catch(() => {});
    void marketApi.getSoladaTokens().then(publishLaunchpad('solada', soladaTokens)).catch(() => {});

    // Set adaData ref (used for native currency price display)
    adaData.value = {
      priceUsd: nativePrice.priceUsd,
      priceEur: nativePrice.priceEur,
      priceChange24h: nativePrice.priceChange24h,
      marketCap: nativePrice.marketCap,
      volume24h: nativePrice.volume24h,
    };
  } catch (e) {
    // Don't let a stale/superseded call surface its error over a newer fetch.
    if (!isStale()) {
      console.error('Market: Failed to fetch tokens', e);
      error.value = (e instanceof Error ? e.message : '') || 'Failed to load market data';
    }
  }
}

// --- Candles (async) ---

/** Lookback durations per timeframe */
const TIMEFRAME_LOOKBACK: Record<string, number> = {
  '15m': 2 * 86400_000,
  '1h': 7 * 86400_000,
  '1d': 90 * 86400_000,
  '1w': 365 * 86400_000,
};

/** Bucket size in seconds per timeframe (for grouping price history into candles) */
const TIMEFRAME_BUCKET: Record<string, number> = {
  '15m': 15 * 60,
  '1h': 3600,
  '1d': 86400,
  '1w': 7 * 86400,
};

/**
 * Build OHLCV candles from raw price history snapshots.
 * Groups data points into time buckets matching the requested timeframe.
 * @param history
 * @param timeframe
 * @param priceField - which price field to use ('priceAda' or 'priceUsd')
 */
function buildCandlesFromHistory(
  history: { priceAda: number; priceUsd: number; volume: number; timestamp: string }[],
  timeframe: string,
  priceField: 'priceAda' | 'priceUsd' = 'priceAda',
): CandlestickDataPoint[] {
  const bucketSize = TIMEFRAME_BUCKET[timeframe] || 3600;
  const buckets = new Map<number, { open: number; high: number; low: number; close: number; volume: number; firstTime: number; lastTime: number }>();

  for (const h of history) {
    const price = h[priceField];
    if (!price || price <= 0) continue;
    const ts = Math.floor(new Date(h.timestamp).getTime() / 1000);
    const bucketKey = Math.floor(ts / bucketSize) * bucketSize;
    const existing = buckets.get(bucketKey);

    if (!existing) {
      buckets.set(bucketKey, {
        open: price,
        high: price,
        low: price,
        close: price,
        volume: h.volume || 0,
        firstTime: ts,
        lastTime: ts,
      });
    } else {
      if (ts < existing.firstTime) {
        existing.open = price;
        existing.firstTime = ts;
      }
      if (ts > existing.lastTime) {
        existing.close = price;
        existing.lastTime = ts;
      }
      if (price > existing.high) existing.high = price;
      if (price < existing.low) existing.low = price;
      existing.volume += h.volume || 0;
    }
  }

  return Array.from(buckets.entries())
    .sort(([a], [b]) => a - b)
    .map(([time, b]) => ({
      time,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume,
    }));
}

/** Map frontend timeframe values to backend resolution format (1D/1W are uppercase) */
const RESOLUTION_MAP: Record<string, string> = {
  '15m': '15m',
  '1h': '1h',
  '1d': '1D',
  '1w': '1W',
};

async function getTokenCandles(unit: string, timeframe: string, currency?: string): Promise<CandlestickDataPoint[]> {
  const isAda = unit === 'lovelace';
  const assetId = isAda ? 'lovelace' : unit;
  const resolution = RESOLUTION_MAP[timeframe] || timeframe;
  const to = Math.floor(Date.now() / 1000).toString();

  // For non-ADA tokens: don't pass currency to API (data is ADA-denominated by default,
  // USD-converted data stops early). Only ADA uses currency param for USD/EUR pricing.
  const apiCurrency = isAda ? currency : (currency === 'ada' ? undefined : currency);

  // Lookback: fetch candles from a reasonable time ago based on timeframe
  const lookbackSeconds: Record<string, number> = {
    '5m': 2 * 86400,       // 2 days
    '15m': 7 * 86400,      // 1 week
    '1h': 30 * 86400,      // 1 month
    '1d': 365 * 86400,     // 1 year
    '1w': 2 * 365 * 86400, // 2 years
  };
  const from = Math.floor(Date.now() / 1000 - (lookbackSeconds[timeframe] || 365 * 86400));

  try {
    const candles: CandleResponse[] = await marketApi.getCandles(assetId, resolution, from.toString(), to, apiCurrency);
    if (candles.length > 0) {
      return candles
        .filter(c => c.open != null && c.close != null)
        .map(c => ({
          time: c.time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        }));
    }
  } catch {
    // Candle endpoint failed — fall through to price history
  }

  // Fallback: build candles from price history snapshots
  try {
    const lookback = TIMEFRAME_LOOKBACK[timeframe] || 7 * 86400_000;
    const now = new Date();
    const from = new Date(now.getTime() - lookback).toISOString();
    const toIso = now.toISOString();
    const history = await marketApi.getPriceHistory(assetId, from, toIso);
    if (history.length > 0) {
      // Use priceUsd for USD/EUR, priceAda for ADA (EUR uses USD as base — no native EUR in history)
      const priceField = currency === 'ada' ? 'priceAda' : 'priceUsd';
      console.debug(`📊 Built ${history.length} price points into candles for ${assetId} (${timeframe}, ${currency || 'ada'})`);
      return buildCandlesFromHistory(history, timeframe, priceField);
    }
  } catch (err) {
    console.warn(`Market: Failed to fetch price history for ${unit} (${timeframe})`, err);
  }

  return [];
}

// --- Search & lookup ---

function searchTokens(query: string): MarketToken[] {
  if (!query.trim()) return allTokens.value;
  const q = query.toLowerCase().trim();
  return allTokens.value.filter(
    t => t.name.toLowerCase().includes(q) || t.ticker.toLowerCase().includes(q)
  );
}

// Exported at module scope so consumers (e.g. the embedded swap widget's token
// resolver/catalog) can read the market cache PASSIVELY — without calling
// useMarketData(), which would register a poll consumer and start the 15s
// interval. These read the shared `allTokens` ref with no side effects; they
// return empty/undefined until some active useMarketData() consumer fills it.
const tokensByUnit = computed(() => {
  const index = new Map<string, MarketToken>();
  for (const token of allTokens.value) {
    const unit = token.unit;
    // Preserve Array.find's first match, including duplicate units across venues.
    if (!index.has(unit)) index.set(unit, token);
  }
  return index;
});

export function getTokenByUnit(unit: string): MarketToken | undefined {
  return tokensByUnit.value.get(unit);
}

/**
 * Resolve a token's logo image from market data (single source of truth), keyed by unit.
 * Falls back to the wallet's chain logo when market data has no logo for the token.
 * Reactive on `allTokens`, so images appear as soon as market data loads.
 * @param token - anything carrying `unit` (and optionally `ticker`/`name` for overrides)
 */
export function getTokenImage(token: { unit?: string; ticker?: string; name?: string; img?: string } | null | undefined): string {
  const chainLogo = networks.resolveCurrencyImage(walletStore.loggedWallet?.chain, walletStore.loggedWallet?.network) || '';
  const name = token?.ticker || token?.name;
  // Hard overrides win (e.g. NIGHT ships a bundled logo).
  const override = applyTokenImageOverride(name, '');
  if (override) return override;
  const unit = token?.unit;
  // The native token always uses the bundled chain logo.
  if (!unit || unit === 'lovelace') return chainLogo;
  // Prefer market-data logo; then any image the token already carries
  // (e.g. on-chain metadata resolved for wallet assets in the Send flow); then chain logo.
  return getTokenByUnit(unit)?.img || token?.img || chainLogo;
}

// --- Price polling state ---

// Kept for the portfolio "live data" indicator. The live WebSocket was removed
// in favour of REST polling through the backend Nexus proxy; this now reflects
// whether the most recent price poll succeeded.
const wsConnected = ref(false);

let stopMarketWatcher: WatchStopHandle | null = null;

function cleanup(): void {
  if (refreshInterval) {
    clearInterval(refreshInterval);
    refreshInterval = null;
  }
  stopMarketWatcher?.();
  stopMarketWatcher = null;
  ++fetchSeq;
  ++marketEpoch;
  inFlight = undefined;
  loading.value = false;
  initialized = false;
}

// --- Composable ---

export function useMarketData() {
  // Initialize once on first composable call
  if (!initialized) {
    initialized = true;
    // Shared by all consumers, even after the first component unmounts.
    stopMarketWatcher = effectScope(true).run(() => {
      const stopScope = watch(marketScope, () => { void fetchAllTokens(); }, { immediate: true });
      // The wallet's CIP-113 holdings: another account, or a unit that arrived or left.
      const stopHeld = watch(
        () => Object.keys(walletStore.programmableTokens || {}).join(','),
        restampProgrammable,
      );
      return () => { stopScope(); stopHeld(); };
    })!;
    // Poll prices every 15s while the tab is visible (replaces the live WebSocket).
    refreshInterval = setInterval(() => {
      if (!document.hidden) void fetchAllTokens(true);
    }, 15_000);
  }

  // Track consumers to cleanup interval when no components are using it
  consumerCount++;
  if (getCurrentInstance()) {
    onUnmounted(() => {
      consumerCount--;
      if (consumerCount <= 0) {
        cleanup();
      }
    });
  }

  const trendingTokens: ComputedRef<MarketToken[]> = computed(() =>
    [...allTokens.value].sort((a, b) => b.volume24h - a.volume24h).slice(0, 20)
  );

  const topGainers: ComputedRef<MarketToken[]> = computed(() =>
    [...allTokens.value]
      .filter(tok => tok.change24h > 0)
      .sort((a, b) => b.change24h - a.change24h)
      .slice(0, 20)
  );

  const topLosers: ComputedRef<MarketToken[]> = computed(() =>
    [...allTokens.value]
      .filter(tok => tok.change24h < 0)
      .sort((a, b) => a.change24h - b.change24h)
      .slice(0, 20)
  );

  const newTokens: ComputedRef<MarketToken[]> = computed(() =>
    allTokens.value.filter(t => t.isNew)
  );

  return {
    allTokens,
    snekTokens,
    soladaTokens,
    adaData,
    trendingTokens,
    topGainers,
    topLosers,
    newTokens,
    loading,
    error,
    searchTokens,
    getTokenByUnit,
    getTokenImage,
    getTokenCandles,
    wsConnected,
    fetchAllTokens,
    cleanup,
  };
}
