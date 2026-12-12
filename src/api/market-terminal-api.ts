import axios, { type AxiosResponse } from 'axios';
import {
  marketAxiosInstance,
  toWalletAnalyticsResult,
  type CostBasisMethod,
  type TokenPriceResponse,
  type WalletPnlSummary,
} from './market-api';

// Market-data reads for the trading terminal: order flow, trades feeds, pools, DEX stats, RSI and
// the wallet's own trades. Same client and base URL as market-api.ts (gero-backend's Nexus proxy,
// VITE_NEXUS_URL); the JSON is cardano-market-data's (engine path /api/v1/..., Nexus /api/...).
//
// ── Availability contract (read this before calling anything here) ────────────────────────────
// Every function resolves to a discriminated result instead of throwing for "not here":
//   { state: 'ready', data }          the answer; an EMPTY list/page is ready data, never unavailable
//   { state: 'unavailable', status }  the proxy/Nexus does not serve this route here (403, 404, 405,
//                                     501): not deployed yet, or the add-on is not granted. Hide the
//                                     feature; do not show an error and do not retry.
//   { state: 'pending', retryAfterSeconds }  only where the type says so (wallet routes: history is
//                                     still being fetched; holders: snapshot being computed).
//                                     Ask again after pendingRetryDelayMs(retryAfterSeconds).
// Anything else (network error, timeout, 400, 422, 5xx) is a real failure and REJECTS with the
// axios error, exactly as market-api.ts does.
// Note: a 404 is "unavailable" even where the engine itself means "not found" (an unknown poolId
// on getPool / getLpHolders): the two cannot be told apart through the proxy.

/** HTTP statuses read as "this route is not available here". */
export const MARKET_UNAVAILABLE_STATUSES: readonly number[] = [403, 404, 405, 501];

export type MarketReady<T> = { state: 'ready'; data: T };
export type MarketUnavailable = { state: 'unavailable'; status: number };
export type MarketPending = { state: 'pending'; retryAfterSeconds: number };
/** A read that is either data or "not available here". */
export type MarketReadResult<T> = MarketReady<T> | MarketUnavailable;
/** A read that can also be "not ready yet, ask again". */
export type MarketPendingReadResult<T> = MarketReady<T> | MarketUnavailable | MarketPending;

/** Retry hint for a holder snapshot still being computed (the engine sends Retry-After: 60). */
const HOLDERS_RETRY_SECONDS = 60;
/** Wallet routes read a wallet's whole history server-side (30 s statement timeout upstream). */
const WALLET_TIMEOUT_MS = 60000;

function unavailableOf(err: unknown): MarketUnavailable | null {
  if (!axios.isAxiosError(err) || !err.response) return null;
  const { status } = err.response;
  return MARKET_UNAVAILABLE_STATUSES.includes(status) ? { state: 'unavailable', status } : null;
}

/** One read under the contract above; also used by other gero-backend clients (token-news-api.ts). */
export async function readMarket<T>(request: () => Promise<AxiosResponse<T>>): Promise<MarketReadResult<T>> {
  try {
    const { data } = await request();
    return { state: 'ready', data };
  } catch (err) {
    const unavailable = unavailableOf(err);
    if (unavailable) return unavailable;
    throw err;
  }
}

async function readWallet<T>(request: () => Promise<AxiosResponse<unknown>>): Promise<MarketPendingReadResult<T>> {
  try {
    const { status, data } = await request();
    return toWalletAnalyticsResult<T>(status, data);
  } catch (err) {
    const unavailable = unavailableOf(err);
    if (unavailable) return unavailable;
    throw err;
  }
}

/**
 * Token and LP holders answer 503 + Retry-After while Nexus computes a whale token's snapshot.
 * gero-backend does not forward Retry-After, so the body's text is the signal; any other 503 is
 * a real failure.
 */
function holdersComputing(err: unknown): MarketPending | null {
  if (!axios.isAxiosError(err) || err.response?.status !== 503) return null;
  const header = Number(err.response.headers?.['retry-after']);
  const body: unknown = err.response.data;
  const text = body && typeof body === 'object' ? (body as { error?: unknown }).error : body;
  const computing = typeof text === 'string' && /being computed/i.test(text);
  if (!computing && !(Number.isFinite(header) && header > 0)) return null;
  return { state: 'pending', retryAfterSeconds: Number.isFinite(header) && header > 0 ? header : HOLDERS_RETRY_SECONDS };
}

async function readHolders<T>(request: () => Promise<AxiosResponse<T>>): Promise<MarketPendingReadResult<T>> {
  try {
    return await readMarket(request);
  } catch (err) {
    const pending = holdersComputing(err);
    if (pending) return pending;
    throw err;
  }
}

function pathSegment(id: string): string {
  // encodeURIComponent leaves dot segments intact, and URL parsers resolve them as directories.
  if (id === '.' || id === '..') throw new TypeError('Expected a market identifier');
  return encodeURIComponent(id);
}

/** Only the params the caller set: axios would drop undefined anyway, this keeps calls readable. */
function definedParams<T extends object>(params: T): Partial<T> {
  return Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined)) as Partial<T>;
}

// ── Shared ──────────────────────────────────────────────────────────────────────────────────────

/** Stats window. Server default '24h'. */
export type MarketWindow = '24h' | '7d' | '30d';

/** DEX names the engine knows (cardano-market-data Dex). Response fields stay `string`: new venues appear. */
export type DexName =
  | 'MINSWAP_V1' | 'MINSWAP_V2' | 'SUNDAESWAP_V1' | 'SUNDAESWAP_V3' | 'SUNDAESWAP_V4'
  | 'WINGRIDERS_V1' | 'WINGRIDERS_V2' | 'MUESLISWAP' | 'SPLASH' | 'VYFI' | 'GENIUS_YIELD'
  | 'TEDDY_SWAP' | 'CSWAP' | 'SATURN_SWAP' | 'SHADOWBOOK' | 'SNEKFUN';

// ── Order flow: GET /api/dex/flows ──────────────────────────────────────────────────────────────

/** Buy/sell ADA volume of the trades in one size band. */
export interface FlowBucket {
  /** '<1k' | '1k-10k' | '10k-100k' | '>=100k' (ADA per trade), smallest first. */
  bucket: string;
  buyVolumeAda: number;
  sellVolumeAda: number;
  netFlowAda: number;
  trades: number;
}

/** ADA flow into and out of one token (or, on `total`, of every token the filter keeps). All ADA, not lovelace. */
export interface AssetFlow {
  /** policy id + hex asset name; null on the total row. */
  assetId: string | null;
  /** ADA spent buying the token. */
  buyVolumeAda: number;
  /** ADA received selling it. */
  sellVolumeAda: number;
  /** buy - sell: positive when ADA went in. */
  netFlowAda: number;
  buys: number;
  sells: number;
  /** Distinct buying wallets (payment key hash); trades of unknown owner are not counted. */
  buyers: number;
  sellers: number;
  bySize: FlowBucket[];
}

export interface FlowReport {
  window: MarketWindow;
  /** Window start, epoch seconds, inclusive. */
  from: number;
  /** Window end, epoch seconds, exclusive. */
  to: number;
  sort: FlowSort;
  total: AssetFlow;
  tokens: AssetFlow[];
}

/** net: largest inflow first (default); outflow: largest outflow first; volume: buy + sell. */
export type FlowSort = 'net' | 'outflow' | 'volume';

export interface FlowQuery {
  window?: MarketWindow;
  /** Only this token (policy id + hex asset name). */
  assetId?: string;
  sort?: FlowSort;
  /** 1..200, server default 50. */
  limit?: number;
}

// ── Trades feed: GET /api/dex/swaps/recent ──────────────────────────────────────────────────────

/** The wallet behind a trade row (token trades feed only). Never a pool or venue script. */
export interface SwapTrader {
  stakeAddress: string | null;
  /** 28-byte hex payment credential. */
  paymentCredential: string | null;
  paymentCredentialType: 'KEY' | 'SCRIPT' | null;
  address: string | null;
  source: 'ORDER_PAYOUT_OUTPUT' | 'ORDER_DATUM_OWNER' | 'TRADE_ROW_OWNER' | null;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW' | null;
  /** AGGREGATOR_ROUTED, PAYOUT_TO_OTHER_WALLET, SCRIPT_WALLET, MULTI_TRADER_ROW, ARBITRAGE; [] when none. */
  flags: string[];
}

export type SwapStatus = 'SUCCESS' | 'PENDING' | 'LIMIT' | 'CANCELLED' | 'HEURISTIC';

/** One trades-feed row (cardano-market-data SwapHistory). Fields marked ? are left out of the JSON while null. */
export interface DexSwap {
  id: number | null;
  txHash: string;
  /** The token traded, policy id + hex asset name. */
  assetId: string;
  dex: string;
  type: 'BUY' | 'SELL';
  /** ADA per WHOLE token. */
  priceAda: number | null;
  /** ADA (not lovelace). */
  volumeAda: number | null;
  slot: number;
  /** Epoch SECONDS. */
  blockTime: number;
  /** null = direct/unknown, else 'DEXHUNTER', 'GERO', ... */
  aggregator: string | null;
  /** The tx touched 2+ pools. */
  splitSwap: boolean;
  status: SwapStatus;
  /** Maker's payment key hash (not always a key hash; use trader to link wallets). */
  ownerPkh: string | null;
  arbitrage: boolean;
  /** null on old rows = ADA_PAIR. */
  priceBasis: 'ADA_PAIR' | 'T2T_DERIVED' | null;
  /** TVL (ADA) of the pool the price came from; under 5,000 ADA the price is a dust pool's. */
  poolTvlAda?: number;
  poolId?: string;
  /** Token-to-token rows only; null otherwise. Amounts are raw integers as strings. */
  offerAssetId: string | null;
  requestAssetId: string | null;
  offerAmount: string | null;
  requestAmount: string | null;
  offerTicker: string | null;
  requestTicker: string | null;
  offerDecimals: number | null;
  requestDecimals: number | null;
  trader?: SwapTrader;
  recipient?: SwapTrader;
  attribution?: 'ATTRIBUTED' | 'PARTIAL' | 'UNATTRIBUTED';
  attributionReason?: string;
}

export interface RecentSwapsQuery {
  /** 1..500, server default 200. */
  limit?: number;
  dex?: DexName;
  /** Default: executed trades only (SUCCESS). PENDING lists resting orders. */
  status?: SwapStatus;
  /** Only rows of at least this many ADA, from the last 7 days (whale feed). Must be > 0. */
  minAda?: number;
}

// ── Token: top traders and holders ──────────────────────────────────────────────────────────────

export interface TopTrader {
  rank: number;
  /** Owner payment-credential hash. */
  ownerPkh: string;
  /** stake1… (preferred) or addr1…; null when only the pkh is known. */
  walletAddress: string | null;
  walletType: 'stake' | 'address' | null;
  tradeCount: number;
  buyCount: number;
  sellCount: number;
}

export interface TokenHolder {
  address: string;
  /** Decimals applied when the token's decimals are known, else raw. */
  balance: number;
  /** PERCENT (0..100) of total on-chain supply; absent when the supply is unknown. */
  pct?: number;
  /** Primary ADA Handle, '$name'; absent when none. */
  handle?: string;
}

// ── Pools ───────────────────────────────────────────────────────────────────────────────────────

/**
 * A liquidity pool as the engine serves it (cardano-market-data LiquidityPool). ADA is the empty
 * policy id and asset name. Reserves and lpTotalSupply are raw integers parsed as JS numbers:
 * above 2^53 (lpTotalSupply of pre-mint AMMs is ~9.2e18) they are NOT exact.
 */
export interface DexPool {
  poolId: string;
  dex: string;
  tokenAPolicyId: string;
  tokenAAssetName: string;
  tokenAReserve: number | null;
  tokenBPolicyId: string;
  tokenBAssetName: string;
  tokenBReserve: number | null;
  lpPolicyId: string | null;
  lpAssetName: string | null;
  lpTotalSupply: number | null;
  /** ADA per SMALLEST unit of tokenB (decimals not applied); 0 for token/token pools. */
  price: number | null;
  /** Null for token/token pools. */
  tvlAda: number | null;
  /** PERCENT, e.g. 0.3 = 0.3 %. */
  feePercent: number | null;
  /** Fee when tokenA is the input; null = feePercent. */
  feeAPercent: number | null;
  /** Fee when tokenB is the input; null = feePercent. */
  feeBPercent: number | null;
  /** SundaeSwap V4 curve state; null on every other pool. */
  sundaeSwapV4State: Record<string, unknown> | null;
  txHash: string | null;
  outputIndex: number | null;
  address: string | null;
  slot: number | null;
  blockNumber: number | null;
  /** Epoch seconds. */
  blockTime: number | null;
  /** ISO local date-time WITHOUT zone (server UTC), e.g. '2026-12-10T13:44:37'. */
  updatedAt: string | null;
  /** ADA per whole token, decimals applied. Filled only by the pools-by-token route: null on every call here. */
  displayPrice: number | null;
}

export interface PoolPairQuery {
  /** '' for ADA. */
  tokenAPolicyId: string;
  tokenAAssetName: string;
  tokenBPolicyId: string;
  tokenBAssetName: string;
}

/** One pool's figures for a window. ADA amounts in ADA. */
export interface PoolStats {
  poolId: string;
  dex: string;
  /** 'lovelace' for an ADA pool. */
  tokenA: string;
  /** policy id + hex asset name. */
  tokenB: string;
  /** TVL now; null for a token/token pool. */
  tvlAda: number | null;
  volumeAda: number;
  trades: number;
  /** Volume x the pool's fee: an estimate of what traders paid, before any protocol share. */
  feesAda: number;
  /** feesAda annualised as a PERCENT of tvlAda; null without a TVL. */
  feeAprPct: number | null;
}

export interface PoolStatsReport {
  window: MarketWindow;
  from: number;
  to: number;
  /** Pools with trades in the window, by volume. */
  pools: PoolStats[];
}

export interface PoolStatsQuery {
  window?: MarketWindow;
  dex?: DexName;
  /** Only pools of this token (policy id + hex asset name). */
  assetId?: string;
  /** 1..200, server default 50. */
  limit?: number;
}

export interface LpHolder {
  address: string;
  /** Decimals applied when the LP token's decimals are known, else raw. */
  balance: number;
  /** PERCENT (0..100) of the pool's outstanding LP supply; absent when unknown. */
  pct?: number;
  /** A contract-held position (farm, locker). */
  isScript: boolean;
  handle?: string;
}

// ── Protocols: GET /api/dex/protocols ───────────────────────────────────────────────────────────

/** One DEX's figures over a window, or the total (dex null). ADA amounts in ADA. */
export interface ProtocolStats {
  dex: string | null;
  /** ADA locked in its ADA-paired pools now. */
  tvlAda: number;
  /** Pools with a positive TVL now. */
  pools: number;
  volumeAda: number;
  /** volumeAda without trades flagged as arbitrage. */
  organicVolumeAda: number;
  trades: number;
  /** Same figures for the window of equal length just before. */
  previousVolumeAda: number;
  previousTrades: number;
}

export interface ProtocolStatsReport {
  window: MarketWindow;
  from: number;
  to: number;
  total: ProtocolStats;
  /** One row per DEX, by TVL then volume. */
  protocols: ProtocolStats[];
}

// ── Prices ──────────────────────────────────────────────────────────────────────────────────────

export interface RsiEntry {
  assetId: string;
  /** RSI(14), 0..100. */
  rsi: number;
}

export interface CurrencyRate {
  /** ADA/USD now. */
  adaUsd: number | null;
  /** ADA/USD PRICE 24 h / 7 d / 30 d ago (prices, not percent changes). */
  adaUsd24H: number | null;
  adaUsd7D: number | null;
  adaUsd30D: number | null;
  /** Units of the currency per 1 ADA, by code ('EUR', 'GBP', 'JPY', 'BTC'); unknown ones omitted. */
  rates: Record<string, number>;
}

// ── Orders: GET /api/dex/orders/owner/{pkh} ─────────────────────────────────────────────────────

export type DexOrderStatus = 'OPEN' | 'FILLED' | 'CANCELLED' | 'UNKNOWN';

/** A DEX order (cardano-market-data DexOrder). ADA is the empty policy id and asset name. */
export interface DexOrder {
  txHash: string;
  outputIndex: number;
  dex: string;
  /** Trade direction. */
  orderType: 'BUY' | 'SELL';
  status: DexOrderStatus;
  executionType: 'MARKET' | 'LIMIT' | 'STOP_LOSS' | 'OCO';
  offerPolicyId: string;
  offerAssetName: string;
  /** Raw integer (lovelace for ADA); not exact above 2^53. */
  offerAmount: number;
  requestPolicyId: string;
  requestAssetName: string;
  requestAmount: number;
  price: number | null;
  ownerPkh: string | null;
  destinationPaymentPkh: string | null;
  ownerAddress: string | null;
  ownerStakeAddress: string | null;
  contractAddress: string | null;
  slot: number;
  blockNumber: number;
  /** Epoch seconds. */
  blockTime: number;
  spentTxHash: string | null;
  spentSlot: number | null;
  spentBlockTime: number | null;
  aggregator: string | null;
  /** CANCELLED only: DEX (returned unfilled by the DEX) or OWNER; null = unknown. */
  closedBy: 'DEX' | 'OWNER' | null;
  /** OPEN on a venue that supports cancelling (the cancel itself still checks ownership). */
  cancellable: boolean;
}

export interface DexOrderPage {
  orders: DexOrder[];
  /** Zero-based. */
  page: number;
  size: number;
  totalElements: number;
  totalPages: number;
}

export interface OwnerOrdersQuery {
  status?: DexOrderStatus;
  /** Zero-based, server default 0. */
  page?: number;
  /** 1..100. */
  size?: number;
}

// ── Wallet trades: GET /api/wallet/{stake}/trades ───────────────────────────────────────────────

/**
 * One trade that settled in the wallet's own transaction. Amounts are STRINGS (raw integers and
 * plain decimals), never floating point.
 */
export interface WalletTrade {
  txHash: string;
  /** Epoch seconds. */
  blockTime: number;
  slot: number;
  /** BUY: the token came in; SELL: it left. */
  side: 'BUY' | 'SELL';
  /** policy id + hex asset name (pair TOKEN: the token bought). */
  unit: string;
  ticker: string | null;
  /** 0 when unknown: then tokenAmount and priceAda are per RAW unit. */
  decimals: number;
  tokenAmountRaw: string;
  tokenAmount: string;
  /** Lovelace paid (BUY) or received (SELL), fees included; pair TOKEN: the fees paid. */
  adaAmountLovelace: string;
  /** Effective ADA per whole token, fees included; null for pair TOKEN. */
  priceAda: string | null;
  /** The indexed swap's price, ADA per whole token. */
  marketPriceAda: string | null;
  status: 'EXECUTED';
  kind: 'ORDER_FILL' | 'DIRECT_SWAP' | 'LAUNCHPAD';
  /** DEX names or 'SOLADA'; empty only when enrichment was degraded. */
  venues: string[];
  aggregator: string | null;
  orderTxHash: string | null;
  orderOutputIndex: number | null;
  orderBlockTime: number | null;
  pair: 'ADA' | 'TOKEN';
  /** Pair TOKEN only (absent otherwise). */
  soldUnit?: string;
  soldTicker?: string;
  soldDecimals?: number;
  soldAmountRaw?: string;
  soldAmount?: string;
  /** Relayed launchpad trades only (absent otherwise). */
  placementTxHashes?: string[];
}

export interface WalletTradesCoverage {
  ruleVersion: number;
  includes: string[];
  /** note is shown verbatim; venues absent when none. */
  excludes: { code: string; note: string; venues?: string[] }[];
  /** Some ticker/decimals/price/venue fields may be null or empty. */
  enrichmentDegraded: boolean;
}

export interface WalletTradesPage {
  stakeAddress: string;
  /** Epoch seconds. */
  computedAt: number;
  /** Start of the indexer's own history, epoch seconds. */
  indexedFrom: number;
  items: WalletTrade[];
  /** Pass as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
  coverage: WalletTradesCoverage;
  /**
   * WINDOWED (very large wallets): a page can hold fewer rows than limit, even none, and still
   * carry nextCursor; keep paging until nextCursor is null.
   */
  scan: { mode: 'FULL' | 'WINDOWED'; partial: boolean; scannedTo: number | null };
}

export interface WalletTradesQuery {
  /** 1..500. */
  limit?: number;
  /** nextCursor of the previous page. */
  cursor?: string;
  /** desc (default, newest first) or asc. */
  order?: 'desc' | 'asc';
  /** Epoch seconds, inclusive. */
  from?: number;
  to?: number;
  /** policy id + hex asset name. */
  unit?: string;
  /** A DEX name or 'SOLADA'. */
  venue?: string;
  side?: 'BUY' | 'SELL';
  /** Server default true. */
  includeTokenToToken?: boolean;
}

// ── Loss harvest: GET /api/wallet/{stake}/loss-harvest ──────────────────────────────────────────

/** A bought quantity not yet matched to a sale. */
export interface OpenLot {
  /** Display units. */
  quantity: number;
  costPerUnitAda: number;
  /** Buy's block time, epoch seconds; absent under AVERAGE (one pooled position). */
  acquiredAt?: number;
}

export interface LossHarvestToken {
  unit: string;
  displayName: string;
  /** Display units. */
  heldQuantity: number;
  currentPriceAda: number;
  /** Held quantity bought above today's price. */
  quantityAtLoss: number;
  costOfQuantityAtLossAda: number;
  /** Zero or negative. */
  unrealizedLossAda: number;
  /** Realized P&L a sale of quantityAtLoss now would book under the method. */
  realizedIfSoldAda: number;
  lotsAtLoss: OpenLot[];
}

/** A preview, not tax advice: no wash-sale or similar rule is applied. */
export interface LossHarvestReport {
  stakeAddress: string;
  costBasisMethod: CostBasisMethod;
  totalUnrealizedLossAda: number;
  totalRealizedIfSoldAda: number;
  /** Biggest loss first. */
  tokens: LossHarvestToken[];
}

// ── Token metadata: GET /api/market/tokens/{assetId}/metadata ───────────────────────────────────

/**
 * Social and project links of a token (cardano-market-data MarketController#getTokenMetadata).
 * Every value is whatever the source list holds, written by the token's issuer: UNTRUSTED, never
 * bind one to an href without checking it. Keys are left out while unknown.
 */
export interface TokenSocialLinks {
  website?: string;
  twitter?: string;
  discord?: string;
  telegram?: string;
  coinMarketCap?: string;
  coinGecko?: string;
}

/**
 * One token's metadata. Sources: name, ticker, decimals, description and url from the Cardano
 * token registry (CIP-26: submitted by whoever holds the policy key; the registry checks the
 * signature and format, not the text or the link). project, categories, verified and socialLinks
 * from the Minswap token list (minswap-tokens, merged by Minswap after review); null when the token
 * is not on it. All text is issuer-written.
 */
export interface TokenMetadataProfile {
  assetId: string;
  policyId: string;
  assetName: string;
  fingerprint: string | null;
  name: string | null;
  ticker: string | null;
  decimals: number | null;
  description: string | null;
  /** The registry's `url`. */
  url: string | null;
  /** Logo as a URL or a data URL. */
  imageUrl: string | null;
  project: string | null;
  /** Comma-joined category names. */
  categories: string | null;
  /** The Minswap token list's own `verified` flag; null when not listed. */
  verified: boolean | null;
  socialLinks?: TokenSocialLinks;
}

// ── API Methods ─────────────────────────────────────────────────────────────────────────────────

const http = marketAxiosInstance;

export default {

  // ── Token and market ──────────────────────────────────────────────────────────────────────────

  /** GET /api/dex/flows: order flow per token and in total. */
  async getFlows(query: FlowQuery = {}): Promise<MarketReadResult<FlowReport>> {
    return readMarket(() => http.get<FlowReport>('/api/dex/flows', { params: definedParams(query) }));
  },

  /** GET /api/dex/swaps/recent: newest trades across tokens (or resting orders with status PENDING). */
  async getRecentSwaps(query: RecentSwapsQuery = {}): Promise<MarketReadResult<DexSwap[]>> {
    return readMarket(() => http.get<DexSwap[]>('/api/dex/swaps/recent', { params: definedParams(query) }));
  },

  /** GET /api/dex/tokens/{policyId}/{assetName}/top-traders: most active wallets, by trade count. */
  async getTopTraders(policyId: string, assetName: string, limit?: number): Promise<MarketReadResult<TopTrader[]>> {
    return readMarket(() => http.get<TopTrader[]>(`/api/dex/tokens/${pathSegment(policyId)}/${pathSegment(assetName)}/top-traders`,
      { params: definedParams({ limit }) }));
  },

  /** GET /api/dex/tokens/{policyId}/{assetName}/holders: top holders. Pending while Nexus computes the snapshot. */
  async getTokenHolders(policyId: string, assetName: string, limit?: number): Promise<MarketPendingReadResult<TokenHolder[]>> {
    return readHolders(() => http.get<TokenHolder[]>(`/api/dex/tokens/${pathSegment(policyId)}/${pathSegment(assetName)}/holders`,
      { params: definedParams({ limit }) }));
  },

  /** GET /api/dex/pools: EVERY tracked pool (about 1,600 rows, 1.5 MB). Prefer a filtered call. */
  async getAllPools(): Promise<MarketReadResult<DexPool[]>> {
    return readMarket(() => http.get<DexPool[]>('/api/dex/pools', { timeout: 30000 }));
  },

  /** GET /api/dex/pools/{poolId}. An unknown pool is 'unavailable' (404). */
  async getPool(poolId: string): Promise<MarketReadResult<DexPool>> {
    return readMarket(() => http.get<DexPool>(`/api/dex/pools/${pathSegment(poolId)}`));
  },

  /** GET /api/dex/pools/pair: pools of one token pair (ADA = empty policy id and name). */
  async getPoolsByPair(pair: PoolPairQuery): Promise<MarketReadResult<DexPool[]>> {
    return readMarket(() => http.get<DexPool[]>('/api/dex/pools/pair', { params: { ...pair } }));
  },

  /** GET /api/dex/pools/stats: per-pool volume, trades, fees and fee APR. */
  async getPoolStats(query: PoolStatsQuery = {}): Promise<MarketReadResult<PoolStatsReport>> {
    return readMarket(() => http.get<PoolStatsReport>('/api/dex/pools/stats', { params: definedParams(query) }));
  },

  /**
   * GET /api/dex/pools/{poolId}/lp-holders. 'unavailable' (404) also for an unknown pool or one
   * without an LP token; pending while Nexus computes the snapshot.
   */
  async getLpHolders(poolId: string, limit?: number): Promise<MarketPendingReadResult<LpHolder[]>> {
    return readHolders(() => http.get<LpHolder[]>(`/api/dex/pools/${pathSegment(poolId)}/lp-holders`,
      { params: definedParams({ limit }) }));
  },

  /** GET /api/dex/protocols: per-DEX TVL, volume, organic volume, trades, previous window. */
  async getProtocolStats(window?: MarketWindow): Promise<MarketReadResult<ProtocolStatsReport>> {
    return readMarket(() => http.get<ProtocolStatsReport>('/api/dex/protocols', { params: definedParams({ window }) }));
  },

  /** GET /api/prices/rsi: RSI(14) of every token, highest first. resolution '1h' (default) or '1D'. */
  async getRsi(resolution?: '1h' | '1D'): Promise<MarketReadResult<RsiEntry[]>> {
    return readMarket(() => http.get<RsiEntry[]>('/api/prices/rsi', { params: definedParams({ resolution }) }));
  },

  /**
   * GET /api/market/tokens/{assetId}/metadata: registry and token-list metadata of one token.
   * The engine answers 404 for a token it has no metadata for, so here 'unavailable' with status
   * 404 means "nothing for THIS token", and only 403/405/501 mean the route is not served.
   */
  async getTokenMetadata(assetId: string): Promise<MarketReadResult<TokenMetadataProfile>> {
    return readMarket(() => http.get<TokenMetadataProfile>(`/api/market/tokens/${pathSegment(assetId)}/metadata`));
  },

  /**
   * GET /api/market/prices/{assetId}: the token's own price row, which carries circulating supply,
   * FDV, holders and firstSeen that the bulk list leaves out. 404 = no price row for this token.
   */
  async getTokenPriceRow(assetId: string): Promise<MarketReadResult<TokenPriceResponse>> {
    return readMarket(() => http.get<TokenPriceResponse>(`/api/market/prices/${pathSegment(assetId)}`));
  },

  /** GET /api/prices/currency-rate: ADA/USD now and 24 h / 7 d / 30 d ago, plus other currencies. */
  async getCurrencyRate(): Promise<MarketReadResult<CurrencyRate>> {
    return readMarket(() => http.get<CurrencyRate>('/api/prices/currency-rate'));
  },

  // ── The wallet user's own data ────────────────────────────────────────────────────────────────

  /** GET /api/dex/orders/owner/{pkh}: the owner's DEX orders, newest first. */
  async getOwnerOrders(paymentKeyHash: string, query: OwnerOrdersQuery = {}): Promise<MarketReadResult<DexOrderPage>> {
    return readMarket(() => http.get<DexOrderPage>(`/api/dex/orders/owner/${pathSegment(paymentKeyHash)}`,
      { params: definedParams(query) }));
  },

  /** GET /api/wallet/{stake}/trades: one cursor page of the wallet's executed trades. */
  async getWalletTrades(stakeAddress: string, query: WalletTradesQuery = {}): Promise<MarketPendingReadResult<WalletTradesPage>> {
    return readWallet(() => http.get(`/api/wallet/${pathSegment(stakeAddress)}/trades`,
      { params: definedParams(query), timeout: WALLET_TIMEOUT_MS }));
  },

  /** GET /api/wallet/{stake}/loss-harvest: held lots below cost. Server default method AVERAGE. */
  async getWalletLossHarvest(stakeAddress: string, method?: CostBasisMethod): Promise<MarketPendingReadResult<LossHarvestReport>> {
    return readWallet(() => http.get(`/api/wallet/${pathSegment(stakeAddress)}/loss-harvest`,
      { params: definedParams({ method }), timeout: WALLET_TIMEOUT_MS }));
  },

  /**
   * POST /api/wallet/pnl: one P&L over several stake keys (1..50); transfers between them net
   * out. Pending until every listed wallet's history is fetched.
   */
  async getMultiWalletPnl(stakeAddresses: string[], method?: CostBasisMethod): Promise<MarketPendingReadResult<WalletPnlSummary>> {
    return readWallet(() => http.post('/api/wallet/pnl', { stakeAddresses },
      { params: definedParams({ method }), timeout: WALLET_TIMEOUT_MS }));
  },
};
