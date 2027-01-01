import { afterEach, describe, expect, it, vi } from 'vitest';
import { swapAxiosInstance } from '@/api/nexus-swap.api';
import { comparison, compareMarket, marketAssets } from './market';

const unit = 'ab'.repeat(28);
const input = { tokenIn: 'lovelace', tokenOut: unit, amounts: ['123', '456'], slippageBps: 50 };
afterEach(() => vi.restoreAllMocks());

describe('public quotes', () => {
  it.each([{ tokenOut: 'lovelace' }, { senderAddress: 'addr' }, { url: 'https://example.com' }, { tokenOut: unit + 'f' },
    { amounts: [] }, { amounts: ['1', '2', '3', '4'] }, { amounts: ['0'] }, { amounts: ['1', '1'] },
    { amounts: ['1e6'] }, { amounts: ['18446744073709551616'] }, { slippageBps: 0 }, { slippageBps: 501 }])(
    'refuses invalid input %o', changes => expect(comparison({ ...input, ...changes })).toBeNull(),
  );

  it('uses the mainnet catalog and excludes untrusted fields', async () => {
    vi.spyOn(swapAxiosInstance, 'get').mockResolvedValue({ data: JSON.stringify([
      { ticker: 'GERO', unit, decimals: 6, tradable: true, secret: 'drop' },
      { ticker: 'NEVER', unit: 'cd'.repeat(28), decimals: 0, tradable: false },
    ]) });
    expect(await marketAssets()).toEqual([{ unit: 'lovelace', ticker: 'ADA', decimals: 6 }, { unit, ticker: 'GERO', decimals: 6 }]);
  });

  it('quotes each exact amount, preserving large integers and disclosing missing fees', async () => {
    const route = { tokenIn: 'lovelace', tokenOut: unit, dex: 'DEX_1', amountIn: '123',
      expectedOutput: '999999999999999999', minimumOutput: '900000000000000000', secret: 'never', priceImpact: 1.5 };
    const post = vi.spyOn(swapAxiosInstance, 'post')
      .mockResolvedValueOnce({ data: JSON.stringify({ routes: [route] }).replace('"999999999999999999"', '999999999999999999') })
      .mockResolvedValueOnce({ data: '{"routes":[]}' });
    const report = await compareMarket(input);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0][1]).toEqual({ amountIn: '123', tokenIn: 'lovelace', tokenOut: unit, slippageTolerance: 0.5 });
    expect(post.mock.calls[0][2]?.params).toEqual({ network: 'mainnet' });
    expect(report.sizes[0].routes[0]).toMatchObject({ expected: route.expectedOutput, networkFeeLovelace: null, verified: false });
    expect(report.sizes[1].routes).toEqual([]);
    expect(JSON.stringify(report)).not.toContain('never');
  });

  it('refuses misbound market results', async () => {
    vi.spyOn(swapAxiosInstance, 'post').mockResolvedValue({ data: '{"routes":[{"tokenIn":"wrong"}]}' });
    await expect(compareMarket(input)).rejects.toThrow();
  });
});
