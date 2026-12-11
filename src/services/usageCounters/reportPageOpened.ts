import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { debugLog } from '@/utils/debug';
import { usagePageContext } from './usagePageContext';
import { browserPrivacySignal } from './usageSwitch';

/**
 * Tells the worker a wallet page was opened (spec section 3: only a page opening is activity) and what
 * the browser's Do Not Track / Global Privacy Control say, which the worker cannot read itself. Carries
 * only the closed-list context, no version (the worker reads its own). Fire and forget: never throws.
 */
export function reportPageOpened(): void {
  try {
    const { surface, chain, network, locale } = usagePageContext();
    void Promise.resolve(Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.USAGE_PAGE_OPENED,
      data: { surface, chain, network, locale, privacySignal: browserPrivacySignal() },
    })).catch(() => { debugLog('usage counters: page report not delivered'); });
  } catch { debugLog('usage counters: page report not sent'); }
}
