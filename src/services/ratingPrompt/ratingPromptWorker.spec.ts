import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MIN_AGE_MS, RATING_PROMPT_KEY } from './ratingPrompt';

const store = new Map<string, unknown>();
let failReads = false;
vi.mock('@/utils/privateStore', () => ({
  getPrivate: vi.fn(async (k: string) => { if (failReads) throw new Error('no db'); return store.get(k); }),
  setPrivate: vi.fn(async (k: string, v: unknown) => { store.set(k, v); }),
}));

type Mod = typeof import('./ratingPromptWorker');
async function load(): Promise<Mod> { vi.resetModules(); return import('./ratingPromptWorker'); }

const T0 = 1_700_000_000_000;

beforeEach(() => { store.clear(); failReads = false; });

describe('ratingPromptAction', () => {
  it('starts the clock on first sight and asks only after a week and three successes', async () => {
    const m = await load();
    expect(await m.noteRatingInstall(T0)).toEqual({ due: false });
    expect(store.get(RATING_PROMPT_KEY)).toMatchObject({ firstSeenAt: T0, successes: 0 });
    await Promise.all([m.ratingPromptAction('success', T0 + 1), m.ratingPromptAction('success', T0 + 2), m.ratingPromptAction('success', T0 + 3)]);
    expect(store.get(RATING_PROMPT_KEY)).toMatchObject({ successes: 3 });
    expect(await m.ratingPromptAction('check', T0 + MIN_AGE_MS - 1)).toEqual({ due: false });
    expect(await m.ratingPromptAction('check', T0 + MIN_AGE_MS)).toEqual({ due: true });
  });

  it('stops asking once rated', async () => {
    store.set(RATING_PROMPT_KEY, { firstSeenAt: T0, successes: 5, dismissals: 0, lastDismissedAt: null, done: false });
    const m = await load();
    await m.ratingPromptAction('rated', T0 + MIN_AGE_MS);
    expect(await m.ratingPromptAction('check', T0 + 100 * MIN_AGE_MS)).toEqual({ due: false });
  });

  it('ignores unknown actions and never answers due for anything but check', async () => {
    store.set(RATING_PROMPT_KEY, { firstSeenAt: T0, successes: 5, dismissals: 0, lastDismissedAt: null, done: false });
    const m = await load();
    expect(await m.ratingPromptAction('success', T0 + MIN_AGE_MS)).toEqual({ due: false });
    expect(await m.ratingPromptAction('nonsense', T0 + MIN_AGE_MS)).toEqual({ due: false });
    expect(store.get(RATING_PROMPT_KEY)).toMatchObject({ successes: 6, done: false });
  });

  it('counts a second "Not now" from another page as one dismissal', async () => {
    store.set(RATING_PROMPT_KEY, { firstSeenAt: T0, successes: 5, dismissals: 0, lastDismissedAt: null, done: false });
    const m = await load();
    const at = T0 + MIN_AGE_MS;
    await Promise.all([m.ratingPromptAction('dismissed', at), m.ratingPromptAction('dismissed', at + 5)]);
    expect(store.get(RATING_PROMPT_KEY)).toMatchObject({ dismissals: 1, lastDismissedAt: at, done: false });
  });

  it('answers not due when storage fails', async () => {
    failReads = true;
    const m = await load();
    expect(await m.ratingPromptAction('check', T0)).toEqual({ due: false });
  });
});
