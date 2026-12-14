/**
 * The rating prompt: after the wallet has worked for someone a few times, ask once whether they
 * would rate Gero on the Chrome Web Store, and once more a month later if they said "Not now".
 *
 * Pure: the state shape and the rule. The worker keeps the state (ratingPromptWorker.ts) and is
 * its only writer; pages only report successes and answers and ask whether to show it.
 */

export const RATING_PROMPT_KEY = 'ratingPrompt';

/**
 * The usage counters' `feature_done` subjects that are a success worth asking after: the user set
 * out to move value or sign something, and it went through. Opening a screen does not count.
 */
export const RATING_SUCCESS_FEATURES: ReadonlySet<string> = new Set([
  'send', 'swap', 'stake_delegate', 'governance_vote', 'nft_list', 'nft_buy',
  'vault_create', 'vault_sign', 'dapp_sign', 'hardware_sign',
]);

/** Successful sends, swaps, delegations, votes, purchases or signatures before the first ask. */
export const SUCCESSES_BEFORE_ASK = 3;
/** Time with the wallet before the first ask. */
export const MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Time after a "Not now" before the one further ask. */
export const RETRY_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
/** "Not now" this many times and the wallet never asks again. */
export const MAX_DISMISSALS = 2;
/** Successes are counted up to here: the rule never needs more. */
const SUCCESS_CAP = 1_000;

export interface RatingPromptState {
  /** When the worker first kept this state: the install, or the first run of the version that added it. */
  firstSeenAt: number;
  successes: number;
  dismissals: number;
  lastDismissedAt: number | null;
  /** Rated, or asked as often as it ever will be. */
  done: boolean;
}

export type RatingAnswer = 'rated' | 'dismissed';

const count = (v: unknown, cap: number): number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? Math.min(v, cap) : 0;

/** A stored value of any shape to a complete state. Anything unreadable starts over from `now`. */
export function readRatingState(v: unknown, now: number): RatingPromptState {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const firstSeenAt = typeof o['firstSeenAt'] === 'number' && Number.isFinite(o['firstSeenAt']) && o['firstSeenAt'] <= now
    ? o['firstSeenAt'] : now;
  const lastDismissedAt = typeof o['lastDismissedAt'] === 'number' && Number.isFinite(o['lastDismissedAt'])
    ? o['lastDismissedAt'] : null;
  return {
    firstSeenAt,
    successes: count(o['successes'], SUCCESS_CAP),
    dismissals: count(o['dismissals'], MAX_DISMISSALS),
    lastDismissedAt,
    done: o['done'] === true,
  };
}

export function withSuccess(s: RatingPromptState): RatingPromptState {
  return { ...s, successes: Math.min(s.successes + 1, SUCCESS_CAP) };
}

export function withAnswer(s: RatingPromptState, answer: RatingAnswer, now: number): RatingPromptState {
  if (answer === 'rated') return { ...s, done: true };
  const dismissals = Math.min(s.dismissals + 1, MAX_DISMISSALS);
  return { ...s, dismissals, lastDismissedAt: now, done: s.done || dismissals >= MAX_DISMISSALS };
}

/** Whether a page that just opened should ask now. */
export function ratingPromptDue(s: RatingPromptState, now: number): boolean {
  if (s.done || s.dismissals >= MAX_DISMISSALS) return false;
  if (s.successes < SUCCESSES_BEFORE_ASK) return false;
  if (now - s.firstSeenAt < MIN_AGE_MS) return false;
  if (s.dismissals === 0) return true;
  return s.lastDismissedAt === null || now - s.lastDismissedAt >= RETRY_AFTER_MS;
}
