import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios, { AxiosError } from 'axios';
import { BitcoinApi } from './bitcoin-api';

const get = vi.fn();
beforeEach(() => {
  get.mockReset();
  vi.spyOn(axios, 'create').mockImplementation(((config: { baseURL: string }) =>
    ({ get: (path: string) => get(config.baseURL, path) })) as never);
});
const httpError = (status: number) => new AxiosError('x', undefined, undefined, undefined, { status } as never);
const api = (network: string) => new BitcoinApi({ chain: 'Bitcoin', network }, {} as never);
const TXID = 'ab'.repeat(32);

describe('BitcoinApi.getSpendState', () => {
  it('asks the next provider when one does not know the transaction', async () => {
    get.mockImplementation(async (base: string, path: string) => {
      if (!base.includes('testnet4')) throw httpError(404);
      return { data: path.endsWith('/outspends') ? [{ spent: false }, { spent: true }] : { status: { confirmed: false } } };
    });
    expect(await api('Testnet').getSpendState(TXID)).toEqual({ confirmed: false, spent: true });
    expect(new Set(get.mock.calls.map(([base]) => base)).size).toBe(2);
  });

  it('answers null only when every provider says it does not know it', async () => {
    get.mockRejectedValue(httpError(404));
    expect(await api('Mainnet').getSpendState(TXID)).toBeNull();
    get.mockImplementation(async (base: string) => { throw httpError(base.includes('mempool.space') ? 404 : 503); });
    await expect(api('Mainnet').getSpendState(TXID)).rejects.toThrow();
  });

  it('does not take an unreadable answer for an unspent one', async () => {
    get.mockResolvedValue({ data: 'not found' });
    await expect(api('Mainnet').getSpendState(TXID)).rejects.toThrow();
  });
});
