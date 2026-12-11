import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  switchOn: true,
}));

vi.mock('@/utils/privateStore', () => ({
  getPrivate: vi.fn(async (key: string) => structuredClone(h.store.get(key))),
  setPrivate: vi.fn(async (key: string, value: unknown) => { h.store.set(key, structuredClone(value)); }),
}));
vi.mock('./usageSwitch', () => ({
  usageAllowed: vi.fn(async (opts: { privacySignal?: boolean } = {}) => opts.privacySignal === false && h.switchOn),
  usageEndpoint: (path: string) => `https://backend.test${path}`,
}));

type Mod = typeof import('./usageWorker');
let fetchMock: ReturnType<typeof vi.fn>;
async function load(): Promise<Mod> { vi.resetModules(); return import('./usageWorker'); }
const sent = (): Array<Record<string, unknown>> => fetchMock.mock.calls.flatMap((c) => (JSON.parse(c[1].body as string) as { events: Array<Record<string, unknown>> }).events);
const report = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  surface: 'dashboard', chain: 'cardano', network: 'mainnet', locale: 'en-US', privacySignal: false, ...over,
});
const state = (): Record<string, unknown> | undefined => h.store.get('usage:state') as Record<string, unknown> | undefined;

beforeEach(() => {
  h.store.clear();
  h.switchOn = true;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-10T09:00:00Z'));
  vi.stubGlobal('chrome', { runtime: { getManifest: () => ({ version: '2.9.0' }) } });
  fetchMock = vi.fn().mockResolvedValue({ status: 204 });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('usageWorker', () => {
  it('install then first page open sends installed and three pings with cohort 2026-W50', async () => {
    const { usageWorker } = await load();
    await usageWorker.noteInstall('install');
    expect(fetchMock).not.toHaveBeenCalled();
    await usageWorker.pageOpened(report());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://backend.test/api/usage/events');
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit' });
    const base = { surface: 'worker', chain: 'cardano', network: 'mainnet', version: '2.9.0', locale: 'en-US' };
    expect(sent()).toEqual([
      { type: 'installed', ...base },
      { type: 'active_day', ...base, cohort: '2026-W50' },
      { type: 'active_week', ...base, cohort: '2026-W50' },
      { type: 'active_month', ...base, cohort: '2026-W50' },
    ]);
    expect(state()).toMatchObject({ cohort: '2026-W50', pending: [], privacySignal: false, last: { day: '2026-12-10', week: '2026-W50', month: '2026-12' } });
  });

  it('two pageOpened calls at once on a new day send one active_day', async () => {
    const { usageWorker } = await load();
    await usageWorker.noteInstall('install');
    await usageWorker.pageOpened(report());
    fetchMock.mockClear();
    vi.setSystemTime(new Date('2026-12-11T09:00:00Z'));
    await Promise.all([usageWorker.pageOpened(report()), usageWorker.pageOpened(report({ surface: 'sidepanel' }))]);
    expect(sent().map((e) => e['type'])).toEqual(['active_day']);
  });

  it('first page reports DNT: pending installed is dropped and never sent later', async () => {
    const { usageWorker } = await load();
    await usageWorker.noteInstall('install');
    await usageWorker.pageOpened(report({ privacySignal: true }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ privacySignal: true, pending: [] });
    vi.setSystemTime(new Date('2026-12-11T09:00:00Z'));
    await usageWorker.pageOpened(report());
    expect(sent().map((e) => e['type'])).toEqual(['active_day']);
  });

  it('update without state sets cohort pre and sends updated', async () => {
    const { usageWorker } = await load();
    await usageWorker.noteInstall('update', '2.8.1');
    expect(state()).toMatchObject({ cohort: 'pre', pending: [{ type: 'updated' }] });
    await usageWorker.pageOpened(report({ chain: 'bitcoin', network: 'testnet', locale: 'de-DE' }));
    expect(sent()[0]).toEqual({ type: 'updated', surface: 'worker', chain: 'bitcoin', network: 'testnet', version: '2.9.0', locale: 'de-DE' });
    expect(sent().slice(1).map((e) => e['cohort'])).toEqual(['pre', 'pre', 'pre']);
  });

  it('update keeps an existing cohort', async () => {
    const { usageWorker } = await load();
    await usageWorker.noteInstall('install');
    vi.setSystemTime(new Date('2027-02-01T09:00:00Z'));
    await usageWorker.noteInstall('update', '2.8.1');
    expect(state()).toMatchObject({ cohort: '2026-W50', pending: [{ type: 'installed' }, { type: 'updated' }] });
  });

  it('an update to the same version is not an update', async () => {
    const { usageWorker } = await load();
    await usageWorker.noteInstall('update', '2.9.0');
    expect(state()).toMatchObject({ cohort: 'pre', pending: [] });
  });

  it('other install reasons record nothing', async () => {
    const { usageWorker } = await load();
    await usageWorker.noteInstall('chrome_update');
    await usageWorker.noteInstall('shared_module_update');
    expect(state()).toBeUndefined();
  });

  it('worker start alone sends nothing', async () => {
    const { usageWorker } = await load();
    await usageWorker.noteInstall('update', '2.8.1');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('switch off: nothing sent, last still advances', async () => {
    const { usageWorker } = await load();
    h.switchOn = false;
    await usageWorker.noteInstall('install');
    await usageWorker.pageOpened(report());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ pending: [], last: { day: '2026-12-10', week: '2026-W50', month: '2026-12' } });
    h.switchOn = true;
    await usageWorker.pageOpened(report());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('drops a report with any field outside the catalogue', async () => {
    const { usageWorker } = await load();
    await usageWorker.noteInstall('install');
    for (const bad of [
      report({ surface: 'worker' }), report({ chain: 'ethereum' }), report({ network: 'preprod' }),
      report({ locale: 'fr-FR' }), report({ privacySignal: 'no' }), report({ privacySignal: undefined }), null, 'x',
    ]) await usageWorker.pageOpened(bad);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state()).toEqual({ cohort: '2026-W50', pending: [{ type: 'installed' }] });
  });

  it('a failed send is swallowed and not retried', async () => {
    const { usageWorker } = await load();
    fetchMock.mockRejectedValue(new Error('offline'));
    await usageWorker.noteInstall('install');
    await expect(usageWorker.pageOpened(report())).resolves.toBeUndefined();
    await usageWorker.pageOpened(report());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('install and page open racing still send installed once', async () => {
    const { usageWorker } = await load();
    await Promise.all([usageWorker.noteInstall('install'), usageWorker.pageOpened(report()), usageWorker.pageOpened(report())]);
    expect(sent().map((e) => e['type'])).toEqual(['installed', 'active_day', 'active_week', 'active_month']);
  });
});
