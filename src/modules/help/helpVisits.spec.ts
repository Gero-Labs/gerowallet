import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';

const h = vi.hoisted(() => ({ trackUsage: vi.fn() }));
vi.mock('@/services/usageCounters/trackUsage', () => ({ trackUsage: h.trackUsage }));
import { countHelpVisits, isHelpPath } from './helpVisits';

const page = { render: () => null };
const paths = ['/', '/welcome', '/staking', '/help', '/help/search', '/help/updates', '/help/topics/:topic', '/help/articles/:slug', '/helpdesk', '/blog'];

async function opened(start: string): Promise<Router> {
  const router = createRouter({ history: createMemoryHistory(), routes: paths.map((path) => ({ path, component: page })) });
  router.beforeEach((to) => (to.path === '/blog' ? '/help/updates?source=blog' : true));
  countHelpVisits(router, { passThrough: ['/welcome'] });
  await router.push(start);
  return router;
}
const opens = (): number => h.trackUsage.mock.calls.length;

beforeEach(() => { h.trackUsage.mockClear(); });

describe('isHelpPath', () => {
  it('is true for the Help Center pages only', () => {
    for (const path of ['/help', '/help/search', '/help/updates', '/help/topics/send', '/help/articles/backup']) expect(isHelpPath(path)).toBe(true);
    for (const path of ['/', '/helpdesk', '/welcome', '/blog', '/settings/help']) expect(isHelpPath(path)).toBe(false);
  });
});

describe('countHelpVisits', () => {
  it('counts one open for a page opened on a Help address', async () => {
    await opened('/help/articles/backup');
    expect(h.trackUsage.mock.calls).toEqual([[{ type: 'feature_open', subject: 'help_open' }]]);
  });

  it('counts one open on arriving from another screen, and none while moving inside Help', async () => {
    const router = await opened('/');
    expect(opens()).toBe(0);
    await router.push('/help');
    expect(opens()).toBe(1);
    await router.push('/help/topics/send');
    await router.push('/help/articles/backup');
    await router.push({ path: '/help/search', query: { q: 'proof' } });
    await router.replace({ path: '/help/search', query: { q: 'proof server', chain: 'midnight' } });
    await router.push('/help/updates');
    expect(opens()).toBe(1);
  });

  it('counts again after the person left Help and came back', async () => {
    const router = await opened('/help');
    await router.push('/staking');
    await router.push('/help/search');
    expect(opens()).toBe(2);
  });

  it('counts one visit across an unlock: Help, the unlock screen, and back to the same page', async () => {
    const router = await opened('/help/articles/backup');
    await router.push({ path: '/welcome', query: { redirect: '/help/articles/backup' } });
    await router.push('/help/articles/backup');
    expect(opens()).toBe(1);
    // Locked and unlocked again while still on Help: still that visit.
    await router.push('/welcome');
    await router.push('/help/search');
    expect(opens()).toBe(1);
  });

  it('counts a visit that starts on the unlock screen, and a new one after another screen came between', async () => {
    const router = await opened('/welcome');
    await router.push('/help');
    expect(opens()).toBe(1);
    await router.push('/welcome');
    await router.push('/staking');
    await router.push('/help');
    expect(opens()).toBe(2);
  });

  it('counts the Blog redirect as one open', async () => {
    const router = await opened('/');
    await router.push('/blog');
    expect(router.currentRoute.value.path).toBe('/help/updates');
    expect(opens()).toBe(1);
  });

  it('counts nothing for a navigation that did not happen, or for a look-alike address', async () => {
    const router = await opened('/');
    router.beforeEach((to) => (to.path === '/help/search' ? false : true));
    await router.push('/help/search');
    await router.push('/helpdesk');
    expect(opens()).toBe(0);
  });
});
