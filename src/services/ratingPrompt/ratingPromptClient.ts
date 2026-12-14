/**
 * A page's side of the rating prompt (ratingPrompt.ts): report a success or an answer, and ask
 * whether the prompt is due. Fire and forget where it can be; never throws.
 */
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { debugLog } from '@/utils/debug';
import type { RatingPromptAction } from './ratingPromptWorker';

const inExtension = (): boolean => typeof chrome !== 'undefined' && !!chrome.runtime?.id;

async function send(action: RatingPromptAction): Promise<{ due: boolean }> {
  if (!inExtension()) return { due: false };
  try {
    const res = (await Messaging.sendToBackgroundFromOptions({ method: MessageTypes.RATING_PROMPT, data: { action } })) as
      { data?: { success?: boolean; result?: { due?: unknown } } } | undefined;
    return { due: res?.data?.result?.due === true };
  } catch {
    debugLog('rating prompt: message not delivered');
    return { due: false };
  }
}

/** Something the user set out to do worked (a send, swap, delegation, vote, purchase or signature). */
export function noteRatingSuccess(): void {
  void send('success');
}

/** Whether this page should ask now. */
export async function ratingPromptDueNow(): Promise<boolean> {
  return (await send('check')).due;
}

export function answerRatingPrompt(answer: 'rated' | 'dismissed'): void {
  void send(answer);
}
