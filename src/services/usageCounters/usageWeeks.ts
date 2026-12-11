/** UTC calendar labels for the once-per-period active pings. Pure; every label is in UTC. */

const DAY_MS = 86_400_000;

export type UsagePing = 'active_day' | 'active_week' | 'active_month';

export interface UsagePeriods {
  day: string;
  week: string;
  month: string;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** `YYYY-MM-DD` of the UTC day. */
export function utcDay(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** `YYYY-MM` of the UTC month. */
export function utcMonth(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

/** ISO 8601 week of the UTC day (`2026-W50`): weeks start Monday, week 1 holds the year's first Thursday. */
export function isoWeekLabel(d: Date): string {
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const weekday = (new Date(day).getUTCDay() + 6) % 7; // Monday 0 .. Sunday 6
  const thursday = new Date(day + (3 - weekday) * DAY_MS);
  const year = thursday.getUTCFullYear();
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / DAY_MS / 7) + 1;
  return `${year}-W${pad(week)}`;
}

/** The pings due at `now` given the periods last pinged, and the periods to store once they are sent. */
export function duePings(last: Partial<UsagePeriods>, now: Date): { pings: UsagePing[]; next: UsagePeriods } {
  const next: UsagePeriods = { day: utcDay(now), week: isoWeekLabel(now), month: utcMonth(now) };
  const pings: UsagePing[] = [];
  if (last.day !== next.day) pings.push('active_day');
  if (last.week !== next.week) pings.push('active_week');
  if (last.month !== next.month) pings.push('active_month');
  return { pings, next };
}
