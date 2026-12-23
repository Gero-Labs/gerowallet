import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ i18n: { locale: 'us' }, wallet: null as null | { chain: string; network: string } }));
vi.mock('@/plugins/i18n', () => ({ default: h.i18n }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { get loggedWallet() { return h.wallet; } } }));
vi.mock('@/db/gero-db', () => ({ getConfiguration: vi.fn(async () => undefined) }));
vi.mock('@/shared/utils/featureFlagMirror', () => ({ readFeatureFlagMirror: vi.fn(async () => ({})) }));
// The browser and system family come from the browser itself (usageEnvironment.spec.ts covers the reading).
// happy-dom's user agent names the machine the suite runs on, so these specs name a fixed one instead.
vi.mock('./usageEnvironment', () => ({ usageBrowser: () => 'chrome', usageSystem: () => 'windows' }));

type Mod = typeof import('./trackError');
const BACKEND = 'https://backend.test';
let fetchMock: ReturnType<typeof vi.fn>;
async function load(): Promise<Mod> { vi.resetModules(); return import('./trackError'); }
const advance = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  for (let tick = 0; tick < 20; tick++) await Promise.resolve();
};
const sent = (): Array<Record<string, unknown>> => fetchMock.mock.calls.flatMap((c) => (JSON.parse(c[1].body as string) as { events: Array<Record<string, unknown>> }).events);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('VITE_BACKEND_URL', BACKEND);
  vi.stubEnv('MODE', 'production');
  vi.stubEnv('VITE_IS_BETA', '');
  h.wallet = { chain: 'Cardano', network: 'Mainnet' };
  vi.stubGlobal('chrome', { runtime: { getManifest: () => ({ version: '2.9.0' }) } });
  fetchMock = vi.fn().mockResolvedValue({ status: 204 });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('trackError', () => {
  it('sends subject only, no message', async () => {
    const { trackError } = await load();
    trackError('send_submit_failed');
    await advance(2000);
    expect(sent()).toEqual([{
      type: 'error', subject: 'send_submit_failed', surface: 'dashboard', chain: 'cardano', network: 'mainnet', version: '2.9.0', locale: 'en-US',
      browser: 'chrome', os: 'windows',
    }]);
    expect(Object.keys(sent()[0]).sort()).toEqual(['browser', 'chain', 'locale', 'network', 'os', 'subject', 'surface', 'type', 'version']);
  });

  it('maps an unknown code to other', async () => {
    const { trackError } = await load();
    trackError('Insufficient input in transaction');
    trackError('');
    await advance(2000);
    expect(sent().map((e) => e['subject'])).toEqual(['other', 'other']);
  });

  it('never throws, whatever it is handed', async () => {
    const { trackError } = await load();
    expect(() => trackError(new Error('boom') as never)).not.toThrow();
    expect(() => trackError(null as never)).not.toThrow();
    await advance(2000);
    expect(sent().map((e) => e['subject'])).toEqual(['other', 'other']);
  });
});

describe('errorCodeOf', () => {
  it('keeps catalogue codes and maps everything else to other', async () => {
    const { errorCodeOf } = await import('./usageCatalogue');
    expect(errorCodeOf('hw_refused')).toBe('hw_refused');
    expect(errorCodeOf('other')).toBe('other');
    expect(errorCodeOf('toString')).toBe('other');
    expect(errorCodeOf({ code: 'hw_refused' })).toBe('other');
    expect(errorCodeOf(undefined)).toBe('other');
  });
});
