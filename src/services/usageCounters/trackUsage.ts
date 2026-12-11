import i18n from '@/plugins/i18n';
import { helpLocale } from '@/api/help.api';
import { walletStore } from '@/stores/walletStore';
import { debugLog } from '@/utils/debug';
import { createBeaconQueue } from './beaconQueue';
import {
  networkClass, toUsageWire, USAGE_CHAINS,
  type UsageChain, type UsageContext, type UsageEventInput, type UsageLocale, type UsageSurface, type UsageWireEvent,
} from './usageCatalogue';
import { browserPrivacySignal, usageAllowed, usageEndpoint } from './usageSwitch';

/**
 * Anonymous app-wide usage counters from a page (gero-backend `POST /api/usage/events`). Each event is
 * a catalogue type and one allow-listed subject plus coarse context: surface, chain, mainnet or
 * testnet, language and version. No identifier of any kind. Fire and forget: never throws, never waits.
 */

const queue = createBeaconQueue<UsageWireEvent>({ path: '/api/usage/events', allowed: usageAllowed });
const once = new Set<string>();
let surface: Exclude<UsageSurface, 'worker'> = 'dashboard';

/** Names the page's surface; `dashboard` until a side panel or popup entry says otherwise. */
export function setUsageSurface(next: Exclude<UsageSurface, 'worker'>): void {
  surface = next;
}

function walletChain(chain: unknown): UsageChain {
  const key = typeof chain === 'string' ? chain.toLowerCase() : '';
  return (USAGE_CHAINS as readonly string[]).includes(key) && key !== 'none' ? key as UsageChain : 'none';
}

function pageContext(): UsageContext {
  const wallet = walletStore.loggedWallet as { chain?: unknown; network?: unknown } | null;
  const network = typeof wallet?.network === 'string' ? wallet.network.toLowerCase() : '';
  return {
    surface,
    chain: walletChain(wallet?.chain),
    network: networkClass(network),
    locale: helpLocale(i18n.locale) as UsageLocale,
    version: chrome.runtime.getManifest().version,
  };
}

/** Counts one anonymous event. Never throws and never waits for the network. */
export function trackUsage(event: UsageEventInput): void {
  try {
    if (browserPrivacySignal() || !usageEndpoint('')) return;
    const wire = toUsageWire(event, pageContext());
    if (wire) queue.push(wire);
  } catch { debugLog('usage counters: event dropped'); }
}

/** As `trackUsage`, once per page lifetime for each `type:subject`. */
export function trackUsageOnce(event: UsageEventInput): void {
  const key = `${event.type}:${event.subject ?? ''}`;
  if (once.has(key)) return;
  once.add(key);
  trackUsage(event);
}
