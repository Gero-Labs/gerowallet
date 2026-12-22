import type { UsageBrowser, UsageSystem } from './usageCatalogue';

/**
 * The browser and operating system FAMILY for the anonymous usage counters: one word from a closed list
 * each. Never a version, a device model or the user-agent string, none of which leave this module.
 */

interface UaData { brands?: ReadonlyArray<{ brand?: unknown }>; platform?: unknown }

function uaData(): UaData | undefined {
  return (navigator as Navigator & { userAgentData?: UaData }).userAgentData;
}

/** `brave`, `edge` or `opera` when the browser names itself so; `chrome` for Chrome and whatever presents itself as Chrome. */
export function usageBrowser(): UsageBrowser {
  try {
    if (typeof navigator === 'undefined') return 'other';
    const brands = (uaData()?.brands ?? []).map((entry) => (typeof entry?.brand === 'string' ? entry.brand : ''));
    if (brands.includes('Brave') || (navigator as Navigator & { brave?: unknown }).brave !== undefined) return 'brave';
    if (brands.includes('Microsoft Edge')) return 'edge';
    if (brands.some((brand) => brand.startsWith('Opera'))) return 'opera';
    if (brands.includes('Google Chrome')) return 'chrome';
    if (brands.length > 0) return 'other';
    // No brand list (an older browser): the same families from the user-agent string.
    const agent = typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
    if (/\bEdg\//.test(agent)) return 'edge';
    if (/\bOPR\//.test(agent)) return 'opera';
    return /\bChrome\//.test(agent) ? 'chrome' : 'other';
  } catch { return 'other'; }
}

export function usageSystem(): UsageSystem {
  try {
    if (typeof navigator === 'undefined') return 'other';
    const platform = uaData()?.platform;
    const named = typeof platform === 'string' && platform ? platform : typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
    if (/android/i.test(named)) return 'android';
    if (/chrom(e|ium) ?os|\bCrOS\b/i.test(named)) return 'chromeos';
    if (/windows/i.test(named)) return 'windows';
    if (/mac ?os|macintosh/i.test(named)) return 'macos';
    return /linux/i.test(named) ? 'linux' : 'other';
  } catch { return 'other'; }
}
