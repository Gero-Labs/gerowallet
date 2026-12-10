import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { APPEARANCE_MIRROR_KEY } from './appearance';

vi.mock('@/stores/geroStore', async () => {
  const { reactive } = await import('vue');
  return { geroStore: reactive({ config: {} as { appearance?: string } }) };
});

describe('startAppearanceSync', () => {
  let listener: (() => void) | undefined;
  let matches = false;

  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    document.documentElement.dataset['theme'] = 'dark';
    listener = undefined;
    matches = false;
    window.matchMedia = ((q: string) => ({
      get matches() { return matches; },
      media: q,
      addEventListener: (_: string, cb: () => void) => { listener = cb; },
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;
  });

  async function start() {
    const { geroStore } = await import('@/stores/geroStore');
    const mod = await import('./useAppearance');
    mod.startAppearanceSync();
    return { geroStore, mod };
  }

  it('leaves the boot theme alone until gero-db answers', async () => {
    document.documentElement.dataset['theme'] = 'light';
    const { geroStore } = await start();
    await nextTick();
    expect(geroStore.config.appearance).toBeUndefined();
    expect(document.documentElement.dataset['theme']).toBe('light');
    expect(localStorage.getItem(APPEARANCE_MIRROR_KEY)).toBeNull();
  });

  it('starts from the boot theme on module load, before the sync starts', async () => {
    document.documentElement.dataset['theme'] = 'light';
    localStorage.setItem(APPEARANCE_MIRROR_KEY, 'system');
    const mod = await import('./useAppearance');
    expect(mod.resolvedTheme.value).toBe('light');
    expect(mod.appearanceMode.value).toBe('system');
  });

  it('applies a stored change from another page and mirrors it', async () => {
    const { geroStore, mod } = await start();
    geroStore.config.appearance = 'light';
    await nextTick();
    expect(document.documentElement.dataset['theme']).toBe('light');
    expect(localStorage.getItem(APPEARANCE_MIRROR_KEY)).toBe('light');
    expect(mod.resolvedTheme.value).toBe('light');
    expect(mod.appearanceMode.value).toBe('light');
  });

  it('follows the system scheme only in system mode', async () => {
    const { geroStore } = await start();
    geroStore.config.appearance = 'system';
    await nextTick();
    expect(document.documentElement.dataset['theme']).toBe('dark');

    matches = true;
    listener?.();
    expect(document.documentElement.dataset['theme']).toBe('light');

    geroStore.config.appearance = 'dark';
    await nextTick();
    expect(document.documentElement.dataset['theme']).toBe('dark');
    listener?.();
    expect(document.documentElement.dataset['theme']).toBe('dark');
  });
});
