import { afterEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import tokenNewsApi, { tokenNewsAxiosInstance, type TokenNewsFeed } from './token-news-api';

const SNEK = '279c909f348e533da5808898f87f9a14bb2c3dfbbacccd631d927a3f534e454b';

// Synthetic: the route is not deployed yet; shape as agreed with gero-backend.
const FEED: TokenNewsFeed = {
  unit: SNEK,
  items: [{ title: 'Snek update', url: 'https://www.snek.com/news/1', source: 'www.snek.com', publishedAt: '2026-12-09T10:00:00Z' }],
  updatedAt: '2026-12-10T08:00:00Z',
};

function httpError(status: number): AxiosError {
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, {}, {
    status, statusText: '', data: {}, headers: {}, config,
  });
}

afterEach(() => { vi.restoreAllMocks(); });

describe('token-news-api', () => {
  it('asks gero-backend\'s own route for the unit with the limit, and maps 200 to ready', async () => {
    const get = vi.spyOn(tokenNewsAxiosInstance, 'get').mockResolvedValue({ status: 200, data: FEED });
    await expect(tokenNewsApi.getTokenNews(SNEK, 5)).resolves.toEqual({ state: 'ready', data: FEED });
    expect(get).toHaveBeenCalledWith(`/api/token-news/${SNEK}`, { params: { limit: 5 } });
  });

  it('keeps the limit inside the route\'s 1..10 and leaves it out when not given', async () => {
    const get = vi.spyOn(tokenNewsAxiosInstance, 'get').mockResolvedValue({ status: 200, data: FEED });
    await tokenNewsApi.getTokenNews(SNEK, 50);
    await tokenNewsApi.getTokenNews(SNEK, 0);
    await tokenNewsApi.getTokenNews(SNEK);
    expect(get.mock.calls.map(call => call[1])).toEqual([{ params: { limit: 10 } }, { params: { limit: 1 } }, { params: undefined }]);
  });

  it('escapes the unit into one path segment', async () => {
    const get = vi.spyOn(tokenNewsAxiosInstance, 'get').mockResolvedValue({ status: 200, data: FEED });
    await tokenNewsApi.getTokenNews('../admin?x=1');
    expect(get.mock.calls[0][0]).toBe('/api/token-news/..%2Fadmin%3Fx%3D1');
  });

  it.each([403, 404, 405, 501])('maps %i to unavailable', async (status) => {
    vi.spyOn(tokenNewsAxiosInstance, 'get').mockRejectedValue(httpError(status));
    await expect(tokenNewsApi.getTokenNews(SNEK, 5)).resolves.toEqual({ state: 'unavailable', status });
  });

  it.each([400, 500])('rejects on %i: a real failure', async (status) => {
    const err = httpError(status);
    vi.spyOn(tokenNewsAxiosInstance, 'get').mockRejectedValue(err);
    await expect(tokenNewsApi.getTokenNews(SNEK, 5)).rejects.toBe(err);
  });
});
