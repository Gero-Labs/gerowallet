import { describe, it, expect, vi, afterEach } from 'vitest';
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import marketApi, { marketAxiosInstance } from './market-api';
import terminalApi, {
  type CurrencyRate,
  type DexOrderPage,
  type DexSwap,
  type FlowReport,
  type PoolStatsReport,
  type ProtocolStatsReport,
  type TokenHolder,
  type WalletTradesPage,
} from './market-terminal-api';

// Payloads below are trimmed copies of real answers of the public engine
// (market.gerowallet.io/api/v1/..., 2026-12-10), token SNEK where a token is needed. Wallet rows
// are synthetic: wallet routes were never called against the engine.
const SNEK_POLICY = '279c909f348e533da5808898f87f9a14bb2c3dfbbacccd631d927a3f';
const SNEK_NAME = '534e454b';
const STAKE = 'stake1u83ax56dkxw2zsc7320hqmpszys6z66scvsmmv9837yqxzsqdqs0s';

const FLOWS: FlowReport = {
  window: '24h', from: 1796825381, to: 1796911781, sort: 'net',
  total: {
    assetId: null, buyVolumeAda: 2249826.627185, sellVolumeAda: 2115089.058495, netFlowAda: 134737.56869,
    buys: 1131, sells: 1025, buyers: 270, sellers: 214,
    bySize: [{ bucket: '<1k', buyVolumeAda: 176422.29629, sellVolumeAda: 162801.661056, netFlowAda: 13620.635234, trades: 981 }],
  },
  tokens: [],
};

const SWAP: DexSwap = {
  id: 4300892, txHash: '2c615b352b82b0c05415a93c4948f525ed2de1c6e19708a1ec12346a26bc11e4',
  assetId: 'b7c5cd554f3e83c8aa0900a0c9053284a5348244d23d0406c28eaf4d50414c4d0a', dex: 'MINSWAP_V2', type: 'SELL',
  priceAda: 0.00027920264794146, volumeAda: 895.19349, slot: 205345488, blockTime: 1796911779, aggregator: null,
  splitSwap: false, status: 'SUCCESS', ownerPkh: '3f23b62cb7c037c18c9b0017f8c36846e79edbb25d31acdbd8317588',
  arbitrage: false, priceBasis: 'ADA_PAIR',
  poolId: 'minswap_v2_affbf013002dc54470405e4029e8baca9864d8848a313fa03c06643a8db416b6',
  offerAssetId: null, requestAssetId: null, offerAmount: null, requestAmount: null, offerTicker: null,
  requestTicker: null, offerDecimals: null, requestDecimals: null,
};

const POOL_STATS: PoolStatsReport = {
  window: '24h', from: 1796825387, to: 1796911787,
  pools: [{
    poolId: 'minswap_v2_e74c52975908a612d5ce68327040d449aae99f8b463bb6de046a1b23c5713169', dex: 'MINSWAP_V2',
    tokenA: 'lovelace', tokenB: '0691b2fecca1ac4f53cb6dfb00b7013e561d1f34403b957cbb5af1fa4e49474854',
    tvlAda: 11018668.347838, volumeAda: 1306785.220092, trades: 218, feesAda: 3920.355660276, feeAprPct: 12.9864,
  }],
};

const PROTOCOLS: ProtocolStatsReport = {
  window: '24h', from: 1796825387, to: 1796911787,
  total: { dex: null, tvlAda: 86837944.038634, pools: 1087, volumeAda: 4790687.112621, organicVolumeAda: 4779349.36789, trades: 2499, previousVolumeAda: 4228920.7648775, previousTrades: 2506 },
  protocols: [{ dex: 'MINSWAP_V2', tvlAda: 55496113.773816, pools: 186, volumeAda: 3555804.1184045, organicVolumeAda: 3544590.9478465, trades: 1485, previousVolumeAda: 3001639.282959, previousTrades: 1453 }],
};

const RATE: CurrencyRate = {
  adaUsd: 0.129337, adaUsd24H: 0.1301, adaUsd7D: 0.14, adaUsd30D: 0.1766,
  rates: { EUR: 0.119328, GBP: 0.099493, JPY: 20.86, BTC: 0.00000269 },
};

const HOLDERS: TokenHolder[] = [
  { address: 'addr1_synthetic_a', balance: 2757805454, pct: 3.5948 },
  { address: 'addr1_synthetic_b', balance: 1649394579, pct: 2.15, handle: '$synthetic' },
];

const ORDER_PAGE: DexOrderPage = {
  orders: [{
    txHash: '8a9f9e6da662db1646d24375f119bc8df9d669c9817a1c80523006fedc5956e4', outputIndex: 0, dex: 'VYFI',
    orderType: 'BUY', status: 'CANCELLED', executionType: 'MARKET', offerPolicyId: '', offerAssetName: '',
    offerAmount: 69000000, requestPolicyId: SNEK_POLICY, requestAssetName: SNEK_NAME, requestAmount: 24666,
    price: 0.002797372901970324, ownerPkh: '00'.repeat(28), destinationPaymentPkh: null, ownerAddress: null,
    ownerStakeAddress: null, contractAddress: 'addr1wykq7svdj3ys97tyyn9uv55r5x9azmef8p4yjy4a50v0r7qmspxts',
    slot: 205296884, blockNumber: 14308779, blockTime: 1796863175,
    spentTxHash: 'f9b9d1d0e09e7d4194a4e93b02b1dff437856894de64a2435f204eb3ea60faf7', spentSlot: 205296929,
    spentBlockTime: 1796863220, aggregator: null, closedBy: 'OWNER', cancellable: false,
  }],
  page: 0, size: 2, totalElements: 11690, totalPages: 5845,
};

const TRADES_PAGE: WalletTradesPage = {
  stakeAddress: STAKE, computedAt: 1796900000, indexedFrom: 1700000000, nextCursor: 'c1',
  items: [{
    txHash: 'aa'.repeat(32), blockTime: 1796890000, slot: 205320000, side: 'BUY', unit: SNEK_POLICY + SNEK_NAME,
    ticker: 'SNEK', decimals: 0, tokenAmountRaw: '1000', tokenAmount: '1000', adaAmountLovelace: '2900000',
    priceAda: '0.0029', marketPriceAda: '0.0028', status: 'EXECUTED', kind: 'ORDER_FILL', venues: ['MINSWAP_V2'],
    aggregator: null, orderTxHash: 'bb'.repeat(32), orderOutputIndex: 0, orderBlockTime: 1796889900, pair: 'ADA',
  }],
  coverage: { ruleVersion: 5, includes: ['ORDER_FILL'], excludes: [{ code: 'MULTI_TOKEN_TX', note: 'n' }], enrichmentDegraded: false },
  scan: { mode: 'FULL', partial: false, scannedTo: null },
};

const PENDING = { status: 'PENDING', reason: 'BACKFILL', wallets: [{ stakeAddress: STAKE, backfill: 'IN_PROGRESS' }], retryAfterSeconds: 45, message: 'm' };

function getOk(data: unknown, status = 200) {
  return vi.spyOn(marketAxiosInstance, 'get').mockResolvedValue({ status, data } as never);
}

function httpError(status: number, data: unknown = {}, headers: Record<string, string> = {}): AxiosError {
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, {}, {
    status, statusText: '', data, headers, config,
  });
}

function getFails(err: unknown) {
  return vi.spyOn(marketAxiosInstance, 'get').mockRejectedValue(err);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('market-terminal-api: paths, params and payloads', () => {
  it('encodes each market identifier as one path segment', async () => {
    const get = getOk([]);
    await terminalApi.getTopTraders(SNEK_POLICY, 'ADA/USD #1');
    await terminalApi.getLpHolders('pool+v2');
    await terminalApi.getTokenMetadata('100%');
    expect(get.mock.calls.map(([path]) => path)).toEqual([
      `/api/dex/tokens/${SNEK_POLICY}/ADA%2FUSD%20%231/top-traders`,
      '/api/dex/pools/pool%2Bv2/lp-holders',
      '/api/market/tokens/100%25/metadata',
    ]);
  });

  it('rejects a relative path marker in place of an identifier', async () => {
    const get = getOk([]);
    await expect(terminalApi.getPool('..')).rejects.toThrow(TypeError);
    expect(get).not.toHaveBeenCalled();
  });

  it('getFlows sends window, assetId, sort and limit, and returns the report', async () => {
    const get = getOk(FLOWS);
    const result = await terminalApi.getFlows({ window: '7d', assetId: SNEK_POLICY + SNEK_NAME, sort: 'volume', limit: 10 });
    expect(get).toHaveBeenCalledWith('/api/dex/flows', { params: { window: '7d', assetId: SNEK_POLICY + SNEK_NAME, sort: 'volume', limit: 10 } });
    expect(result).toEqual({ state: 'ready', data: FLOWS });
  });

  it('getFlows without a query sends no params at all', async () => {
    const get = getOk(FLOWS);
    await terminalApi.getFlows();
    expect(get).toHaveBeenCalledWith('/api/dex/flows', { params: {} });
  });

  it('getRecentSwaps sends limit, dex, status and minAda', async () => {
    const get = getOk([SWAP]);
    const result = await terminalApi.getRecentSwaps({ limit: 3, dex: 'MINSWAP_V2', status: 'PENDING', minAda: 50000 });
    expect(get).toHaveBeenCalledWith('/api/dex/swaps/recent', { params: { limit: 3, dex: 'MINSWAP_V2', status: 'PENDING', minAda: 50000 } });
    expect(result.state === 'ready' && result.data[0].blockTime).toBe(1796911779);
  });

  it('getTopTraders and getTokenHolders hit the token paths with limit', async () => {
    const get = getOk([]);
    await terminalApi.getTopTraders(SNEK_POLICY, SNEK_NAME, 5);
    await terminalApi.getTokenHolders(SNEK_POLICY, SNEK_NAME, 7);
    expect(get).toHaveBeenNthCalledWith(1, `/api/dex/tokens/${SNEK_POLICY}/${SNEK_NAME}/top-traders`, { params: { limit: 5 } });
    expect(get).toHaveBeenNthCalledWith(2, `/api/dex/tokens/${SNEK_POLICY}/${SNEK_NAME}/holders`, { params: { limit: 7 } });
  });

  it('pool reads hit their paths', async () => {
    const get = getOk([]);
    await terminalApi.getAllPools();
    await terminalApi.getPool('minswap_v2_x');
    await terminalApi.getPoolsByPair({ tokenAPolicyId: '', tokenAAssetName: '', tokenBPolicyId: SNEK_POLICY, tokenBAssetName: SNEK_NAME });
    await terminalApi.getPoolStats({ window: '30d', dex: 'SPLASH', limit: 2 });
    await terminalApi.getLpHolders('minswap_v2_x', 3);
    expect(get.mock.calls).toEqual([
      ['/api/dex/pools', { timeout: 30000 }],
      ['/api/dex/pools/minswap_v2_x'],
      ['/api/dex/pools/pair', { params: { tokenAPolicyId: '', tokenAAssetName: '', tokenBPolicyId: SNEK_POLICY, tokenBAssetName: SNEK_NAME } }],
      ['/api/dex/pools/stats', { params: { window: '30d', dex: 'SPLASH', limit: 2 } }],
      ['/api/dex/pools/minswap_v2_x/lp-holders', { params: { limit: 3 } }],
    ]);
  });

  it('getPoolStats, getProtocolStats, getRsi and getCurrencyRate return the engine payloads', async () => {
    getOk(POOL_STATS);
    await expect(terminalApi.getPoolStats()).resolves.toEqual({ state: 'ready', data: POOL_STATS });
    vi.restoreAllMocks();

    const get = getOk(PROTOCOLS);
    await expect(terminalApi.getProtocolStats('7d')).resolves.toEqual({ state: 'ready', data: PROTOCOLS });
    expect(get).toHaveBeenCalledWith('/api/dex/protocols', { params: { window: '7d' } });
    vi.restoreAllMocks();

    const rsi = getOk([{ assetId: SNEK_POLICY + SNEK_NAME, rsi: 97.92 }]);
    await expect(terminalApi.getRsi('1D')).resolves.toEqual({ state: 'ready', data: [{ assetId: SNEK_POLICY + SNEK_NAME, rsi: 97.92 }] });
    expect(rsi).toHaveBeenCalledWith('/api/prices/rsi', { params: { resolution: '1D' } });
    vi.restoreAllMocks();

    const rate = getOk(RATE);
    await expect(terminalApi.getCurrencyRate()).resolves.toEqual({ state: 'ready', data: RATE });
    expect(rate).toHaveBeenCalledWith('/api/prices/currency-rate');
  });

  it('getOwnerOrders sends status, page and size', async () => {
    const get = getOk(ORDER_PAGE);
    const result = await terminalApi.getOwnerOrders('ab'.repeat(28), { status: 'OPEN', page: 1, size: 20 });
    expect(get).toHaveBeenCalledWith(`/api/dex/orders/owner/${'ab'.repeat(28)}`, { params: { status: 'OPEN', page: 1, size: 20 } });
    expect(result).toEqual({ state: 'ready', data: ORDER_PAGE });
  });

  it('getWalletTrades sends the cursor query with the wallet timeout', async () => {
    const get = getOk(TRADES_PAGE);
    const result = await terminalApi.getWalletTrades(STAKE, { limit: 50, cursor: 'c0', side: 'SELL', includeTokenToToken: false });
    expect(get).toHaveBeenCalledWith(`/api/wallet/${STAKE}/trades`, { params: { limit: 50, cursor: 'c0', side: 'SELL', includeTokenToToken: false }, timeout: 60000 });
    expect(result).toEqual({ state: 'ready', data: TRADES_PAGE });
  });

  it('getWalletLossHarvest sends method only when given', async () => {
    const get = getOk({ stakeAddress: STAKE, costBasisMethod: 'AVERAGE', totalUnrealizedLossAda: 0, totalRealizedIfSoldAda: 0, tokens: [] });
    await terminalApi.getWalletLossHarvest(STAKE, 'HIFO');
    await terminalApi.getWalletLossHarvest(STAKE);
    expect(get).toHaveBeenNthCalledWith(1, `/api/wallet/${STAKE}/loss-harvest`, { params: { method: 'HIFO' }, timeout: 60000 });
    expect(get).toHaveBeenNthCalledWith(2, `/api/wallet/${STAKE}/loss-harvest`, { params: {}, timeout: 60000 });
  });

  it('getMultiWalletPnl POSTs the stake keys with the method', async () => {
    const summary = { stakeAddress: null, stakeAddresses: [STAKE, STAKE], totalPnlAda: 1, totalRealizedPnlAda: 0, totalUnrealizedPnlAda: 1, tokens: [], costBasisMethod: 'FIFO' };
    const post = vi.spyOn(marketAxiosInstance, 'post').mockResolvedValue({ status: 200, data: summary } as never);
    await expect(terminalApi.getMultiWalletPnl([STAKE, STAKE], 'FIFO')).resolves.toEqual({ state: 'ready', data: summary });
    expect(post).toHaveBeenCalledWith('/api/wallet/pnl', { stakeAddresses: [STAKE, STAKE] }, { params: { method: 'FIFO' }, timeout: 60000 });
  });
});

describe('market-terminal-api: unavailable vs error vs empty', () => {
  it.each([403, 404, 405, 501])('a %i is unavailable, not an error', async (status) => {
    getFails(httpError(status));
    await expect(terminalApi.getFlows()).resolves.toEqual({ state: 'unavailable', status });
  });

  it('a 404 on a wallet route is unavailable too', async () => {
    getFails(httpError(404));
    await expect(terminalApi.getWalletTrades(STAKE)).resolves.toEqual({ state: 'unavailable', status: 404 });
  });

  it('a 404 on the multi-wallet POST is unavailable', async () => {
    vi.spyOn(marketAxiosInstance, 'post').mockRejectedValue(httpError(404));
    await expect(terminalApi.getMultiWalletPnl([STAKE])).resolves.toEqual({ state: 'unavailable', status: 404 });
  });

  it.each([400, 422, 500, 502, 503])('a %i is a real failure and rejects', async (status) => {
    const err = httpError(status, { errorCode: 'X', message: 'm' });
    getFails(err);
    await expect(terminalApi.getRecentSwaps()).rejects.toBe(err);
  });

  it('a network error (no response) rejects', async () => {
    const err = new AxiosError('Network Error', 'ERR_NETWORK');
    getFails(err);
    await expect(terminalApi.getProtocolStats()).rejects.toBe(err);
  });

  it('an empty answer is ready data, not unavailable', async () => {
    getOk([]);
    await expect(terminalApi.getRecentSwaps({ status: 'PENDING' })).resolves.toEqual({ state: 'ready', data: [] });
  });

  it('a 202 PENDING wallet answer is pending with the body hint', async () => {
    getOk(PENDING, 202);
    await expect(terminalApi.getWalletTrades(STAKE)).resolves.toEqual({ state: 'pending', retryAfterSeconds: 45 });
  });

  it('holders: a 503 while the snapshot is computed is pending (60 s without a header)', async () => {
    getFails(httpError(503, { error: 'Holders are being computed in the background - retry shortly' }));
    await expect(terminalApi.getTokenHolders(SNEK_POLICY, SNEK_NAME)).resolves.toEqual({ state: 'pending', retryAfterSeconds: 60 });
  });

  it('holders: a 503 with Retry-After uses the header', async () => {
    getFails(httpError(503, '', { 'retry-after': '20' }));
    await expect(terminalApi.getLpHolders('p')).resolves.toEqual({ state: 'pending', retryAfterSeconds: 20 });
  });

  it('holders: any other 503 rejects', async () => {
    const err = httpError(503, { errorCode: 'UPSTREAM', message: 'Nexus unavailable' });
    getFails(err);
    await expect(terminalApi.getTokenHolders(SNEK_POLICY, SNEK_NAME)).rejects.toBe(err);
  });

  it('holders: a 404 is unavailable and a 200 is ready', async () => {
    getFails(httpError(404));
    await expect(terminalApi.getLpHolders('p')).resolves.toEqual({ state: 'unavailable', status: 404 });
    vi.restoreAllMocks();
    getOk(HOLDERS);
    await expect(terminalApi.getTokenHolders(SNEK_POLICY, SNEK_NAME)).resolves.toEqual({ state: 'ready', data: HOLDERS });
  });
});

describe('market-api: new optional arguments keep the old calls unchanged', () => {
  it('getCandles adds quoteAssetId only when given', async () => {
    const get = getOk([]);
    await marketApi.getCandles('u', '1h', '1', '2', 'ada');
    await marketApi.getCandles('u', '1h', '1', '2', 'ada', SNEK_POLICY + SNEK_NAME);
    expect(get).toHaveBeenNthCalledWith(1, '/api/prices/historical/candles', { params: { assetId: 'u', resolution: '1h', from: '1', to: '2', currency: 'ada' } });
    expect(get).toHaveBeenNthCalledWith(2, '/api/prices/historical/candles', { params: { assetId: 'u', resolution: '1h', from: '1', to: '2', currency: 'ada', quoteAssetId: SNEK_POLICY + SNEK_NAME } });
  });

  it('getOrderBook adds showCrossed / showOutliers only when given', async () => {
    const get = getOk({ bids: [], asks: [] });
    await marketApi.getOrderBook('p', 20);
    await marketApi.getOrderBook('p', 5, { showCrossed: true, showOutliers: false });
    expect(get).toHaveBeenNthCalledWith(1, '/api/dex/orderbook/p', { params: { levels: 20 } });
    expect(get).toHaveBeenNthCalledWith(2, '/api/dex/orderbook/p', { params: { levels: 5, showCrossed: true, showOutliers: false } });
  });

  it('getWalletPnl adds method only when given', async () => {
    const get = getOk({ tokens: [] });
    await marketApi.getWalletPnl(STAKE);
    await marketApi.getWalletPnl(STAKE, 'LIFO');
    expect(get).toHaveBeenNthCalledWith(1, `/api/wallet/${STAKE}/pnl`, { timeout: 60000 });
    expect(get).toHaveBeenNthCalledWith(2, `/api/wallet/${STAKE}/pnl`, { timeout: 60000, params: { method: 'LIFO' } });
  });

  it('existing functions still reject on a 404 (unchanged behaviour)', async () => {
    const err = httpError(404);
    getFails(err);
    await expect(marketApi.getOrderBook('p')).rejects.toBe(err);
  });
});
