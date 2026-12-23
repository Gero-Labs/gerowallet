import axios, { type InternalAxiosRequestConfig } from 'axios';

// Market data is routed through gero-backend's Nexus proxy
// (VITE_NEXUS_URL → <backend>/api/nexus), which injects the Nexus API key
// server-side. No client-side auth.
const axiosInstance = axios.create({
  baseURL: import.meta.env['VITE_NEXUS_URL'],
  timeout: 15000,
  headers: {
    'Content-Type': 'application/json',
  },
});

// gero-backend's Nexus proxy limits each IP (10 reads a second) and answers 429 with
// Retry-After: 1. Opening the dashboard sends a burst that can pass it, and the read refused is
// whichever came last, often the token price list. A GET refused that way is asked again once,
// after the wait the proxy names (capped), spread a little so the retries do not arrive together.
// Only GETs: a refused POST is its caller's to repeat.
export const RATE_LIMIT_DEFAULT_WAIT_MS = 1000;
export const RATE_LIMIT_MAX_WAIT_MS = 5000;
const RATE_LIMIT_SPREAD_MS = 300;

/** How long to wait before repeating a read the proxy refused with 429. `spread` is 0..1. */
export function rateLimitWaitMs(retryAfter: unknown, spread: number = Math.random()): number {
  const seconds = Number(retryAfter);
  const base = Number.isFinite(seconds) && seconds > 0
    ? Math.min(seconds * 1000, RATE_LIMIT_MAX_WAIT_MS)
    : RATE_LIMIT_DEFAULT_WAIT_MS;
  return Math.round(base + spread * RATE_LIMIT_SPREAD_MS);
}

type RateLimitedConfig = InternalAxiosRequestConfig & { rateLimitRetried?: boolean };

axiosInstance.interceptors.response.use(undefined, async (err: unknown) => {
  if (!axios.isAxiosError(err) || err.response?.status !== 429) throw err;
  const config = err.config as RateLimitedConfig | undefined;
  if (!config || config.rateLimitRetried || (config.method ?? 'get').toLowerCase() !== 'get') throw err;
  config.rateLimitRetried = true;
  const wait = rateLimitWaitMs(err.response.headers?.['retry-after']);
  await new Promise(resolve => setTimeout(resolve, wait));
  return axiosInstance.request(config);
});

export { axiosInstance as marketAxiosInstance };

// ── Interfaces ──────────────────────────────────────────────────────────────────

export interface TokenPriceResponse {
  assetId: string;
  dex: string | null;
  // Where the row comes from. Known launchpad values: 'SNEKFUN' / 'SOLADA' (bonding-curve
  // tokens, own feeds) and 'SNEKFUN_GRADUATE' / 'SOLADA_GRADUATE' (graduated to a DEX pool,
  // listed in the bulk price list, unverified). See modules/market/utils/launchpads.ts.
  source?: string | null;
  assetNameAscii: string;
  priceAda: number;
  priceUsd: number;
  priceEur: number;
  priceChange1h: number | null;
  priceChange24h: number | null;
  priceChange7d: number | null;
  priceChange30d: number | null;
  tvl: number;
  volume24h: number;
  volume7d: number | null;
  organicVolume24h: number;
  txnCount24h: number | null;
  makerCount24h: number | null;
  totalSupply: number | null;
  /** Display units; left out of the JSON while unknown (the single-token row carries it). */
  circulatingSupply?: number | null;
  /** Total supply x price, USD; left out while unknown. */
  fdv?: number | null;
  /** How marketCap was derived: 'CIRCULATING', or 'TOTAL_SUPPLY' (then an upper bound equal to fdv). */
  marketCapBasis?: string | null;
  /**
   * When the engine first saw a pool of this token, ISO date-time WITHOUT zone (server UTC).
   * Not a listing date: tokens listed before the engine's history began show that start.
   */
  firstSeen?: string | null;
  marketCap: number | null;
  liquidity: number | null;
  holders: number | null;
  // Metadata fields (from token_metadata join — may not be present yet)
  name: string | null;
  ticker: string | null;
  logo: string | null;
  fingerprint: string | null;
  decimals: number | null;
  verified: boolean | null;
  isNew: boolean | null;
  /** Whether the minting policy can no longer mint; left out of the JSON while unknown. */
  policyLocked?: boolean | null;
  updatedAt: string;
  /** Category label, e.g. "Stable"; "Wind-down" for a token its issuer is ending (issue 1780). */
  label?: string | null;
  /** Present only on a token being wound down; read it through parseTokenSunset. */
  sunset?: unknown;
}

export interface AdaPriceResponse {
  priceUsd: number;
  priceEur: number;
  priceChange24h: number;
  marketCap: number;
  volume24h: number;
  updatedAt: string;
}

export interface PriceHistoryResponse {
  id: number;
  assetId: string;
  dex: string;
  priceAda: number;
  priceUsd: number;
  volume: number;
  tvl: number;
  timestamp: string;
  slot: number;
}

export interface CandleResponse {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  currency?: string;
}

export interface SparklineResponse {
  /** Window the series covers, e.g. '24h' | '7d' | '30d'. */
  window: string;
  /** Number of points per series. */
  points: number;
  /** Per-token close-price series keyed by assetId (backend shape: { window, points, data }). */
  data: Record<string, number[]>;
}

/**
 * Which buys a sale is matched to for the realized P&L (cardano-market-data CostBasisMethod).
 * The server's default, when none is sent, is AVERAGE.
 */
export type CostBasisMethod = 'AVERAGE' | 'FIFO' | 'LIFO' | 'HIFO';

export interface WalletPnlToken {
  unit: string;
  displayName: string;
  /** Live balance, display units (decimals applied). */
  currentQuantity: number;
  avgCostBasisAda: number | null;
  currentPriceAda: number;
  realizedPnlAda: number;
  unrealizedPnlAda: number;
  /** realizedPnlAda + unrealizedPnlAda. */
  totalPnlAda?: number | null;
  unknownCostQuantity?: number | null;
  /** Total quantity ever bought with a known ADA cost, sold lots included. */
  swapAcquiredQuantity?: number | null;
  /** Total quantity ever received without a buy (transfers in, airdrops, rewards), at zero cost. */
  receivedQuantity?: number | null;
  /** How much of currentQuantity is held at zero cost; null when every held unit was bought. */
  zeroCostQuantity?: number | null;
  totalSoldQuantity?: number | null;
  totalSoldAda?: number | null;
  avgSellPriceAda?: number | null;
  costBasisComplete?: boolean;
}

export interface WalletPnlSummary {
  /** The wallet; null on a multi-wallet P&L of more than one wallet (see stakeAddresses). */
  stakeAddress: string | null;
  /** Every wallet the P&L covers (one entry for a single-wallet P&L). */
  stakeAddresses?: string[];
  totalPnlAda: number;
  totalRealizedPnlAda: number;
  totalUnrealizedPnlAda: number;
  tokens: WalletPnlToken[];
  truncated?: boolean;
  totalTransactions?: number;
  processedTransactions?: number;
  /** The method the realized P&L was matched with. */
  costBasisMethod?: CostBasisMethod | null;
}

/** One token or NFT in {@link WalletHoldings.holdings}. */
export interface WalletHolding {
  /** policy id + hex asset name */
  unit: string;
  displayName: string;
  /** Raw on-chain quantity (decimals NOT applied). */
  rawQuantity: number;
  decimals: number;
  /** ADA per whole token; for an NFT the NFT's price. Null when unpriced. */
  priceAda: number | null;
  valueAda: number | null;
  valueUsd: number | null;
  nft: boolean;
}

/** A liquidity position the wallet holds through its LP tokens. */
export interface WalletLpPosition {
  poolId: string;
  /** DEX name, e.g. 'MINSWAP_V2'; 'UNKNOWN' when the pool row has none. */
  dex: string;
  /** Ticker or decoded name of each side; 'ADA' for lovelace. */
  tokenAName: string;
  tokenBName: string;
  /** LP tokens held, raw units. */
  lpHeld: number;
  /** Share of the pool's LP supply, a FRACTION 0..1 (not a percent). */
  lpShare: number;
  /** The wallet's share of each reserve, decimals applied (ADA in ADA). */
  underlyingA: number;
  underlyingB: number;
  /** Null for a token/token pool without TVL. */
  valueAda: number | null;
}

/** GET /api/wallet/{stake}/holdings (cardano-market-data WalletService.buildHoldings). */
export interface WalletHoldings {
  stakeAddress: string;
  /** ADA, unclaimed staking rewards INCLUDED. */
  adaBalance: number;
  /** Unclaimed staking rewards, ADA (already inside adaBalance). */
  stakingRewards: number;
  /** adaBalance + tokenValueAda + nftValueAda + lpValueAda. */
  totalValueAda: number;
  /** Null while the ADA/USD rate is unknown. */
  totalValueUsd: number | null;
  tokenValueAda: number;
  nftValueAda: number;
  /** Sum of lpPositions[].valueAda. */
  lpValueAda: number;
  tokenCount: number;
  nftCount: number;
  holdingCount: number;
  holdings: WalletHolding[];
  lpPositions: WalletLpPosition[];
}

/** Optional filters of the real (on-chain limit order) order book. */
export interface OrderBookOptions {
  /** Include crossed orders: bids above the pool's spot price, asks below it. Server default false. */
  showCrossed?: boolean;
  /** Include outliers: orders priced above 50x or below 0.02x the spot price. Server default false. */
  showOutliers?: boolean;
}

export interface WalletSnapshot {
  timestamp: number;
  totalValueAda: number;
  totalValueUsd: number;
  totalValueEur?: number | null;
  adaBalance: number;
  tokenValueAda: number;
  nftValueAda: number;
}

/**
 * The 202 body wallet P&L and history answer while a wallet's full on-chain history is still
 * being fetched upstream (cardano-market-data). It carries no numbers. gero-backend forwards
 * the status and body but not the Retry-After header, so the hint is read from here.
 */
export interface WalletBackfillPending {
  status: 'PENDING';
  wallets?: { stakeAddress: string; backfill: 'COMPLETE' | 'IN_PROGRESS' | 'FAILED' }[];
  retryAfterSeconds?: number;
  message?: string;
}

/**
 * A wallet P&L or history answer: the data, or "not ready, ask again after retryAfterSeconds".
 * A string discriminant, because a boolean one does not narrow without strictNullChecks.
 */
export type WalletAnalyticsResult<T> =
  | { state: 'ready'; data: T }
  | { state: 'pending'; retryAfterSeconds: number };

const DEFAULT_PENDING_RETRY_SECONDS = 30;
/** How long a page keeps re-asking for a pending wallet before it leaves it pending. */
export const WALLET_PENDING_MAX_WAIT_MS = 30 * 60_000;

/** Delay before asking again after a PENDING answer: the server's hint, clamped to 5 s .. 5 min. */
export function pendingRetryDelayMs(retryAfterSeconds: number): number {
  const seconds = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
    ? retryAfterSeconds
    : DEFAULT_PENDING_RETRY_SECONDS;
  return Math.min(Math.max(seconds, 5), 300) * 1000;
}

function isWalletBackfillPending(body: unknown): body is WalletBackfillPending {
  return !!body && typeof body === 'object' && !Array.isArray(body)
    && (body as { status?: unknown }).status === 'PENDING';
}

/** Maps a 2xx wallet-analytics answer to ready data or pending (202 / PENDING body). */
export function toWalletAnalyticsResult<T>(status: number, body: unknown): WalletAnalyticsResult<T> {
  if (status === 202 || isWalletBackfillPending(body)) {
    const hint = isWalletBackfillPending(body) ? Number(body.retryAfterSeconds) : Number.NaN;
    return {
      state: 'pending',
      retryAfterSeconds: Number.isFinite(hint) && hint > 0 ? hint : DEFAULT_PENDING_RETRY_SECONDS,
    };
  }
  return { state: 'ready', data: body as T };
}

export interface LiquidityPool {
  poolId: string;
  dex: string;
  tokenAPolicyId: string;
  tokenAAssetName: string;
  tokenAReserve: number;
  tokenBPolicyId: string;
  tokenBAssetName: string;
  tokenBReserve: number;
  price: number;
  tvlAda: number;
  feePercent: number;
  updatedAt: string;
}

export interface OrderBookLevel {
  price: number;
  size: number;
  depthPercent: number;
}

export interface OrderBook {
  poolId: string;
  dex: string;
  tokenA: string;
  tokenB: string;
  currentPrice: number;
  tvlAda: number;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
}

export interface AssetPrice {
  asset: string;
  name: string;
  priceAda: number;
  priceUsd: number;
  updatedAt: string;
}

export interface LatestPricesResponse {
  date: string;
  assets: AssetPrice[];
}

export interface NftCollectionStats {
  policyId: string;
  floorPriceLovelace: number;
  lastSalePriceLovelace: number;
  totalVolumeLovelace: number;
  saleCount: number;
  updatedAt: string;
  // Metadata (from bulk endpoint)
  name?: string;
  imageUrl?: string;
  description?: string;
}

export interface NftSale {
  policyId: string;
  assetName: string;
  priceLovelace: number;
  sellerAddress: string;
  buyerAddress: string;
  marketplace: string;
  txHash: string;
  outputIndex: number;
  slot: number;
  blockTime: string;
}

export interface SwapHistory {
  txHash: string;
  type: 'BUY' | 'SELL';
  priceAda: number;
  volumeAda: number;
  dex: string;
  /** Epoch SECONDS (cardano-market-data SwapHistory.blockTime is a long). */
  blockTime: number;
}

// ── API Methods ─────────────────────────────────────────────────────────────────

export default {

  // ── Market Service ──────────────────────────────────────────────────────────

  async getAllPrices(): Promise<TokenPriceResponse[]> {
    // Full token list is a large aggregate (~6MB) that regularly takes 7-15s server-side,
    // right at the shared 15s axios cap — which intermittently tripped a spurious timeout.
    // Give this one call more headroom (the balance/native-price path uses fast endpoints).
    const { data } = await axiosInstance.get('/api/market/prices', { timeout: 30000 });
    return data;
  },

  async getTokenPrice(assetId: string): Promise<TokenPriceResponse> {
    const { data } = await axiosInstance.get(`/api/market/prices/${assetId}`);
    return data;
  },

  async getTokenPricesAcrossDexes(assetId: string): Promise<TokenPriceResponse[]> {
    const { data } = await axiosInstance.get(`/api/market/prices/${assetId}/all`);
    return data;
  },

  async getTopByVolume(limit: number = 20): Promise<TokenPriceResponse[]> {
    const { data } = await axiosInstance.get('/api/market/prices/top-volume', { params: { limit } });
    return data;
  },

  async getTopByTvl(limit: number = 20): Promise<TokenPriceResponse[]> {
    const { data } = await axiosInstance.get('/api/market/prices/top-tvl', { params: { limit } });
    return data;
  },

  async getAdaPrice(): Promise<AdaPriceResponse> {
    const { data } = await axiosInstance.get('/api/market/ada');
    return data;
  },

  async getPriceHistory(assetId: string, from: string, to: string): Promise<PriceHistoryResponse[]> {
    const { data } = await axiosInstance.get(`/api/market/history/${assetId}`, { params: { from, to } });
    return data;
  },

  async getPriceAtTime(assetId: string, time: string): Promise<PriceHistoryResponse> {
    const { data } = await axiosInstance.get(`/api/market/history/${assetId}/at`, { params: { time } });
    return data;
  },

  async getAllTokenIds(): Promise<string[]> {
    const { data } = await axiosInstance.get('/api/market/tokens');
    return data;
  },

  // ── Price Service ───────────────────────────────────────────────────────────

  /**
   * `quoteAssetId` (policy id + hex asset name) prices the token in another token instead of ADA;
   * omitted, the server uses 'lovelace'. Ignored for ADA itself and for usd/eur candles.
   */
  async getCandles(assetId: string, resolution: string = '1h', from?: string, to?: string, currency?: string, quoteAssetId?: string): Promise<CandleResponse[]> {
    // ADA uses a dedicated endpoint (the generic one returns [] for lovelace)
    if (assetId === 'lovelace' || assetId === 'ada') {
      const { data } = await axiosInstance.get('/api/prices/ada/candles', { params: { currency, resolution, from, to } });
      return data;
    }
    const params = quoteAssetId === undefined
      ? { assetId, resolution, from, to, currency }
      : { assetId, resolution, from, to, currency, quoteAssetId };
    const { data } = await axiosInstance.get('/api/prices/historical/candles', { params });
    return data;
  },

  async getLatestPrices(symbols?: string[]): Promise<LatestPricesResponse> {
    const { data } = await axiosInstance.get('/api/prices/latest', { params: { symbols: symbols?.join(',') } });
    return data;
  },

  /**
   * Inline sparkline price series for every token over the given window (e.g. '7d').
   * Backend shape: { window, points, data: { [assetId]: number[] } } (PriceController#getSparklines).
   * NOTE: may 404 until prod deploys /api/prices/sparklines — callers must treat it as best-effort.
   */
  async getSparklines(window: string = '7d'): Promise<SparklineResponse> {
    // The Nexus proxy does not forward /sparklines, but the public market backend
    // serves it (same source the market-data website uses). Hit it directly —
    // CSP/host_permissions already allow *.gerowallet.io.
    const base = (import.meta.env['VITE_MARKET_API_URL'] as string | undefined) || 'https://market.gerowallet.io';
    const { data } = await axios.get(`${base}/api/v1/prices/sparklines`, { params: { window }, timeout: 15000 });
    return data;
  },

  /**
   * snek.fun bonding-curve tokens — a separate off-chain feed (source: "SNEKFUN").
   * Not forwarded by the Nexus proxy, so hit the public market backend directly
   * (same pattern as getSparklines).
   */
  async getSnekFunTokens(): Promise<TokenPriceResponse[]> {
    const base = (import.meta.env['VITE_MARKET_API_URL'] as string | undefined) || 'https://market.gerowallet.io';
    const { data } = await axios.get(`${base}/api/v1/market/snekfun`, { timeout: 15000 });
    return data;
  },

  /**
   * Solada (solada.fun) bonding-curve tokens (source/dex "SOLADA") plus its graduates
   * (source "SOLADA_GRADUATE"), sorted by market cap. Same off-chain-feed shape as
   * snek.fun and, like it, read from the public market backend directly.
   * `limit` 0..500, 0 = all (capped at 500 server-side); omitted = server default.
   */
  async getSoladaTokens(limit?: number): Promise<TokenPriceResponse[]> {
    const base = (import.meta.env['VITE_MARKET_API_URL'] as string | undefined) || 'https://market.gerowallet.io';
    const params = limit === undefined ? undefined : { limit };
    const { data } = await axios.get(`${base}/api/v1/market/solada`, { params, timeout: 15000 });
    return data;
  },

  // ── Wallet Service ──────────────────────────────────────────────────────────

  /** Pending (202) until the wallet's full history is fetched upstream; see {@link WalletBackfillPending}. */
  async getWalletPnl(stakeAddress: string, method?: CostBasisMethod): Promise<WalletAnalyticsResult<WalletPnlSummary>> {
    const config = method === undefined ? { timeout: 60000 } : { timeout: 60000, params: { method } };
    const { status, data } = await axiosInstance.get(`/api/wallet/${stakeAddress}/pnl`, config);
    return toWalletAnalyticsResult<WalletPnlSummary>(status, data);
  },

  /** Pending (202) until the wallet's full history is fetched upstream; see {@link WalletBackfillPending}. */
  async getWalletHistory(stakeAddress: string, resolution: string = '1D', adaOnly: boolean = true): Promise<WalletAnalyticsResult<WalletSnapshot[]>> {
    const { status, data } = await axiosInstance.get(`/api/wallet/${stakeAddress}/history`, { params: { resolution, adaOnly } });
    return toWalletAnalyticsResult<WalletSnapshot[]>(status, data);
  },

  async getWalletHoldings(stakeAddress: string): Promise<WalletHoldings> {
    const { data } = await axiosInstance.get(`/api/wallet/${stakeAddress}/holdings`);
    return data;
  },

  // ── DEX Service ─────────────────────────────────────────────────────────────

  async getPoolsByToken(policyId: string, assetName: string): Promise<LiquidityPool[]> {
    const { data } = await axiosInstance.get(`/api/dex/pools/token/${policyId}/${assetName}`);
    return data;
  },

  async getOrderBook(poolId: string, levels: number = 20, options: OrderBookOptions = {}): Promise<OrderBook> {
    const params: { levels: number } & OrderBookOptions = { levels };
    if (options.showCrossed !== undefined) params.showCrossed = options.showCrossed;
    if (options.showOutliers !== undefined) params.showOutliers = options.showOutliers;
    const { data } = await axiosInstance.get(`/api/dex/orderbook/${poolId}`, { params });
    return data;
  },

  async getSimulatedOrderBook(poolId: string, levels: number = 20): Promise<OrderBook> {
    const { data } = await axiosInstance.get(`/api/dex/orderbook/${poolId}/simulated`, { params: { levels } });
    return data;
  },

  async getTopPoolsByTvl(limit: number = 20): Promise<LiquidityPool[]> {
    const { data } = await axiosInstance.get('/api/dex/pools/top-tvl', { params: { limit } });
    return data;
  },

  // ── NFT Service ──────────────────────────────────────────────────────────────

  async getNftCollections(sort: string = 'volume', limit: number = 50): Promise<NftCollectionStats[]> {
    const { data } = await axiosInstance.get('/api/nft/collections', { params: { sort, limit } });
    return data;
  },

  async getNftCollectionStats(policyId: string): Promise<NftCollectionStats> {
    const { data } = await axiosInstance.get(`/api/nft/collection/${policyId}`);
    return data;
  },

  async getNftCollectionSales(policyId: string, limit: number = 20): Promise<NftSale[]> {
    const { data } = await axiosInstance.get(`/api/nft/collection/${policyId}/sales`, { params: { limit } });
    return data;
  },

  async getNftFloorPrice(policyId: string): Promise<{ floorPriceLovelace: number }> {
    const { data } = await axiosInstance.get(`/api/nft/collection/${policyId}/floor`);
    return data;
  },

  async getNftAssetPrice(policyId: string, assetName: string): Promise<{ priceLovelace: number }> {
    const { data } = await axiosInstance.get(`/api/nft/asset/${policyId}/${assetName}/price`);
    return data;
  },

  // ── Swap History ──────────────────────────────────────────────────────────
  async getTokenSwaps(policyId: string, assetName: string, limit: number = 20): Promise<SwapHistory[]> {
    const { data } = await axiosInstance.get(`/api/dex/swaps/token/${policyId}/${assetName}`, { params: { limit } });
    return data;
  },
};
