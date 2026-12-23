import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  stored: undefined as unknown,
  throws: false,
  mirror: {} as Record<string, unknown>,
}));

vi.mock('@/db/gero-db', () => ({
  getConfiguration: vi.fn(async (key: string) => {
    if (h.throws) throw new Error('indexeddb unavailable');
    expect(key).toBe('usageCounters');
    return h.stored;
  }),
}));
vi.mock('@/shared/utils/featureFlagMirror', () => ({
  readFeatureFlagMirror: vi.fn(async () => h.mirror),
}));

import { USAGE_SWITCH_KEY, automatedBrowser, killSwitchOn, pageMayNotCount, switchOn, usageAllowed, usageEndpoint } from './usageSwitch';

function setNavigator(values: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(navigator, key, { configurable: true, get: () => value });
  }
}

beforeEach(() => {
  h.stored = undefined;
  h.throws = false;
  h.mirror = {};
  vi.stubEnv('MODE', 'production');
  vi.stubEnv('VITE_IS_BETA', '');
  vi.stubEnv('VITE_BACKEND_URL', 'https://backend.test');
  setNavigator({ doNotTrack: null, globalPrivacyControl: undefined, webdriver: false });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the switch (gero-db)', () => {
  it('uses the usageCounters config key', () => {
    expect(USAGE_SWITCH_KEY).toBe('usageCounters');
  });
  it('on by default when never written', async () => {
    expect(await switchOn()).toBe(true);
    expect(await usageAllowed()).toBe(true);
  });
  it('on when stored true', async () => {
    h.stored = true;
    expect(await switchOn()).toBe(true);
  });
  it('off when stored false', async () => {
    h.stored = false;
    expect(await switchOn()).toBe(false);
    expect(await usageAllowed()).toBe(false);
  });
  it("off when stored 'true' (string)", async () => {
    h.stored = 'true';
    expect(await switchOn()).toBe(false);
  });
  it('off when gero-db read throws', async () => {
    h.throws = true;
    expect(await switchOn()).toBe(false);
    expect(await usageAllowed()).toBe(false);
  });
  it('ignores chrome.storage.local', async () => {
    h.stored = false;
    vi.stubGlobal('chrome', { storage: { local: { get: vi.fn((_k: string, cb: (r: unknown) => void) => cb({ geroStore: { config: { usageCounters: true } } })) } } });
    expect(await usageAllowed()).toBe(false);
  });
});

describe('the build', () => {
  it('off in a beta build', async () => {
    vi.stubEnv('VITE_IS_BETA', 'true');
    expect(await usageAllowed()).toBe(false);
  });
  it('off in development mode', async () => {
    vi.stubEnv('MODE', 'development');
    expect(await usageAllowed()).toBe(false);
  });
  it('off when no backend is configured', async () => {
    vi.stubEnv('VITE_BACKEND_URL', '');
    expect(await usageAllowed()).toBe(false);
  });
  it('builds the endpoint from the backend URL', () => {
    expect(usageEndpoint('/api/usage/events')).toBe('https://backend.test/api/usage/events');
    vi.stubEnv('VITE_BACKEND_URL', 'ftp://x');
    expect(usageEndpoint('/api/usage/events')).toBeNull();
  });
});

describe('the kill switch', () => {
  it('off when the flag mirror says isUsageCountersEnabled false', async () => {
    h.mirror = { isUsageCountersEnabled: false };
    expect(await killSwitchOn()).toBe(true);
    expect(await usageAllowed()).toBe(false);
  });
  it('on when the mirror is empty', async () => {
    expect(await killSwitchOn()).toBe(false);
    expect(await usageAllowed()).toBe(true);
  });
  it('only an explicit false counts', async () => {
    h.mirror = { isUsageCountersEnabled: 'false' };
    expect(await killSwitchOn()).toBe(false);
  });
});

describe('browser privacy signals', () => {
  it("off when DNT is '1'", async () => {
    setNavigator({ doNotTrack: '1' });
    expect(await usageAllowed()).toBe(false);
  });
  it('off when GPC is true', async () => {
    setNavigator({ globalPrivacyControl: true });
    expect(await usageAllowed()).toBe(false);
  });
  it('the worker passes the last page report instead', async () => {
    expect(await usageAllowed({ privacySignal: true })).toBe(false);
    setNavigator({ doNotTrack: '1' });
    expect(await usageAllowed({ privacySignal: false })).toBe(true);
  });

  it('in the worker (no window or document) is blocked until a page has reported', async () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('document', undefined);
    expect(await usageAllowed()).toBe(false);
  });
  it('in the worker a reported privacySignal false still allows', async () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('document', undefined);
    expect(await usageAllowed({ privacySignal: false })).toBe(true);
    expect(await usageAllowed({ privacySignal: true })).toBe(false);
  });
});

describe('a browser driven by a test tool', () => {
  it('is off: a test run of a production build is not a person using the wallet', async () => {
    setNavigator({ webdriver: true });
    expect(automatedBrowser()).toBe(true);
    expect(pageMayNotCount()).toBe(true);
    expect(await usageAllowed()).toBe(false);
  });
  it('only an exact true counts as automation', async () => {
    for (const value of [false, undefined, null, 'true', 1]) {
      setNavigator({ webdriver: value });
      expect(automatedBrowser()).toBe(false);
      expect(await usageAllowed()).toBe(true);
    }
  });
  it('reaches the worker in the page report, like the privacy signals', async () => {
    setNavigator({ webdriver: true });
    // What reportPageOpened sends as `privacySignal`, and what the worker then passes back in.
    expect(await usageAllowed({ privacySignal: pageMayNotCount() })).toBe(false);
  });
  it('is not automation where there is no navigator', () => {
    vi.stubGlobal('navigator', undefined);
    expect(automatedBrowser()).toBe(false);
    expect(pageMayNotCount()).toBe(false);
  });
});
