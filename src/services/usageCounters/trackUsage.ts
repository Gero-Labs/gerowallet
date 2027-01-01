import { debugLog } from '@/utils/debug';
import { noteRatingSuccess } from '@/services/ratingPrompt/ratingPromptClient';
import { RATING_SUCCESS_FEATURES } from '@/services/ratingPrompt/ratingPrompt';
import { createBeaconQueue } from './beaconQueue';
import { toUsageWire, type UsageEventInput, type UsageWireEvent } from './usageCatalogue';
import { usagePageContext } from './usagePageContext';
import { browserPrivacySignal, usageAllowed, usageEndpoint } from './usageSwitch';

export { setUsageSurface } from './usagePageContext';

/**
 * Anonymous app-wide usage counters from a page (gero-backend `POST /api/usage/events`). Each event is
 * a catalogue type and one allow-listed subject plus coarse context: surface, chain, mainnet or
 * testnet, language, version, browser and system family, and for a feature how its screen was reached.
 * A test run's events also say that they are a test's. No identifier of any kind. Fire and forget: never throws, never waits.
 */

const queue = createBeaconQueue<UsageWireEvent>({ path: '/api/usage/events', allowed: usageAllowed });

/**
 * Counts one anonymous event. Never throws and never waits for the network. A feature's open is
 * counted at each closed-to-open change of its dialog, sheet or page, so it has the unit of its done.
 */
export function trackUsage(event: UsageEventInput): void {
  try {
    // A feature that worked counts toward the rating prompt (ratingPrompt.ts). Local only and sent
    // nowhere, so it does not wait on the counters' switch or the browser's privacy signals.
    if (event.type === 'feature_done' && RATING_SUCCESS_FEATURES.has(event.subject)) noteRatingSuccess();
    if (browserPrivacySignal() || !usageEndpoint('')) return;
    const wire = toUsageWire(event, usagePageContext());
    if (wire) queue.push(wire);
  } catch { debugLog('usage counters: event dropped'); }
}
