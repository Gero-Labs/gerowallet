import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { debugLog } from '@/utils/debug';
import {
  FUNNEL_TYPES, HARDWARE, NETWORK_CHOSEN_CHAINS,
  type HardwareKind, type UsageEventInput,
} from './usageCatalogue';
import { pageReport } from './reportPageOpened';

type FunnelType = (typeof FUNNEL_TYPES)[number];
type FunnelWithSubject = Extract<UsageEventInput, { type: 'network_chosen' | 'hardware_started' | 'wallet_ready' }>;

/** A funnel step: one of `FUNNEL_TYPES` with the subject the catalogue allows for it. */
export type FunnelEvent = FunnelWithSubject | { type: Exclude<FunnelType, FunnelWithSubject['type']>; subject?: undefined };

const FUNNEL_SET: ReadonlySet<string> = new Set(FUNNEL_TYPES);
const seen = new Set<string>();

/**
 * Onboarding funnel step (spec section 4). Sent once per page lifetime for each `type:subject`, to the
 * worker, which alone decides whether it counts: new installs only (cohort not `pre`), each step type
 * once per install and only until the first `wallet_ready`, `first_*` once ever. The page's own memory
 * only saves messages; the worker's is the one that lasts. The worker also honours the switch and the privacy
 * signal carried in the report; it is told even when that blocks the send, so `wallet_ready` still
 * closes the funnel. Fire and forget: never throws.
 */
export function trackFunnel(event: FunnelEvent): void {
  try {
    if (!FUNNEL_SET.has(event.type)) return;
    const key = `${event.type}:${event.subject ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    const step = event.subject === undefined ? { type: event.type } : { type: event.type, subject: event.subject };
    void Promise.resolve(Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.USAGE_FUNNEL,
      data: { event: step, report: pageReport() },
    })).catch(() => { debugLog('usage counters: funnel step not delivered'); });
  } catch { debugLog('usage counters: funnel step not sent'); }
}

/** `network_chosen` for a network's blockchain (`Cardano`, `Bitcoin`, ...); anything else is not counted. */
export function trackNetworkChosen(blockchain: unknown): void {
  const chain = typeof blockchain === 'string' ? blockchain.toLowerCase() : '';
  const subject = NETWORK_CHOSEN_CHAINS.find((c) => c === chain);
  if (subject) trackFunnel({ type: 'network_chosen', subject });
}

/** `hardware_started` for a wallet type (`Ledger`, `Trezor`, `Keystone`); anything else is not counted. */
export function trackHardwareStarted(walletType: unknown): void {
  const kind = typeof walletType === 'string' ? walletType.toLowerCase() : '';
  const subject = HARDWARE.find((h): h is HardwareKind => h === kind);
  if (subject) trackFunnel({ type: 'hardware_started', subject });
}
