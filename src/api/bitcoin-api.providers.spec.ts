// A stalled or refusing explorer is not an empty address: it moves on to the next provider, and
// says so when none could answer (found on a Ledger test of issue 2122).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios, { AxiosError } from 'axios';
import { BitcoinApi } from './bitcoin-api';

const get = vi.fn();
beforeEach(() => {
  get.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(axios, 'create').mockImplementation(((config: { baseURL: string }) =>
    ({ get: (path: string) => get(config.baseURL, path) })) as never);
});
const httpError = (status: number) => new AxiosError('x', undefined, undefined, undefined, { status } as never);
const timeout = () => new AxiosError('timeout of 15000ms exceeded', 'ECONNABORTED');
const api = (network: string) => new BitcoinApi({ chain: 'Bitcoin', network }, {} as never);
const primary = (base: string) => base === 'https://mempool.space/api' || base === 'https://mempool.space/testnet/api';

describe.each(['getUtxos', 'getTransactions'] as const)('BitcoinApi.%s', (read) => {
  it.each([['a timeout', timeout()], ['a rate limit', httpError(429)]])('asks the next provider after %s', async (_name, error) => {
    get.mockImplementation(async (base: string) => { if (primary(base)) throw error; return { data: [{ txid: 'a' }] }; });
    expect(await api('Mainnet')[read]('addr')).toEqual([{ txid: 'a' }]);
  });

  it.each([['a timeout', timeout()], ['a rate limit', httpError(429)]])('fails rather than call the address empty when every provider gave %s', async (_name, error) => {
    get.mockRejectedValue(error);
    await expect(api('Mainnet')[read]('addr')).rejects.toBe(error);
  });

  it('does not call a testnet address empty when one of the two test chains did not answer', async () => {
    get.mockImplementation(async (base: string) => { if (primary(base)) return { data: [] }; throw timeout(); });
    await expect(api('Testnet')[read]('addr')).rejects.toThrow('timeout');
  });

  it('asks both test chains about an empty address, but only one mainnet provider', async () => {
    get.mockResolvedValue({ data: [] });
    expect(await api('Testnet')[read]('addr')).toEqual([]);
    expect(get).toHaveBeenCalledTimes(2);
    get.mockClear();
    expect(await api('Mainnet')[read]('addr')).toEqual([]);
    expect(get).toHaveBeenCalledTimes(1);
  });
});

it('reads the tip from the next provider when the first stalls', async () => {
  get.mockImplementation(async (base: string, path: string) => {
    if (primary(base)) throw timeout();
    if (path.endsWith('/height')) return { data: 9 };
    return { data: path.startsWith('/block-height') ? 'hash' : { timestamp: 5 } };
  });
  expect(await api('Mainnet').getTip()).toEqual({ height: 9, hash: 'hash', time: 5 });
});

describe('BitcoinApi.getTransactionHex', () => {
  const TXID = 'ab'.repeat(32);
  it('asks until a provider has the transaction', async () => {
    get.mockImplementation(async (base: string) => { if (primary(base)) throw httpError(404); return { data: 'beef\n' }; });
    expect(await api('Testnet').getTransactionHex(TXID)).toBe('beef');
    expect(get).toHaveBeenLastCalledWith('https://mempool.space/testnet4/api', `/tx/${TXID}/hex`);
  });

  it('fails when none has it', async () => {
    get.mockRejectedValue(httpError(404));
    await expect(api('Mainnet').getTransactionHex(TXID)).rejects.toThrow();
  });
});
