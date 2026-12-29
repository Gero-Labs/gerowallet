import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from './i18n';
import time from './time';

const NOW = Date.UTC(2026, 11, 24, 9, 30);
const HOUR = 3_600_000;

describe('time.format', () => {
  const language = i18n.locale;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    i18n.locale = language;
    vi.useRealTimers();
  });

  // A miner may stamp a block up to two hours ahead of the real time, and Testnet4 miners do it
  // all the time: a payment that had arrived read "in 2 hours".
  it.each([
    ['us', 'just now'],
    ['de', 'gerade jetzt'],
    ['es', 'ahora mismo'],
    ['jp', '今'],
  ])('%s: a time ahead of the clock reads as now', (locale, now) => {
    i18n.locale = locale;
    expect(time.format(NOW)).toBe(now);
    for (const ahead of [1_000, 5 * 60_000, 2 * HOUR]) {
      expect(time.format(new Date(NOW + ahead)), `${ahead} ms ahead`).toBe(now);
      expect(time.format(NOW + ahead), `${ahead} ms ahead`).toBe(now);
    }
  });

  it('leaves a past time as it was', () => {
    i18n.locale = 'us';
    expect(time.format(new Date(NOW - 5 * 60_000))).toBe('5 minutes ago');
    expect(time.format(NOW - 14 * HOUR)).toBe('14 hours ago');
  });
});
