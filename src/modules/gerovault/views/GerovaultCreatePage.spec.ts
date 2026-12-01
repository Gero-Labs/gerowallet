import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, KeepAlive, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';

const fake = vi.hoisted(() => ({ built: 0, report: null as null | ((s: { setupId?: string; saved: boolean }) => void) }));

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
      emits: ['entry'],
      setup(_props, { emit }) {
        const n = ++fake.built;
        fake.report = state => emit('entry', state);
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
afterEach(() => { fake.built = 0; fake.report = null; });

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
