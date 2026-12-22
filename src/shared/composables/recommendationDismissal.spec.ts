import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/plugins/snackbar', () => ({ default: { showAction: vi.fn(), setError: vi.fn() } }));

const pool = 'gero.recommendedPool.hidden.v1';
const drep = 'gero.recommendedDRep.hidden.v1';
const listeners = new Set<(changes: Record<string, { newValue?: boolean }>, area: string) => void>();
let stored: Record<string, boolean>;
const session = {
  get: vi.fn(async () => ({ ...stored })),
  set: vi.fn(async (changes: Record<string, boolean>) => {
    Object.assign(stored, changes);
    const event = Object.fromEntries(Object.entries(changes).map(([key, newValue]) => [key, { newValue }]));
    for (const listener of listeners) listener(event, 'session');
  }),
};

// Each extension page has its own module instance, with the same Chrome storage.
async function openPage() {
  vi.resetModules();
  return import('./recommendationDismissal');
}

beforeEach(() => {
  stored = {};
  localStorage.clear();
  vi.clearAllMocks();
  vi.stubGlobal('chrome', { storage: { session, onChanged: { addListener: listener => listeners.add(listener) } } });
});

afterEach(() => {
  listeners.clear();
  vi.unstubAllGlobals();
});

describe('recommendation dismissal', () => {
  it('shares X across the panel and dashboard, including a newly opened tab, until restart', async () => {
    const dashboard = await openPage();
    const panel = await openPage();
    expect(panel.recommendationHidden('pool').value).toBe(false);
    dashboard.useRecommendationDismissal('pool')();
    expect(panel.recommendationHidden('pool').value).toBe(true);
    expect(panel.recommendationHidden('drep').value).toBe(false);
    expect((await openPage()).recommendationHidden('pool').value).toBe(true);
    expect(localStorage.getItem(pool)).toBeNull();

    stored = {};
    expect((await openPage()).recommendationHidden('pool').value).toBe(false);
  });

  it('stores both session choices in one update and preserves a permanent opt-out across restarts', async () => {
    const dashboard = await openPage();
    dashboard.useRecommendationDismissal('both')();
    expect(session.set).toHaveBeenCalledExactlyOnceWith({ [pool]: true, [drep]: true });
    dashboard.useRecommendationDismissal('drep')('permanent');
    stored = {};
    const next = await openPage();
    expect(next.recommendationHidden('pool').value).toBe(false);
    expect(next.recommendationHidden('drep').value).toBe(true);
  });

  it('does not flash a suggestion on startup or overwrite a newer dismissal with a stale read', async () => {
    let finish!: (value: Record<string, boolean>) => void;
    session.get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const page = await openPage();
    expect(page.recommendationHidden('drep').value).toBe(true);
    expect(page.recommendationHidden('pool').value).toBe(true);
    await session.set({ [drep]: true });
    finish({});
    await vi.waitFor(() => expect(page.recommendationHidden('pool').value).toBe(false));
    expect(page.recommendationHidden('drep').value).toBe(true);
  });

  it('reports a failed permanent opt-out and leaves the suggestion available', async () => {
    const page = await openPage();
    const { default: snackbar } = await import('@/plugins/snackbar');
    vi.stubGlobal('localStorage', { setItem() { throw new Error('quota'); } });
    page.useRecommendationDismissal('pool')('permanent');
    expect(snackbar.setError).toHaveBeenCalledWith('governance.recommended.saveFailed');
    expect(page.recommendationHidden('pool').value).toBe(false);
  });

  it.each([
    ['neither was opted out before', {}, null],
    ['the DRep was opted out before', { [drep]: '1' }, '1'],
  ])('saves the joint opt-out whole or not at all, when %s', async (_label, before: Record<string, string>, drepAfter) => {
    const saved = new Map(Object.entries(before));
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem(key: string, value: string) {
        if (key === pool) throw new Error('quota');
        saved.set(key, value);
      },
      removeItem: (key: string) => saved.delete(key),
    });
    const page = await openPage();
    const { default: snackbar } = await import('@/plugins/snackbar');
    page.useRecommendationDismissal('both')('permanent');
    expect(snackbar.setError).toHaveBeenCalledExactlyOnceWith('governance.recommended.saveFailed');
    expect(saved.get(drep) ?? null).toBe(drepAfter);
    expect(page.recommendationHidden('drep').value).toBe(drepAfter === '1');
    expect(page.recommendationHidden('pool').value).toBe(false);
  });

  it('never turns X into a persistent preference on storage failure', async () => {
    session.get.mockRejectedValueOnce(new Error('offline'));
    session.set.mockRejectedValueOnce(new Error('offline'));
    const page = await openPage();
    expect(page.recommendationHidden('drep').value).toBe(false);
    page.useRecommendationDismissal('drep')();
    expect(page.recommendationHidden('drep').value).toBe(true);
    expect(localStorage.getItem(drep)).toBeNull();
    expect((await openPage()).recommendationHidden('drep').value).toBe(false);
  });
});
