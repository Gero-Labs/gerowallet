import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { debugLog } from '@/utils/debug';
import { usagePageContext } from './usagePageContext';
import { browserPrivacySignal } from './usageSwitch';
import type { PageOpenedReport } from './usageWorker';

/**
 * What a page tells the worker about itself: the closed-list context, the browser's Do Not Track /
 * Global Privacy Control, and whether this is a test run (`traffic`). The worker can read none of the
 * browser's signals itself. No version (the worker reads its own).
 */
export function pageReport(): PageOpenedReport {
  const { surface, chain, network, locale, browser, os, traffic } = usagePageContext();
  return { surface, chain, network, locale, browser, os, privacySignal: browserPrivacySignal(), ...(traffic ? { traffic } : {}) };
}

/**
 * Tells the worker a wallet page was opened (spec section 3: only a page opening is activity).
 * Fire and forget: never throws.
 */
export function reportPageOpened(): void {
  try {
    void Promise.resolve(Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.USAGE_PAGE_OPENED,
      data: pageReport(),
    })).catch(() => { debugLog('usage counters: page report not delivered'); });
  } catch { debugLog('usage counters: page report not sent'); }
}
