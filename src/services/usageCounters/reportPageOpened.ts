import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { debugLog } from '@/utils/debug';
import { usagePageContext } from './usagePageContext';
import { pageMayNotCount } from './usageSwitch';
import type { PageOpenedReport } from './usageWorker';

/**
 * What a page tells the worker about itself: the closed-list context, and under `privacySignal` whether the
 * page may be counted at all (Do Not Track, Global Privacy Control, a browser driven by a test tool), which
 * the worker cannot read itself. No version (the worker reads its own).
 */
export function pageReport(): PageOpenedReport {
  const { surface, chain, network, locale, browser, os } = usagePageContext();
  return { surface, chain, network, locale, browser, os, privacySignal: pageMayNotCount() };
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
