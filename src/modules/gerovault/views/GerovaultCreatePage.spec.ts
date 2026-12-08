import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, KeepAlive, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';

const fake = vi.hoisted(() => ({ built: 0, report: null as null | ((s: { setupId?: string; saved: boolean }) => void), restart: null as null | (() => void), resumed: [] as (string | undefined)[] }));

vi.mock('@/stores/walletStore', async () => ({
  walletStore: (await import('vue')).reactive({ loggedWallet: { id: 1 } }),
}));
vi.mock('./GerovaultCreate.vue', async () => {
  const { defineComponent: define, h: render } = await import('vue');
  const { useRoute } = await import('vue-router');
  const { setupQuery } = await import('@/modules/gerovault/create/createEntry');
  return {
    default: define({
      name: 'GerovaultCreate',
      emits: ['entry', 'restart'],
      setup(_props, { emit }) {
        const n = ++fake.built;
        fake.report = state => emit('entry', state);
        fake.restart = () => emit('restart');
        fake.resumed.push(setupQuery(useRoute().query['setup']));
        // As the real page: bound to the setup it resumed, until someone is invited.
        emit('entry', { setupId: setupQuery(useRoute().query['setup']), saved: false });
        return () => render('div', { 'data-test': 'create-page' }, `page ${n}`);
      },
    }),
  };
});

import { walletStore } from '@/stores/walletStore';
import { GEROVAULT_CREATE_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import GerovaultCreatePage from './GerovaultCreatePage.vue';

enableAutoUnmount(afterEach);
afterEach(() => { fake.built = 0; fake.report = null; fake.restart = null; fake.resumed = []; });

const SETUP = 'c'.repeat(32);

async function app() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/vaults', name: 'overview', component: defineComponent({ name: 'Overview', render: () => h('div', 'overview') }) },
      { path: '/vaults/create', name: GEROVAULT_CREATE_ROUTE, component: GerovaultCreatePage },
    ],
  });
  // The app's RouteContent: every route inside <keep-alive>.
  const Shell = defineComponent({
    render: () => h(RouterView, null, { default: ({ Component }: { Component: unknown }) => h(KeepAlive, null, [Component ? h(Component as never) : null]) }),
  });
  await router.push('/vaults/create');
  const wrapper = mount(Shell, { global: { plugins: [router] } });
  await flushPromises();
  const go = async (to: Parameters<typeof router.push>[0]) => { await router.push(to); await flushPromises(); };
  return { wrapper, go, text: () => wrapper.text() };
}

describe('GerovaultCreatePage', () => {
  it('shows the same draft when "Create vault" is pressed again', async () => {
    const { go, text } = await app();
    expect(text()).toBe('page 1');
    await go('/vaults');
    await go('/vaults/create');
    expect(text()).toBe('page 1');
  });

  it('builds a fresh page after the vault was saved', async () => {
    const { go, text } = await app();
    fake.report!({ setupId: SETUP, saved: true });
    await go('/vaults');
    await go('/vaults/create');
    expect(text()).toBe('page 2');
  });

  it('builds a fresh page for "Create vault" once someone was invited, and keeps it for its own "Continue setup"', async () => {
    const { go, text } = await app();
    fake.report!({ setupId: SETUP, saved: false });
    await go('/vaults');
    await go({ name: GEROVAULT_CREATE_ROUTE, query: { setup: SETUP } });
    expect(text()).toBe('page 1');
    await go('/vaults');
    await go('/vaults/create');
    expect(text()).toBe('page 2');
  });

  it('starts again with a fresh page after a refused save, and never resumes the same setup', async () => {
    const { wrapper, go, text } = await app();
    fake.restart!();
    await flushPromises();
    expect(text()).toBe('page 2');

    // From "Continue setup": the address drops the setup before the new page is built.
    await go('/vaults');
    await go({ name: GEROVAULT_CREATE_ROUTE, query: { setup: SETUP } });
    expect(text()).toBe('page 3');
    expect(fake.resumed.at(-1)).toBe(SETUP);
    fake.restart!();
    await flushPromises();
    expect(text()).toBe('page 4');
    expect(fake.resumed.at(-1)).toBeUndefined();
    expect(wrapper.vm.$router.currentRoute.value.query).toEqual({});
  });

  it('keeps a change of owners on a restart after a refused save, dropping only the setup (GV-110)', async () => {
    const { wrapper, go, text } = await app();
    const change = { successor: 'd'.repeat(64), change: 'krk.0.2', from: '5' };
    await go({ name: GEROVAULT_CREATE_ROUTE, query: { ...change, setup: SETUP } });
    expect(text()).toBe('page 2');
    fake.restart!();
    await flushPromises();
    expect(fake.resumed.at(-1)).toBeUndefined();
    expect(wrapper.vm.$router.currentRoute.value.query).toEqual(change);
  });

  it('builds a fresh page for another change of owners, never the draft of the last one (GV-110)', async () => {
    const { go, text } = await app();
    await go({ name: GEROVAULT_CREATE_ROUTE, query: { successor: 'd'.repeat(64), change: 'krk.0.2' } });
    expect(text()).toBe('page 2');
    await go('/vaults');
    await go({ name: GEROVAULT_CREATE_ROUTE, query: { successor: 'd'.repeat(64), change: 'kkk.1.2' } });
    expect(text()).toBe('page 3');
  });

  it('builds a fresh page for "Continue setup" of another setup, and under another wallet', async () => {
    const { go, text } = await app();
    await go('/vaults');
    await go({ name: GEROVAULT_CREATE_ROUTE, query: { setup: SETUP } });
    expect(text()).toBe('page 2');
    await go('/vaults');
    (walletStore as unknown as { loggedWallet: { id: number } }).loggedWallet = reactive({ id: 2 });
    await go({ name: GEROVAULT_CREATE_ROUTE, query: { setup: SETUP } });
    expect(text()).toBe('page 3');
  });
});
