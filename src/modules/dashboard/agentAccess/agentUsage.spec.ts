import { describe, expect, it } from 'vitest';
import { activity, activityCsv, filterCalls, periodMs, periods, resultOf, summarize, type LogItem } from './agentUsage';

const now = Date.UTC(2026, 11, 21, 6);
function entry(age: number, outcome = 'ok', method = 'list_tokens', appId = 'aabbccdd'): LogItem {
  return { at: now - age, outcome, method, appId };
}

describe('recorded MCP calls', () => {
  it.each(periods)('keeps chart, app totals and drill-down on the same rolling %s boundary', period => {
    const span = periodMs[period];
    const log = [entry(-1), entry(0), entry(span - 1, 'SCOPE_DENIED'), entry(span), entry(span / 2, 'INTERNAL', 'get_balance')];
    const filtered = filterCalls(log, now, { period, app: '' });
    const stats = summarize(log, period, now);
    expect(stats.calls).toBe(filtered.length);
    expect(stats).toMatchObject({ calls: 3, blocked: 1, errors: 1, success: 1/3 });
    expect(stats.bins.reduce((sum, bin) => sum + bin.calls, 0)).toBe(3);
    expect(stats.bins[0].calls).toBe(1);
    expect(stats.bins.at(-1)?.calls).toBe(1);
    expect(stats.tools).toEqual([['list_tokens', 2], ['get_balance', 1]]);
    expect(summarize([], period, now).success).toBeNull();
  });

  it('joins only existing pairings and filters exact tools independently of text search', () => {
    const logs = {
      aabbccdd: [entry(800), entry(20, 'LOCKED', 'list_tokens_extra')],
      bbbbcccc: [entry(100, 'LOCKED'), entry(400, 'ok', 'wallet_status')],
      removed: [entry(500)],
    };
    const log = activity(['aabbccdd', 'bbbbcccc'], logs, now);
    expect(log.map(e => now - e.at)).toEqual([20, 100, 400, 800]);
    expect(filterCalls(log, now, { period: '7D', app: '', tool: 'list_tokens', result: 'blocked' }))
      .toEqual([entry(100, 'LOCKED', 'list_tokens', 'bbbbcccc')]);
    expect(filterCalls(log, now, { period: '7D', app: 'bbbbcccc', search: ' STATUS ' }))
      .toEqual([entry(400, 'ok', 'wallet_status', 'bbbbcccc')]);
  });

  it('distinguishes policy refusals from tool failures and unknown codes', () => {
    expect(resultOf('RATE_LIMITED')).toBe('blocked');
    expect(resultOf('WALLET_NOT_ALLOWED')).toBe('blocked');
    // A proposal the owner's own settings or answer held back is blocked, not a fault.
    for (const code of ['OWNER_LIMIT', 'PROPOSAL_PENDING', 'PROPOSAL_COOLDOWN', 'NOT_AVAILABLE', 'WALLET_NOT_SUPPORTED']) expect(resultOf(code)).toBe('blocked');
    expect(resultOf('BUILD_FAILED')).toBe('error');
    expect(resultOf('UNKNOWN_METHOD')).toBe('error');
    expect(resultOf('unexpected')).toBe('error');
  });

  it('exports only the displayed metadata and uses the wallet CSV formula guard', () => {
    const log = [{ ...entry(0, 'UNKNOWN_METHOD', '=SUM(3,4)'), code: 'never export' }];
    const csv = activityCsv(log);
    expect(csv).toContain(`"'=SUM(3,4)"`);
    expect(csv).not.toContain('never export');
    expect(csv.split('\r\n')).toHaveLength(2);
  });
});
