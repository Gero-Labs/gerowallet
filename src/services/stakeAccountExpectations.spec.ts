import { describe, expect, it } from 'vitest';
import {
  EXPECTATION_TTL_MS,
  MIN_REFRESH_GAP_MS,
  StakeAccountExpectations,
} from '@/services/stakeAccountExpectations';

describe('StakeAccountExpectations', () => {
  it('waits for the transaction to confirm, then refreshes twice, spaced apart', () => {
    const expectations = new StakeAccountExpectations();
    expectations.expect('tx1', 0);

    expect(expectations.onPush(new Set(), 1_000)).toBe(false);
    expect(expectations.onPush(new Set(['tx1']), 20_000)).toBe(true);
    // Too soon after the last refresh: the provider may not have indexed the block yet either.
    expect(expectations.onPush(new Set(['tx1']), 20_000 + MIN_REFRESH_GAP_MS - 1)).toBe(false);
    expect(expectations.onPush(new Set(['tx1']), 20_000 + MIN_REFRESH_GAP_MS)).toBe(true);
    expect(expectations.size).toBe(0);
    expect(expectations.onPush(new Set(['tx1']), 120_000)).toBe(false);
  });

  it('drops an expectation that never confirms', () => {
    const expectations = new StakeAccountExpectations();
    expectations.expect('tx1', 0);
    expect(expectations.onPush(new Set(), EXPECTATION_TTL_MS + 1)).toBe(false);
    expect(expectations.size).toBe(0);
    expect(expectations.onPush(new Set(['tx1']), EXPECTATION_TTL_MS + 2)).toBe(false);
  });

  it('ignores confirmations of transactions it never expected', () => {
    const expectations = new StakeAccountExpectations();
    expectations.expect('tx1', 0);
    expect(expectations.onPush(new Set(['other']), 1_000)).toBe(false);
    expect(expectations.ids()).toEqual(['tx1']);
  });
});
