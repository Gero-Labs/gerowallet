import { afterEach, describe, expect, it, vi } from 'vitest';
import { USAGE_BROWSERS, USAGE_SYSTEMS } from './usageCatalogue';
import { usageBrowser, usageSystem } from './usageEnvironment';

const brands = (...names: string[]): { brands: Array<{ brand: string; version: string }> } =>
  ({ brands: [{ brand: 'Not)A;Brand', version: '8' }, { brand: 'Chromium', version: '140' }, ...names.map((brand) => ({ brand, version: '140' }))] });
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

afterEach(() => { vi.unstubAllGlobals(); });

describe('usageBrowser', () => {
  it('reads the family from the browser brand list', () => {
    const cases: Array<[string[], string]> = [
      [['Google Chrome'], 'chrome'], [['Microsoft Edge'], 'edge'], [['Brave'], 'brave'], [['Opera'], 'opera'], [['Opera GX'], 'opera'],
      [[], 'other'], [['Vivaldi'], 'other'],
    ];
    for (const [names, family] of cases) {
      vi.stubGlobal('navigator', { userAgentData: brands(...names), userAgent: CHROME_UA });
      expect(usageBrowser()).toBe(family);
    }
  });

  it('knows Brave by its own object when the brand list does not name it', () => {
    vi.stubGlobal('navigator', { userAgentData: brands('Google Chrome'), brave: {}, userAgent: CHROME_UA });
    expect(usageBrowser()).toBe('brave');
  });

  it('falls back to the user-agent string when there is no brand list', () => {
    vi.stubGlobal('navigator', { userAgent: CHROME_UA });
    expect(usageBrowser()).toBe('chrome');
    vi.stubGlobal('navigator', { userAgent: `${CHROME_UA} Edg/140.0.0.0` });
    expect(usageBrowser()).toBe('edge');
    vi.stubGlobal('navigator', { userAgent: `${CHROME_UA} OPR/120.0.0.0` });
    expect(usageBrowser()).toBe('opera');
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0' });
    expect(usageBrowser()).toBe('other');
  });

  it('answers other, never a throw, for anything unreadable', () => {
    for (const odd of [{}, { userAgentData: null }, { userAgentData: { brands: 'x' } }, { userAgentData: { brands: [null, 7, { brand: 7 }] } }, { userAgent: 7 }]) {
      vi.stubGlobal('navigator', odd);
      expect(USAGE_BROWSERS).toContain(usageBrowser());
    }
    vi.stubGlobal('navigator', undefined);
    expect(usageBrowser()).toBe('other');
  });
});

describe('usageSystem', () => {
  it('reads the family from the platform name', () => {
    const cases: Array<[string, string]> = [
      ['Windows', 'windows'], ['macOS', 'macos'], ['Linux', 'linux'], ['Chrome OS', 'chromeos'], ['Chromium OS', 'chromeos'], ['Android', 'android'],
      ['Fuchsia', 'other'],
    ];
    for (const [platform, family] of cases) {
      vi.stubGlobal('navigator', { userAgentData: { platform }, userAgent: CHROME_UA });
      expect(usageSystem()).toBe(family);
    }
  });

  it('falls back to the user-agent string when there is no platform name', () => {
    const cases: Array<[string, string]> = [
      [CHROME_UA, 'windows'],
      ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', 'macos'],
      ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', 'linux'],
      ['Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', 'chromeos'],
      ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36', 'android'],
      ['', 'other'],
    ];
    for (const [userAgent, family] of cases) {
      vi.stubGlobal('navigator', { userAgent });
      expect(usageSystem()).toBe(family);
    }
  });

  it('answers other, never a throw, for anything unreadable', () => {
    for (const odd of [{}, { userAgentData: null }, { userAgentData: { platform: 7 } }, { userAgent: 7 }]) {
      vi.stubGlobal('navigator', odd);
      expect(USAGE_SYSTEMS).toContain(usageSystem());
    }
    vi.stubGlobal('navigator', undefined);
    expect(usageSystem()).toBe('other');
  });
});
