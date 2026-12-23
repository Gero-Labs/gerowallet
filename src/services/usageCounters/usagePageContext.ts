import i18n from '@/plugins/i18n';
import { helpLocale } from '@/api/help.api';
import { walletStore } from '@/stores/walletStore';
import { networkClass, USAGE_CHAINS, type UsageChain, type UsageContext, type UsageLocale, type UsageSurface } from './usageCatalogue';
import { usageBrowser, usageSystem } from './usageEnvironment';
import { usageSource } from './usageSource';
import { usageTraffic } from './usageSwitch';

/** A wallet page's surface: never `worker`. */
export type PageSurface = Exclude<UsageSurface, 'worker'>;

let surface: PageSurface = 'dashboard';

/** Names the page's surface; `dashboard` until a side panel or popup entry says otherwise. */
export function setUsageSurface(next: PageSurface): void {
  surface = next;
}

function walletChain(chain: unknown): UsageChain {
  const key = typeof chain === 'string' ? chain.toLowerCase() : '';
  return (USAGE_CHAINS as readonly string[]).includes(key) && key !== 'none' ? key as UsageChain : 'none';
}

/**
 * The page's coarse context: its surface, the logged wallet's chain and network class, the UI language, the
 * version, the browser and system family, how the screen now shown was reached, and the mark of a test run.
 */
export function usagePageContext(): UsageContext & { surface: PageSurface } {
  const wallet = walletStore.loggedWallet as { chain?: unknown; network?: unknown } | null;
  const traffic = usageTraffic();
  return {
    surface,
    chain: walletChain(wallet?.chain),
    network: networkClass(typeof wallet?.network === 'string' ? wallet.network : ''),
    locale: helpLocale(i18n.locale) as UsageLocale,
    version: chrome.runtime.getManifest().version,
    browser: usageBrowser(),
    os: usageSystem(),
    source: usageSource(),
    ...(traffic ? { traffic } : {}),
  };
}
