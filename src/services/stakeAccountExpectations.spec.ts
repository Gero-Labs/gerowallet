import { describe, expect, it } from 'vitest';
import {
  EXPECTATION_TTL_MS,
  MIN_REFRESH_GAP_MS,
  StakeAccountExpectations,
} from '@/services/stakeAccountExpectations';

describe('StakeAccountExpectations', () => {
  it('waits for the transaction to confirm, then wants two successful reads, spaced apart', () => {
    const expectations = new StakeAccountExpectations();
    expectations.expect('tx1', 0);

    expect(expectations.onPush(new Set(), 1_000)).toEqual([]);
    expect(expectations.onPush(new Set(['tx1']), 20_000)).toEqual(['tx1']);
    expectations.refreshed(['tx1']);
    // Too soon after the last attempt: the provider may not have indexed the block yet either.
    expect(expectations.onPush(new Set(['tx1']), 20_000 + MIN_REFRESH_GAP_MS - 1)).toEqual([]);
    expect(expectations.onPush(new Set(['tx1']), 20_000 + MIN_REFRESH_GAP_MS)).toEqual(['tx1']);
    expectations.refreshed(['tx1']);
    expect(expectations.size).toBe(0);
    expect(expectations.onPush(new Set(['tx1']), 120_000)).toEqual([]);
  });

  it('does not count a read that failed, so a lagging provider cannot use up the refreshes', () => {
    const expectations = new StakeAccountExpectations();
    expectations.expect('tx1', 0);
    for (let at = 20_000; at <= 20_000 + 3 * MIN_REFRESH_GAP_MS; at += MIN_REFRESH_GAP_MS) {
      expect(expectations.onPush(new Set(['tx1']), at)).toEqual(['tx1']); // never refreshed()
    }
    expect(expectations.size).toBe(1);
  });

  it('drops an expectation that never confirms', () => {
    const expectations = new StakeAccountExpectations();
    expectations.expect('tx1', 0);
    expect(expectations.onPush(new Set(), EXPECTATION_TTL_MS + 1)).toEqual([]);
    expect(expectations.size).toBe(0);
    expect(expectations.onPush(new Set(['tx1']), EXPECTATION_TTL_MS + 2)).toEqual([]);
  });

  it('ignores confirmations of transactions it never expected', () => {
    const expectations = new StakeAccountExpectations();
    expectations.expect('tx1', 0);
    expect(expectations.onPush(new Set(['other']), 1_000)).toEqual([]);
    expect(expectations.ids()).toEqual(['tx1']);
  });
});
