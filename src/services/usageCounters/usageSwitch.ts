/**
 * The one gate every anonymous usage counter (the Help Center's and the app-wide ones) obeys.
 *
 * Nothing is counted unless ALL of these hold: a production build, the user's switch is on, the
 * remote kill switch is not on, a backend is configured, and the browser sends no Do Not Track or
 * Global Privacy Control signal.
 *
 * The switch lives in gero-db (extension-origin IndexedDB), read directly by pages and the worker.
 * The `chrome.storage.local` copy of `geroStore` is never read: a content script can rewrite it.
 */
import { getConfiguration } from '@/db/gero-db';
import { readFeatureFlagMirror } from '@/shared/utils/featureFlagMirror';

export const USAGE_SWITCH_KEY = 'usageCounters';

/** Not a beta and not a development or test build. */
export function isProductionBuild(): boolean {
  return import.meta.env.MODE === 'production' && import.meta.env['VITE_IS_BETA'] !== 'true';
}

/** True when the browser asks not to be tracked (DNT or GPC). Only meaningful in a page. */
export function browserPrivacySignal(): boolean {
  if (typeof navigator === 'undefined') return false;
  const privacy = navigator as Navigator & { globalPrivacyControl?: boolean };
  return privacy.doNotTrack === '1' || privacy.globalPrivacyControl === true;
}

/** The user's switch: on when never written or exactly `true`; a read error counts as off. */
export async function switchOn(): Promise<boolean> {
  try {
    const value = await getConfiguration(USAGE_SWITCH_KEY);
    return value === undefined || value === true;
  } catch {
    return false;
  }
}

/** The remote kill switch (`isUsageCountersEnabled`): on only when the mirrored flag is exactly `false`. */
export async function killSwitchOn(): Promise<boolean> {
  const flags = await readFeatureFlagMirror();
  return flags['isUsageCountersEnabled'] === false;
}

/** `VITE_BACKEND_URL` joined with `path`, or null when it is unset or not http(s). */
export function usageEndpoint(path: string): string | null {
  const base: unknown = import.meta.env['VITE_BACKEND_URL'];
  if (typeof base !== 'string' || !base) return null;
  try {
    const { protocol } = new URL(base);
    if (protocol !== 'https:' && protocol !== 'http:') return null;
  } catch { return null; }
  return `${base.replace(/\/+$/, '')}${path}`;
}

/**
 * May a counter be sent now? Pages pass nothing and the browser's signal is read here; the worker has
 * no such signal of its own and passes the last page report; without one it sends nothing.
 */
export async function usageAllowed(opts: { privacySignal?: boolean } = {}): Promise<boolean> {
  if (!isProductionBuild() || !usageEndpoint('')) return false;
  // A worker has no page to read DNT/GPC from: until a page reports, it counts as blocked.
  const inPage = typeof window !== 'undefined' && typeof document !== 'undefined';
  if (opts.privacySignal === undefined && !inPage) return false;
  if (opts.privacySignal ?? browserPrivacySignal()) return false;
  if (!(await switchOn())) return false;
  return !(await killSwitchOn());
}
