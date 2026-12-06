import { describe, expect, it, vi } from 'vitest';
import type { ProposalService } from './proposalService';
import { settling } from './vaultProposalBackground';

// The bell's vault rows follow every operation that can change what a request asks of this owner
// (GV-30): after it, whether it answered or threw, and never in the way of its own result.
describe('settling', () => {
  function service(): ProposalService {
    const ok = vi.fn(async () => 'done');
    return {
      list: ok, sync: ok, get: ok, propose: ok, sign: vi.fn(async () => { throw new Error('wrong password'); }), addWitness: ok, reject: ok, cancel: ok,
      markSubmitted: ok, announceDRepKey: ok, leave: ok, syncAll: ok, forPush: ok, waiting: ok, reminders: ok,
    } as unknown as ProposalService;
  }

  it('settles after each operation that changes a request, and only those', async () => {
    const settle = vi.fn(async () => undefined);
    const s = settling(service(), settle);
    await s.list({});
    await s.get({});
    await s.waiting();
    expect(settle).not.toHaveBeenCalled();
    expect(await s.reject({})).toBe('done');
    await s.syncAll();
    await s.sync({});
    expect(settle).toHaveBeenCalledTimes(3);
    await expect(s.sign({})).rejects.toThrow('wrong password');
    expect(settle).toHaveBeenCalledTimes(4);
  });

  it('never lets a failing settle reach the caller', async () => {
    const s = settling(service(), async () => { throw new Error('bell'); });
    expect(await s.cancel({})).toBe('done');
  });
});
