import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, type AxiosResponse } from 'axios';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('axios', async (original) => {
  const actual = await original<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, isAxiosError: actual.default.isAxiosError, create: () => ({ post, get: vi.fn() }) } };
});
import shield from './cardano-shield-api';

const request = { cborHex: '84', toAddress: 'to', fromAddress: 'from', url: 'https://dapp.test' };
const refusal = (status: number) => new AxiosError('refused', undefined, undefined, {}, { status, data: {}, headers: {} } as AxiosResponse);
const sent = (call: number) => JSON.parse(JSON.stringify(post.mock.calls[call][1]));

describe('scanTx', () => {
  beforeEach(() => { post.mockReset(); });

  it('sends the own outputs and returns the answer, reasons included', async () => {
    const data = { score: 'high', reasons: [{ code: 'drains_wallet', share: 95 }] };
    post.mockResolvedValueOnce({ status: 200, data });
    await expect(shield.scanTx({ ...request, ownOutputs: [1] })).resolves.toEqual(data);
    expect(sent(0)).toEqual({ ...request, ownOutputs: [1] });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('asks again without the own outputs when they are refused', async () => {
    post.mockRejectedValueOnce(refusal(400)).mockResolvedValueOnce({ status: 200, data: { score: 'low' } });
    await expect(shield.scanTx({ ...request, ownOutputs: [1] })).resolves.toEqual({ score: 'low' });
    expect(sent(1)).toEqual(request);
  });

  it('asks once when the refusal cannot be about the own outputs', async () => {
    post.mockRejectedValue(refusal(400));
    await expect(shield.scanTx(request)).rejects.toBeDefined();
    expect(post).toHaveBeenCalledTimes(1);
    post.mockReset().mockRejectedValue(refusal(503));
    await expect(shield.scanTx({ ...request, ownOutputs: [1] })).rejects.toBeDefined();
    expect(post).toHaveBeenCalledTimes(1);
  });
});
