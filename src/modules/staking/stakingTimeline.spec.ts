import { describe, expect, it } from 'vitest';
import { stakingTimeline } from './stakingTimeline';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);

describe('the staking timeline', () => {
  it('counts the snapshot, earning and first reward epochs from the current one', () => {
    // Epoch 671, 3 days in: 2 days to the boundary.
    const t = stakingTimeline({ epoch: 671, epochSlot: 3 * 86_400, epochSlots: 432_000, slotSeconds: 1, nowMs: NOW });
    expect(t).not.toBeNull();
    expect(t?.snapshot).toEqual({ epoch: 672, at: NOW + 2 * DAY });
    expect(t?.earning).toEqual({ epoch: 673, at: NOW + 7 * DAY });
    expect(t?.firstReward).toEqual({ epoch: 675, at: NOW + 17 * DAY });
    expect(t?.daysToFirstReward).toBe(17);
  });

  it('counts the time since the tip was made', () => {
    const t = stakingTimeline({ epoch: 10, epochSlot: 0, epochSlots: 432_000, slotSeconds: 1, nowMs: NOW, tipTimeMs: NOW - DAY });
    expect(t?.snapshot.at).toBe(NOW + 4 * DAY);
  });

  it('still shows three full epochs until first payout when the tip has crossed a boundary', () => {
    const t = stakingTimeline({ epoch: 10, epochSlot: 431_999, epochSlots: 432_000, slotSeconds: 1, nowMs: NOW, tipTimeMs: NOW - DAY });
    expect(t?.daysToFirstReward).toBe(15);
  });

  it('gives nothing without a usable tip', () => {
    expect(stakingTimeline({ epoch: Number.NaN, epochSlot: 0, epochSlots: 432_000, slotSeconds: 1, nowMs: NOW })).toBeNull();
    expect(stakingTimeline({ epoch: 1, epochSlot: 0, epochSlots: 0, slotSeconds: 1, nowMs: NOW })).toBeNull();
  });
});
