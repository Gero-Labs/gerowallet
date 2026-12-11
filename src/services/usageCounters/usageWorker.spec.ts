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
  describe('funnel', () => {
    const step = (type: string, subject?: string): Record<string, unknown> => (subject ? { type, subject } : { type });
    const base = { surface: 'dashboard', chain: 'none', network: 'none', version: '2.9.0', locale: 'en-US' };
    const fresh = (): Record<string, unknown> => report({ chain: 'none', network: 'none' });

    it('funnel sends steps for a new cohort', async () => {
      const { usageWorker } = await load();
      await usageWorker.noteInstall('install');
      await usageWorker.funnel(step('onboarding_start'), fresh());
      await usageWorker.funnel(step('network_chosen', 'cardano'), fresh());
      await usageWorker.funnel(step('hardware_started', 'ledger'), fresh());
      expect(sent()).toEqual([
        { type: 'onboarding_start', ...base },
        { type: 'network_chosen', subject: 'cardano', ...base },
        { type: 'hardware_started', subject: 'ledger', ...base },
      ]);
      expect(sent().some((e) => 'cohort' in e)).toBe(false);
    });

    it('funnel sends nothing for cohort pre', async () => {
      const { usageWorker } = await load();
      await usageWorker.noteInstall('update', '2.8.1');
      await usageWorker.funnel(step('onboarding_start'), fresh());
      await usageWorker.funnel(step('wallet_ready', 'create'), report());
      await usageWorker.funnel(step('first_receive_view'), report());
      await usageWorker.funnel(step('first_send_done'), report());
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('funnel with no state at all (no onInstalled seen) counts as pre', async () => {
      const { usageWorker } = await load();
      await usageWorker.funnel(step('onboarding_start'), fresh());
      await usageWorker.funnel(step('first_send_done'), report());
      expect(fetchMock).not.toHaveBeenCalled();
      expect(state()).toBeUndefined();
    });

    it('steps stop after wallet_ready', async () => {
      const { usageWorker } = await load();
      await usageWorker.noteInstall('install');
      await usageWorker.funnel(step('create_started'), fresh());
      await usageWorker.funnel(step('wallet_ready', 'create'), report());
      await usageWorker.funnel(step('create_started'), fresh());
      await usageWorker.funnel(step('wallet_ready', 'restore'), report());
      expect(sent()).toEqual([
        { type: 'create_started', ...base },
        { type: 'wallet_ready', subject: 'create', surface: 'dashboard', chain: 'cardano', network: 'mainnet', version: '2.9.0', locale: 'en-US' },
      ]);
      expect(state()).toMatchObject({ onboarded: true });
    });

    it('first_send_done is sent once ever', async () => {
      const { usageWorker } = await load();
      await usageWorker.noteInstall('install');
      await usageWorker.funnel(step('wallet_ready', 'create'), report());
      fetchMock.mockClear();
      await usageWorker.funnel(step('first_send_done'), report());
      await usageWorker.funnel(step('first_send_done'), report({ surface: 'sidepanel' }));
      const again = await load();
      await again.usageWorker.funnel(step('first_send_done'), report());
      await again.usageWorker.funnel(step('first_receive_view'), report());
      await again.usageWorker.funnel(step('first_receive_view'), report());
      expect(sent().map((e) => e['type'])).toEqual(['first_send_done', 'first_receive_view']);
      expect(state()).toMatchObject({ once: ['first_send_done', 'first_receive_view'] });
    });

    it('adding a second wallet after onboarding sends nothing from the funnel', async () => {
      const { usageWorker } = await load();
      await usageWorker.noteInstall('install');
      await usageWorker.funnel(step('wallet_ready', 'create'), report());
      fetchMock.mockClear();
      for (const s of [step('onboarding_start'), step('network_chosen', 'bitcoin'), step('restore_started'),
        step('passkey_chosen'), step('wallet_ready', 'restore')]) {
        await usageWorker.funnel(s, report());
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('phrase_backed_up counts after wallet_ready, once ever (a new wallet is backed up after it is made)', async () => {
      const { usageWorker } = await load();
      await usageWorker.noteInstall('install');
      await usageWorker.funnel(step('wallet_ready', 'create'), report());
      fetchMock.mockClear();
      await usageWorker.funnel(step('phrase_backed_up'), report());
      const again = await load();
      await again.usageWorker.funnel(step('phrase_backed_up'), report());
      expect(sent().map((e) => e['type'])).toEqual(['phrase_backed_up']);
    });

    it('wallet_ready with counting off still closes the funnel, so switching on never replays it', async () => {
      const { usageWorker } = await load();
      await usageWorker.noteInstall('install');
      h.switchOn = false;
      await usageWorker.funnel(step('wallet_ready', 'passkey'), report());
      await usageWorker.funnel(step('first_receive_view'), report());
      expect(fetchMock).not.toHaveBeenCalled();
      expect(state()).toMatchObject({ onboarded: true, once: ['first_receive_view'] });
      h.switchOn = true;
      await usageWorker.funnel(step('onboarding_start'), fresh());
      await usageWorker.funnel(step('first_receive_view'), report());
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('a privacy signal in the report blocks the send', async () => {
      const { usageWorker } = await load();
      await usageWorker.noteInstall('install');
      await usageWorker.funnel(step('onboarding_start'), fresh());
      fetchMock.mockClear();
      await usageWorker.funnel(step('create_started'), report({ privacySignal: true }));
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('drops anything that is not a funnel step with its catalogue subject', async () => {
      const { usageWorker } = await load();
      await usageWorker.noteInstall('install');
      for (const bad of [
        step('active_day'), step('feature_done', 'wallet_add'), step('network_chosen', 'ethereum'),
        step('hardware_started'), step('wallet_ready', 'seed'), step('onboarding_start', 'x'),
        { type: 'first_send_done', subject: 'addr1qxyz' }, null, 'onboarding_start',
      ]) await usageWorker.funnel(bad, report());
      await usageWorker.funnel(step('onboarding_start'), report({ chain: 'ethereum' }));
      await usageWorker.funnel(step('wallet_ready', 'create'), null);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(state()).not.toHaveProperty('onboarded');
    });
  });

  describe('error', () => {
    it('sends nothing before a page reported', async () => {
      const { usageWorker } = await load();
      await usageWorker.noteInstall('install');
      await usageWorker.error('sync_stalled');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends the code with the last page report\'s context, no cohort and no message', async () => {
      const { usageWorker } = await load();
      await usageWorker.noteInstall('install');
      await usageWorker.pageOpened(report({ chain: 'midnight', network: 'testnet', locale: 'de-DE' }));
      fetchMock.mockClear();
      await usageWorker.error('sync_stalled');
      expect(sent()).toEqual([{ type: 'error', subject: 'sync_stalled', surface: 'worker', chain: 'midnight', network: 'testnet', version: '2.9.0', locale: 'de-DE' }]);
    });

    it('maps an unknown code to other', async () => {
      const { usageWorker } = await load();
      await usageWorker.pageOpened(report());
      fetchMock.mockClear();
      await usageWorker.error('Refused: addr1qxyz');
      expect(sent().map((e) => e['subject'])).toEqual(['other']);
    });

    it('a privacy signal in the last report or the switch off blocks it', async () => {
      const { usageWorker } = await load();
      await usageWorker.pageOpened(report({ privacySignal: true }));
      await usageWorker.error('login_failed');
      expect(fetchMock).not.toHaveBeenCalled();
      await usageWorker.pageOpened(report());
      fetchMock.mockClear();
      h.switchOn = false;
      vi.setSystemTime(new Date('2026-12-10T09:01:01Z'));
      await usageWorker.error('login_failed');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends one event per code per minute, decided before any store read', async () => {
      const { usageWorker } = await load();
      const { getPrivate } = await import('@/utils/privateStore');
      await usageWorker.pageOpened(report());
      fetchMock.mockClear();
      await usageWorker.error('dapp_sign_refused');
      const reads = vi.mocked(getPrivate).mock.calls.length;
      vi.setSystemTime(new Date('2026-12-10T09:00:59Z'));
      await usageWorker.error('dapp_sign_refused');
      expect(vi.mocked(getPrivate).mock.calls.length).toBe(reads);
      expect(sent().map((e) => e['subject'])).toEqual(['dapp_sign_refused']);
      vi.setSystemTime(new Date('2026-12-10T09:01:00Z'));
      await usageWorker.error('dapp_sign_refused');
      expect(sent().map((e) => e['subject'])).toEqual(['dapp_sign_refused', 'dapp_sign_refused']);
    });

    it('throttles each code on its own', async () => {
      const { usageWorker } = await load();
      await usageWorker.pageOpened(report());
      fetchMock.mockClear();
      await usageWorker.error('dapp_sign_refused');
      await usageWorker.error('sync_stalled');
      await usageWorker.error('dapp_sign_refused');
      await usageWorker.error('sync_stalled');
      expect(sent().map((e) => e['subject'])).toEqual(['dapp_sign_refused', 'sync_stalled']);
    });
  });
});
