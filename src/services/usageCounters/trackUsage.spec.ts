import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ i18n: { locale: 'us' }, wallet: null as null | { chain: string; network: string } }));
vi.mock('@/plugins/i18n', () => ({ default: h.i18n }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { get loggedWallet() { return h.wallet; } } }));
vi.mock('@/db/gero-db', () => ({ getConfiguration: vi.fn(async () => undefined) }));
vi.mock('@/shared/utils/featureFlagMirror', () => ({ readFeatureFlagMirror: vi.fn(async () => ({})) }));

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
    expect(sent()).toEqual([{ type: 'feature_open', subject: 'swap', surface: 'sidepanel', chain: 'cardano', network: 'mainnet', version: '2.9.0', locale: 'de-DE' }]);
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

  it('trackUsageOnce sends a step once per page', async () => {
    const { trackUsageOnce } = await load();
    trackUsageOnce({ type: 'feature_open', subject: 'swap' });
    trackUsageOnce({ type: 'feature_open', subject: 'swap' });
    trackUsageOnce({ type: 'onboarding_start' });
    trackUsageOnce({ type: 'onboarding_start' });
    await advance(2000);
    expect(sent().map((e) => e['type'])).toEqual(['feature_open', 'onboarding_start']);
  });

  it('trackUsageOnce keeps the step when the event could not be queued', async () => {
    const { trackUsageOnce } = await load();
    vi.stubGlobal('chrome', { runtime: { getManifest: () => ({ version: '2.9.0-beta.1' }) } });
    trackUsageOnce({ type: 'onboarding_start' });
    vi.stubGlobal('chrome', { runtime: { getManifest: () => ({ version: '2.9.0' }) } });
    trackUsageOnce({ type: 'onboarding_start' });
    await advance(2000);
    expect(sent().map((e) => e['type'])).toEqual(['onboarding_start']);
  });

  it('trackUsageOnce never throws', async () => {
    const { trackUsageOnce } = await load();
    expect(() => trackUsageOnce(null as never)).not.toThrow();
  });
});
