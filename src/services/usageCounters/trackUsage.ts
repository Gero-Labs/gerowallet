import { debugLog } from '@/utils/debug';
import { createBeaconQueue } from './beaconQueue';
import { toUsageWire, type UsageEventInput, type UsageWireEvent } from './usageCatalogue';
import { usagePageContext } from './usagePageContext';
import { browserPrivacySignal, usageAllowed, usageEndpoint } from './usageSwitch';

export { setUsageSurface } from './usagePageContext';

/**
 * Anonymous app-wide usage counters from a page (gero-backend `POST /api/usage/events`). Each event is
 * a catalogue type and one allow-listed subject plus coarse context: surface, chain, mainnet or
 * testnet, language and version. No identifier of any kind. Fire and forget: never throws, never waits.
 */

const queue = createBeaconQueue<UsageWireEvent>({ path: '/api/usage/events', allowed: usageAllowed });
const once = new Set<string>();

/** Queues the event; true only when it was valid and queued. */
function enqueue(event: UsageEventInput): boolean {
  if (browserPrivacySignal() || !usageEndpoint('')) return false;
  const wire = toUsageWire(event, usagePageContext());
  if (!wire) return false;
  queue.push(wire);
  return true;
}

/** Counts one anonymous event. Never throws and never waits for the network. */
export function trackUsage(event: UsageEventInput): void {
  try {
    enqueue(event);
  } catch { debugLog('usage counters: event dropped'); }
}

/** As `trackUsage`, once per page lifetime for each `type:subject`; a step that was not queued stays open. */
export function trackUsageOnce(event: UsageEventInput): void {
  try {
    const key = `${event.type}:${event.subject ?? ''}`;
    if (once.has(key)) return;
    if (enqueue(event)) once.add(key);
  } catch { debugLog('usage counters: event dropped'); }
}
