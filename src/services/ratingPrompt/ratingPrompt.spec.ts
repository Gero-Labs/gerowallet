import { describe, expect, it } from 'vitest';
import { FEATURE_KEYS } from '@/services/usageCounters/usageCatalogue';
import {
  MAX_DISMISSALS, MIN_AGE_MS, RETRY_AFTER_MS, SUCCESSES_BEFORE_ASK,
  RATING_SUCCESS_FEATURES, ratingPromptDue, readRatingState, withAnswer, withSuccess, type RatingPromptState,
} from './ratingPrompt';

const T0 = 1_700_000_000_000;
const ready = (over: Partial<RatingPromptState> = {}): RatingPromptState => ({
  firstSeenAt: T0, successes: SUCCESSES_BEFORE_ASK, dismissals: 0, lastDismissedAt: null, done: false, ...over,
});

describe('readRatingState', () => {
  it('starts a fresh state at now for anything unreadable', () => {
    for (const v of [undefined, null, 'x', [], 42]) {
      expect(readRatingState(v, T0)).toEqual({ firstSeenAt: T0, successes: 0, dismissals: 0, lastDismissedAt: null, done: false });
    }
  });

  it('keeps valid fields and drops invalid ones', () => {
    expect(readRatingState({ firstSeenAt: T0 - 5, successes: 4, dismissals: 1, lastDismissedAt: T0 - 1, done: true }, T0))
      .toEqual({ firstSeenAt: T0 - 5, successes: 4, dismissals: 1, lastDismissedAt: T0 - 1, done: true });
    expect(readRatingState({ firstSeenAt: T0 + 10, successes: -1, dismissals: 1.5, lastDismissedAt: 'x', done: 'yes' }, T0))
      .toEqual({ firstSeenAt: T0, successes: 0, dismissals: 0, lastDismissedAt: null, done: false });
  });

  it('caps counts', () => {
    expect(readRatingState({ successes: 10 ** 9, dismissals: 99 }, T0)).toMatchObject({ successes: 1000, dismissals: MAX_DISMISSALS });
  });
});

describe('ratingPromptDue', () => {
  const at = T0 + MIN_AGE_MS;

  it('asks after enough successes and a week', () => {
    expect(ratingPromptDue(ready(), at)).toBe(true);
  });

  it('waits for the successes', () => {
    expect(ratingPromptDue(ready({ successes: SUCCESSES_BEFORE_ASK - 1 }), at)).toBe(false);
  });

  it('waits for the week', () => {
    expect(ratingPromptDue(ready(), at - 1)).toBe(false);
  });

  it('never asks once done', () => {
    expect(ratingPromptDue(ready({ done: true }), at)).toBe(false);
  });

  it('asks once more a month after "Not now", then never', () => {
    const once = withAnswer(ready(), 'dismissed', at);
    expect(once.done).toBe(false);
    expect(ratingPromptDue(once, at + RETRY_AFTER_MS - 1)).toBe(false);
    expect(ratingPromptDue(once, at + RETRY_AFTER_MS)).toBe(true);
    const twice = withAnswer(once, 'dismissed', at + RETRY_AFTER_MS);
    expect(twice.done).toBe(true);
    expect(ratingPromptDue(twice, at + 10 * RETRY_AFTER_MS)).toBe(false);
  });

  it('never asks again after "Rate"', () => {
    expect(withAnswer(ready(), 'rated', at).done).toBe(true);
  });
});

describe('withSuccess', () => {
  it('counts up to the cap', () => {
    expect(withSuccess(ready({ successes: 0 })).successes).toBe(1);
    expect(withSuccess(ready({ successes: 1000 })).successes).toBe(1000);
  });
});

describe('RATING_SUCCESS_FEATURES', () => {
  it('names only usage-counter feature keys', () => {
    for (const k of RATING_SUCCESS_FEATURES) expect(FEATURE_KEYS as readonly string[]).toContain(k);
  });
});
