import { afterEach, describe, expect, it, vi } from 'vitest';
import { PairingProgress, PROPOSAL_WAIT_MS, requestProposalDecision } from './pairingProgress';

afterEach(() => vi.useRealTimers());

describe('pairing progress', () => {
  it('matches only the right proposal, including one arriving before pair resolves', () => {
    vi.useFakeTimers();
    const pending = new PairingProgress();
    const first = vi.fn();
    const second = vi.fn();
    pending.start('wc:first@2?relay-protocol=irn', first);
    pending.start('wc:second@2', second);
    expect(pending.take('other')).toBeUndefined();
    const report = pending.take('second')!;
    expect(pending.take('second')).toBeUndefined();
    report('reviewing');
    vi.advanceTimersByTime(PROPOSAL_WAIT_MS);
    expect(first).toHaveBeenCalledExactlyOnceWith('timeout');
    expect(second).toHaveBeenCalledExactlyOnceWith('reviewing');
    expect(pending.take('first')).toBeUndefined();
  });

  it('clears failed attempts and never overwrites a pending attempt', () => {
    vi.useFakeTimers();
    const pending = new PairingProgress();
    const notify = vi.fn();
    const cancel = pending.start('wc:first@2', notify);
    expect(() => pending.start('wc:first@2', vi.fn())).toThrow('WC_PAIR_USED');
    cancel();
    vi.runAllTimers();
    expect(notify).not.toHaveBeenCalled();
    expect(pending.take('first')).toBeUndefined();
  });
});

describe('WalletConnect approval routing', () => {
  it.each(['user_rejected', 'wallet_changed', 'wallet_changed_during_request'])('never re-prompts after %s', async code => {
    const popup = vi.fn();
    expect(await requestProposalDecision(() => Promise.reject(new Error(code)), popup)).toBe(false);
    expect(popup).not.toHaveBeenCalled();
  });

  it('only uses the popup for an absent or incompatible panel', async () => {
    const popup = vi.fn().mockResolvedValue(true);
    expect(await requestProposalDecision(undefined, popup)).toBe(true);
    expect(await requestProposalDecision(() => Promise.reject(new Error('unsupported_method')), popup)).toBe(true);
    expect(await requestProposalDecision(async () => ({ data: { approved: false } }), popup)).toBe(false);
    expect(await requestProposalDecision(async () => ({ data: { approved: true } }), popup)).toBe(true);
    expect(popup).toHaveBeenCalledTimes(2);
  });
});
