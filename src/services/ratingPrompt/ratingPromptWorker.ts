/**
 * The worker's side of the rating prompt (ratingPrompt.ts): the only writer of its state, kept in
 * the extension-origin private store (never `chrome.storage.local`, where a content script could
 * rewrite it). Every entry point runs on one serial chain, so two pages reporting at once never
 * lose a count. Nothing here leaves the device.
 */
import { getPrivate, setPrivate } from '@/utils/privateStore';
import { debugLog } from '@/utils/debug';
import {
  RATING_PROMPT_KEY, ratingPromptDue, readRatingState, withAnswer, withSuccess,
  type RatingAnswer, type RatingPromptState,
} from './ratingPrompt';

export type RatingPromptAction = 'success' | 'check' | RatingAnswer;

const ACTIONS: readonly RatingPromptAction[] = ['success', 'check', 'rated', 'dismissed'];

export function readRatingAction(v: unknown): RatingPromptAction | null {
  return typeof v === 'string' && (ACTIONS as readonly string[]).includes(v) ? (v as RatingPromptAction) : null;
}

let chain: Promise<unknown> = Promise.resolve();

function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(task, task);
  chain = run.catch(() => undefined);
  return run;
}

async function load(now: number): Promise<{ state: RatingPromptState; stored: boolean }> {
  const raw = await getPrivate(RATING_PROMPT_KEY);
  return { state: readRatingState(raw, now), stored: raw !== undefined };
}

/**
 * Applies one page action and answers whether the prompt is due. Unknown actions change nothing.
 * Never throws: a storage failure answers "not due".
 */
export function ratingPromptAction(action: unknown, now: number = Date.now()): Promise<{ due: boolean }> {
  const a = readRatingAction(action);
  return serial(async () => {
    try {
      const { state, stored } = await load(now);
      let next = state;
      if (a === 'success') next = withSuccess(state);
      else if (a === 'rated') next = withAnswer(state, a, now);
      // A "Not now" counts only while the prompt is due: the dashboard and the side panel can both
      // show it, and the second page's answer must not use up the one retry a month later.
      else if (a === 'dismissed' && ratingPromptDue(state, now)) next = withAnswer(state, a, now);
      if (!stored || next !== state) await setPrivate(RATING_PROMPT_KEY, next);
      return { due: a === 'check' ? ratingPromptDue(next, now) : false };
    } catch {
      debugLog('rating prompt: state not updated');
      return { due: false };
    }
  });
}

/** Starts the clock on install, so the first-week rule counts from the install itself. */
export function noteRatingInstall(now: number = Date.now()): Promise<{ due: boolean }> {
  return ratingPromptAction('check', now);
}
