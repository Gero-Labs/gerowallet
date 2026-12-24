import { AxiosError, type AxiosResponse } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.hoisted(() => vi.fn());
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: Object.assign(Object.create(actual.default), { create: () => ({ post }), isAxiosError: actual.isAxiosError }) };
});

import moonPayApi, { REGION_RESTRICTED } from './moonpay-api';

const refusal = (status: number) =>
  new AxiosError('refused', undefined, undefined, {}, { status, data: {}, headers: {} } as AxiosResponse);

describe('moonPaySign', () => {
  beforeEach(() => { post.mockReset(); });

  it('answers REGION_RESTRICTED for a 451', async () => {
    post.mockRejectedValue(refusal(451));
    expect(await moonPayApi.moonPaySign('https://buy.moonpay.com/?a=1')).toBe(REGION_RESTRICTED);
  });

  it('keeps other failures and the signed URL as they were', async () => {
    post.mockRejectedValueOnce(refusal(500));
    expect(await moonPayApi.moonPaySign('u')).toContain('"status":500');
    post.mockResolvedValueOnce({ status: 200, data: 'https://buy.moonpay.com/?a=1&signature=x' });
    expect(await moonPayApi.moonPaySign('u')).toContain('signature=x');
  });
});
