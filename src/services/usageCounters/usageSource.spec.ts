import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import { installUsageSource, markUsageSource, SOURCE_MARK_MS, usageSource } from './usageSource';

const page = { render: () => null };

function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: ['/', '/welcome', '/staking', '/help', '/help/search', '/swap'].map((path) => ({ path, component: page })),
  });
}

/** A router that has finished its first navigation, as a page that was opened at `start`. */
async function opened(start: string, opts?: { passThrough?: string[] }): Promise<Router> {
  const router = makeRouter();
  installUsageSource(router, opts);
  await router.push(start);
  return router;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('usageSource', () => {
  it('is direct for the address the page was opened at', async () => {
    await opened('/help');
    expect(usageSource()).toBe('direct');
  });

  it('is link for a navigation inside the wallet that nothing named', async () => {
    const router = await opened('/');
    await router.push('/swap');
    expect(usageSource()).toBe('link');
  });

  it('is menu or search when one of them said so right before navigating, for that navigation only', async () => {
    const router = await opened('/');
    markUsageSource('menu');
    await router.push('/staking');
    expect(usageSource()).toBe('menu');
    await router.push('/swap');
    expect(usageSource()).toBe('link');
    markUsageSource('search');
    await router.push('/help');
    expect(usageSource()).toBe('search');
  });

  it('forgets a mark that led nowhere: a click on the page already shown, or one long ago', async () => {
    const router = await opened('/staking');
    markUsageSource('menu');
    await router.push('/staking');
    await router.push('/swap');
    expect(usageSource()).toBe('link');
    markUsageSource('menu');
    vi.advanceTimersByTime(SOURCE_MARK_MS + 1);
    await router.push('/help');
    expect(usageSource()).toBe('link');
  });

  it('is history for back and forward', async () => {
    const router = await opened('/');
    markUsageSource('menu');
    await router.push('/staking');
    await router.push('/swap');
    router.back();
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/staking'));
    expect(usageSource()).toBe('history');
    await router.push('/help');
    expect(usageSource()).toBe('link');
  });

  it('keeps the source when only the query changes', async () => {
    const router = await opened('/');
    markUsageSource('menu');
    await router.push('/help/search');
    await router.push({ path: '/help/search', query: { q: 'proof' } });
    await router.replace({ path: '/help/search', query: { q: 'proof', chain: 'midnight' } });
    expect(usageSource()).toBe('menu');
  });

  it('does not take the unlock screen for how a screen was reached', async () => {
    const router = await opened('/welcome', { passThrough: ['/welcome'] });
    await router.push('/');
    expect(usageSource()).toBe('direct');
    markUsageSource('menu');
    await router.push('/staking');
    await router.push('/welcome');
    await router.push('/staking');
    // Sent to unlock from a screen reached by a link (the push above), then back: still that link.
    expect(usageSource()).toBe('link');
  });

  it('starts again as direct on a new page', async () => {
    const first = await opened('/');
    markUsageSource('menu');
    await first.push('/staking');
    expect(usageSource()).toBe('menu');
    await opened('/swap');
    expect(usageSource()).toBe('direct');
  });
});
