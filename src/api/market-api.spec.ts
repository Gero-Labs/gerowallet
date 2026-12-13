import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';

describe('market-api axios instance', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_NEXUS_URL', 'https://nexus.example.test');
    vi.resetModules();
  });

  it('uses VITE_NEXUS_URL as baseURL', async () => {
    const mod = await import('./market-api');
    expect(mod.marketAxiosInstance.defaults.baseURL).toBe('https://nexus.example.test');
  });

  it('attaches no client-side auth interceptor (auth handled by the backend proxy)', async () => {
    const mod = await import('./market-api');
    const handlers = (mod.marketAxiosInstance.interceptors.request as unknown as { handlers: unknown[] }).handlers;
    expect(handlers.length).toBe(0);
  });
});

describe('market-api launchpad feeds (read from the market host, not the Nexus proxy)', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_MARKET_API_URL', '');
    vi.resetModules();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const stubGet = (rows: unknown[] = []) => vi.spyOn(axios, 'get').mockResolvedValue({ data: rows });

  it('getSnekFunTokens hits /api/v1/market/snekfun on market.gerowallet.io', async () => {
    const get = stubGet([{ assetId: 'a', source: 'SNEKFUN' }]);
    const { default: api } = await import('./market-api');
    await expect(api.getSnekFunTokens()).resolves.toEqual([{ assetId: 'a', source: 'SNEKFUN' }]);
    expect(get).toHaveBeenCalledWith('https://market.gerowallet.io/api/v1/market/snekfun', { timeout: 15000 });
  });

  it('getSoladaTokens hits /api/v1/market/solada on market.gerowallet.io, without a limit by default', async () => {
    const get = stubGet([{ assetId: 'b', source: 'SOLADA', dex: 'SOLADA' }]);
    const { default: api } = await import('./market-api');
    await expect(api.getSoladaTokens()).resolves.toEqual([{ assetId: 'b', source: 'SOLADA', dex: 'SOLADA' }]);
    expect(get).toHaveBeenCalledWith('https://market.gerowallet.io/api/v1/market/solada', { params: undefined, timeout: 15000 });
  });

  it('getSoladaTokens passes limit through, including 0 (= all)', async () => {
    const get = stubGet();
    const { default: api } = await import('./market-api');
    await api.getSoladaTokens(50);
    await api.getSoladaTokens(0);
    expect(get).toHaveBeenNthCalledWith(1, 'https://market.gerowallet.io/api/v1/market/solada', { params: { limit: 50 }, timeout: 15000 });
    expect(get).toHaveBeenNthCalledWith(2, 'https://market.gerowallet.io/api/v1/market/solada', { params: { limit: 0 }, timeout: 15000 });
  });

  it('honours VITE_MARKET_API_URL for both feeds', async () => {
    vi.stubEnv('VITE_MARKET_API_URL', 'https://market.example.test');
    const get = stubGet();
    const { default: api } = await import('./market-api');
    await api.getSnekFunTokens();
    await api.getSoladaTokens();
    expect(get.mock.calls.map(c => c[0])).toEqual([
      'https://market.example.test/api/v1/market/snekfun',
      'https://market.example.test/api/v1/market/solada',
    ]);
  });
});

describe('market-api: a read the proxy refused with 429', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_NEXUS_URL', 'https://nexus.example.test');
    vi.resetModules();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  function refusal(config: InternalAxiosRequestConfig, retryAfter?: string) {
    const headers = retryAfter === undefined ? {} : { 'retry-after': retryAfter };
    return new AxiosError('Request failed with status code 429', 'ERR_BAD_REQUEST', config, null,
      { status: 429, statusText: 'Too Many Requests', headers, config, data: null });
  }

  /** An adapter that refuses the first `refusals` requests, then answers 200. */
  function adapterRefusing(refusals: number, retryAfter?: string) {
    const calls: number[] = [];
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
      calls.push(Date.now());
      if (calls.length <= refusals) throw refusal(config, retryAfter);
      return { data: 'ok', status: 200, statusText: 'OK', headers: {}, config };
    });
    return { adapter, calls };
  }

  it('asks a GET again once, after the wait the proxy names', async () => {
    const { marketAxiosInstance } = await import('./market-api');
    const { adapter, calls } = adapterRefusing(1, '2');
    const read = marketAxiosInstance.get('/api/market/prices', { adapter });
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(read).resolves.toMatchObject({ data: 'ok' });
    expect(adapter).toHaveBeenCalledTimes(2);
    expect(calls[1]! - calls[0]!).toBeGreaterThanOrEqual(2_000);
  });

  it('gives up after one retry', async () => {
    const { marketAxiosInstance } = await import('./market-api');
    const { adapter } = adapterRefusing(5, '1');
    const read = marketAxiosInstance.get('/api/market/prices', { adapter });
    const outcome = expect(read).rejects.toMatchObject({ response: { status: 429 } });
    await vi.advanceTimersByTimeAsync(10_000);
    await outcome;
    expect(adapter).toHaveBeenCalledTimes(2);
  });

  it('never repeats a POST', async () => {
    const { marketAxiosInstance } = await import('./market-api');
    const { adapter } = adapterRefusing(1, '1');
    const read = marketAxiosInstance.post('/api/wallet/pnl', {}, { adapter });
    const outcome = expect(read).rejects.toMatchObject({ response: { status: 429 } });
    await vi.advanceTimersByTimeAsync(10_000);
    await outcome;
    expect(adapter).toHaveBeenCalledTimes(1);
  });

  it('waits 1 s without a readable Retry-After, and at most 5 s however long it asks', async () => {
    const { rateLimitWaitMs, RATE_LIMIT_DEFAULT_WAIT_MS, RATE_LIMIT_MAX_WAIT_MS } = await import('./market-api');
    expect(rateLimitWaitMs(undefined, 0)).toBe(RATE_LIMIT_DEFAULT_WAIT_MS);
    expect(rateLimitWaitMs('Wed, 21 Oct 2026 07:28:00 GMT', 0)).toBe(RATE_LIMIT_DEFAULT_WAIT_MS);
    expect(rateLimitWaitMs('0', 0)).toBe(RATE_LIMIT_DEFAULT_WAIT_MS);
    expect(rateLimitWaitMs('3', 0)).toBe(3_000);
    expect(rateLimitWaitMs('600', 0)).toBe(RATE_LIMIT_MAX_WAIT_MS);
    // Spread so retries refused together do not all arrive in the same instant.
    expect(rateLimitWaitMs('1', 1)).toBeGreaterThan(rateLimitWaitMs('1', 0));
  });
});
