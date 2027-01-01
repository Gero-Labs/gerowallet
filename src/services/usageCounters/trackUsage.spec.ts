import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ i18n: { locale: 'us' }, wallet: null as null | { chain: string; network: string } }));
vi.mock('@/plugins/i18n', () => ({ default: h.i18n }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { get loggedWallet() { return h.wallet; } } }));
vi.mock('@/db/gero-db', () => ({ getConfiguration: vi.fn(async () => undefined) }));
vi.mock('@/shared/utils/featureFlagMirror', () => ({ readFeatureFlagMirror: vi.fn(async () => ({})) }));
// The browser and system family come from the browser itself (usageEnvironment.spec.ts covers the reading).
// happy-dom's user agent names the machine the suite runs on, so these specs name a fixed one instead.
vi.mock('./usageEnvironment', () => ({ usageBrowser: () => 'chrome', usageSystem: () => 'windows' }));

type Mod = typeof import('./trackUsage');
const BACKEND = 'https://backend.test';
let fetchMock: ReturnType<typeof vi.fn>;
async function load(): Promise<Mod> { vi.resetModules(); return import('./trackUsage'); }
const settle = async (): Promise<void> => { for (let tick = 0; tick < 20; tick++) await Promise.resolve(); };
const advance = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); await settle(); };
const sent = (): Array<Record<string, unknown>> => fetchMock.mock.calls.flatMap((c) => (JSON.parse(c[1].body as string) as { events: Array<Record<string, unknown>> }).events);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('VITE_BACKEND_URL', BACKEND);
  vi.stubEnv('MODE', 'production');
  vi.stubEnv('VITE_IS_BETA', '');
  h.i18n.locale = 'de';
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

describe('trackUsage', () => {
  it('sends an allowed feature event with the page context', async () => {
    const { trackUsage, setUsageSurface } = await load();
    setUsageSurface('sidepanel');
    trackUsage({ type: 'feature_open', subject: 'swap' });
    await advance(2000);
    expect(sent()).toEqual([{
      type: 'feature_open', subject: 'swap', surface: 'sidepanel', chain: 'cardano', network: 'mainnet', version: '2.9.0', locale: 'de-DE',
      browser: 'chrome', os: 'windows', source: 'direct',
    }]);
  });

  it('maps testnets and a missing wallet', async () => {
    const { trackUsage } = await load();
    h.wallet = { chain: 'Cardano', network: 'Preprod' };
    trackUsage({ type: 'feature_open', subject: 'swap' });
    h.wallet = null;
    trackUsage({ type: 'feature_open', subject: 'swap' });
    await advance(2000);
    expect(sent().map((e) => [e['surface'], e['chain'], e['network']])).toEqual([['dashboard', 'cardano', 'testnet'], ['dashboard', 'none', 'none']]);
  });

  it('drops an invalid event', async () => {
    const { trackUsage } = await load();
    trackUsage({ type: 'feature_open', subject: 'not-a-feature' } as never);
    await advance(2000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('counts every call: an open is counted per opening, by the caller', async () => {
    const { trackUsage } = await load();
    trackUsage({ type: 'feature_open', subject: 'swap' });
    trackUsage({ type: 'feature_open', subject: 'swap' });
    await advance(2000);
    expect(sent().map((e) => e['subject'])).toEqual(['swap', 'swap']);
  });

  it('marks every event as a test run when a test tool drives the browser, and no event otherwise', async () => {
    const { trackUsage } = await load();
    trackUsage({ type: 'feature_open', subject: 'swap' });
    Object.defineProperty(navigator, 'webdriver', { configurable: true, get: () => true });
    trackUsage({ type: 'feature_open', subject: 'swap' });
    trackUsage({ type: 'feature_done', subject: 'send' });
    trackUsage({ type: 'error', subject: 'other' });
    await advance(2000);
    expect(sent().map((e) => [e['type'], e['traffic']])).toEqual([
      ['feature_open', undefined], ['feature_open', 'test'], ['feature_done', 'test'], ['error', 'test'],
    ]);
    expect(sent()[0]).not.toHaveProperty('traffic');
  });

  it('says how the screen was reached on a feature open and done, and on nothing else', async () => {
    const { trackUsage } = await load();
    const { markUsageSource, installUsageSource } = await import('./usageSource');
    const { createMemoryHistory, createRouter } = await import('vue-router');
    const page = { render: () => null };
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: page }, { path: '/help', component: page }] });
    installUsageSource(router);
    await router.push('/');
    markUsageSource('menu');
    await router.push('/help');
    trackUsage({ type: 'feature_open', subject: 'help_open' });
    trackUsage({ type: 'feature_done', subject: 'send' });
    trackUsage({ type: 'error', subject: 'other' });
    await advance(2000);
    expect(sent().map((e) => [e['type'], e['source']])).toEqual([['feature_open', 'menu'], ['feature_done', 'menu'], ['error', undefined]]);
  });

  it('never throws', async () => {
    const { trackUsage } = await load();
    expect(() => trackUsage(null as never)).not.toThrow();
  });
});
