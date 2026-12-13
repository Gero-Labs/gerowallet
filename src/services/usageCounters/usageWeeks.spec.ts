import { describe, expect, it } from 'vitest';
import { duePings, isoWeekLabel, utcDay, utcMonth } from './usageWeeks';

const at = (iso: string): Date => new Date(`${iso}T12:00:00Z`);

describe('isoWeekLabel', () => {
  it('labels ISO weeks in UTC, across the year boundary', () => {
    expect(isoWeekLabel(at('2026-12-10'))).toBe('2026-W50');
    expect(isoWeekLabel(at('2026-12-28'))).toBe('2026-W53');
    expect(isoWeekLabel(at('2027-01-01'))).toBe('2026-W53');
    expect(isoWeekLabel(at('2027-01-04'))).toBe('2027-W01');
  });

  it('uses the UTC day, not the local one', () => {
    expect(isoWeekLabel(new Date('2027-01-03T23:59:59Z'))).toBe('2026-W53');
    expect(isoWeekLabel(new Date('2027-01-04T00:00:00Z'))).toBe('2027-W01');
  });
});

describe('utcDay and utcMonth', () => {
  it('format the UTC date', () => {
    expect(utcDay(new Date('2026-03-05T23:30:00Z'))).toBe('2026-03-05');
    expect(utcMonth(new Date('2026-03-05T23:30:00Z'))).toBe('2026-03');
  });
});

describe('duePings', () => {
  it('sends all three the first time', () => {
    const { pings, next } = duePings({}, at('2026-12-10'));
    expect(pings).toEqual(['active_day', 'active_week', 'active_month']);
    expect(next).toEqual({ day: '2026-12-10', week: '2026-W50', month: '2026-12' });
  });

  it('sends nothing again the same day', () => {
    const { next } = duePings({}, at('2026-12-10'));
    expect(duePings(next, at('2026-12-10')).pings).toEqual([]);
  });

  it('sends only active_day on the next day of the same week', () => {
    const { next } = duePings({}, at('2026-12-10'));
    expect(duePings(next, at('2026-12-11')).pings).toEqual(['active_day']);
  });

  it('a new month inside the same ISO week sends day and month', () => {
    const { next } = duePings({}, at('2026-12-31'));
    const second = duePings(next, at('2027-01-01'));
    expect(second.pings).toEqual(['active_day', 'active_month']);
    expect(second.next.week).toBe('2026-W53');
  });
});
