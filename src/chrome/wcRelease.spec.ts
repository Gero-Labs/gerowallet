import { beforeEach, describe, expect, it, vi } from 'vitest';
import { releaseApproved, type WcRelease } from './wcRelease';

const order: string[] = [];
const release = (over: Partial<WcRelease> = {}): WcRelease => ({
  authorized: () => true,
  pending: () => true,
  finish: vi.fn(async (approved: unknown) => { order.push('finish'); return { txid: approved }; }),
  succeed: vi.fn(async () => { order.push('succeed'); }),
  fail: vi.fn(async () => undefined),
  tellUser: vi.fn(),
  ...over,
});
beforeEach(() => { order.length = 0; });

describe('releaseApproved', () => {
  it('finishes an approved request, then answers with the result', async () => {
    const r = release();
    await releaseApproved('signed', r);
    expect(order).toEqual(['finish', 'succeed']);
    expect(r.succeed).toHaveBeenCalledExactlyOnceWith({ txid: 'signed' });
    expect(r.tellUser).not.toHaveBeenCalled();
  });

  it('sends nothing for a request that expired while the prompt was open, and tells the user', async () => {
    const r = release({ pending: () => false });
    await releaseApproved('signed', r);
    expect(r.finish).not.toHaveBeenCalled();
    expect(r.succeed).not.toHaveBeenCalled();
    expect(r.tellUser).toHaveBeenCalledExactlyOnceWith('walletConnect.requestExpired');
  });

  it('sends nothing once the wallet or session changed', async () => {
    const r = release({ authorized: () => false });
    await releaseApproved('signed', r);
    expect(r.finish).not.toHaveBeenCalled();
    expect(r.fail).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Unauthorized'));
  });

  it('answers a failed finish with a fixed text, and tells the user', async () => {
    const r = release({ finish: async () => { throw new Error('server said 1234'); } });
    await releaseApproved('signed', r);
    expect(r.succeed).not.toHaveBeenCalled();
    expect(r.fail).toHaveBeenCalledExactlyOnceWith('The approved request could not be completed');
    expect(r.tellUser).toHaveBeenCalledExactlyOnceWith('walletConnect.requestFailed');
  });

  it('never calls a payment that went out refused: an undelivered answer is tried again, then left', async () => {
    const r = release({ succeed: vi.fn(async () => { throw new Error('relay down'); }) });
    await expect(releaseApproved('signed', r)).resolves.toBeUndefined();
    expect(r.finish).toHaveBeenCalledOnce();
    expect(r.succeed).toHaveBeenCalledTimes(2);
    expect(r.fail).not.toHaveBeenCalled();
  });
});
