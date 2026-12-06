// History › Tax on a vault is behind `isTaxViewEnabled`, as the account's Tax view is: with the flag
// off there is no Ledger / Tax switch, and a `?view=tax` link shows the ledger. With it on, both work.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import { createMemoryHistory, createRouter, RouterView, type RouteLocationNormalized } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';

vi.mock('@/modules/gerovault/tax/VaultTaxPanel.vue', () => ({
  default: defineComponent({ name: 'VaultTaxPanel', setup: () => () => h('div', { 'data-test': 'stub-tax' }) }),
}));

import GerovaultVault from '@/modules/gerovault/views/GerovaultVault.vue';
import GerovaultTabPanel from '@/modules/gerovault/views/GerovaultTabPanel.vue';
import { GEROVAULT_CREATE_ROUTE, GEROVAULT_OVERVIEW_ROUTE, GEROVAULT_SPEND_ROUTE, GEROVAULT_TAB_ROUTES, GEROVAULT_TABS, GEROVAULT_VAULT_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { GEROVAULT_CHAIN_READER, GEROVAULT_CHAIN_TICK, GEROVAULT_STORE, GEROVAULT_WALLET } from '@/modules/gerovault/detail/context';
import { memoryStore, mockReader, vaultFixture, type VaultFixture } from '@/modules/gerovault/detail/__fixtures__/vaultFixtures';
import { featureFlagsStore } from '@/stores/featureFlagsStore';

enableAutoUnmount(afterEach);
afterEach(() => { vi.restoreAllMocks(); });

let f: VaultFixture;
beforeAll(async () => { f = await vaultFixture(); });

async function mountHistory(query: Record<string, string> = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/vaults', name: GEROVAULT_OVERVIEW_ROUTE, component: { render: () => null } },
      { path: '/vaults/create', name: GEROVAULT_CREATE_ROUTE, component: { render: () => null } },
      { path: '/vaults/:vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: { render: () => null } },
      {
        path: '/vaults/:vaultId',
        component: GerovaultVault,
        children: [
          { path: '', name: GEROVAULT_VAULT_ROUTE, redirect: (to: RouteLocationNormalized) => ({ name: GEROVAULT_TAB_ROUTES.proposals, params: to.params }) },
          ...GEROVAULT_TABS.map(tab => ({ path: tab, name: GEROVAULT_TAB_ROUTES[tab], component: GerovaultTabPanel })),
        ],
      },
    ],
  });
  await router.push({ name: GEROVAULT_TAB_ROUTES.history, params: { vaultId: f.id }, query });
  await router.isReady();
  const reader = mockReader();
  const wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
    attachTo: document.body,
    global: {
      plugins: [createTestVuetify(), router],
      config: { globalProperties: mockGlobalProperties({ $t: (k: string) => k }) },
      provide: {
        [GEROVAULT_STORE as symbol]: memoryStore([f.record]),
        [GEROVAULT_WALLET as symbol]: () => ({ walletId: 7, network: 'preprod' }),
        [GEROVAULT_CHAIN_READER as symbol]: () => reader,
        [GEROVAULT_CHAIN_TICK as symbol]: () => undefined,
      },
    },
  });
  await flushPromises();
  return { wrapper, router };
}

describe('a vault’s History › Tax behind isTaxViewEnabled', () => {
  it('offers no Ledger / Tax switch while the flag is off, and shows the ledger for a ?view=tax link', async () => {
    vi.spyOn(featureFlagsStore, 'isTaxViewEnabled').mockReturnValue(false);
    const plain = await mountHistory();
    expect(plain.wrapper.find('[data-test="vault-history"]').exists()).toBe(true);
    expect(plain.wrapper.find('[data-test="history-view-switch"]').exists()).toBe(false);
    plain.wrapper.unmount();

    const linked = await mountHistory({ view: 'tax' });
    expect(linked.wrapper.find('[data-test="stub-tax"]').exists()).toBe(false);
    expect(linked.wrapper.find('[data-test="vault-history"]').exists()).toBe(true);
  });

  it('offers the switch and opens the Tax view while the flag is on', async () => {
    vi.spyOn(featureFlagsStore, 'isTaxViewEnabled').mockReturnValue(true);
    const plain = await mountHistory();
    expect(plain.wrapper.find('[data-test="history-view-switch"]').exists()).toBe(true);
    plain.wrapper.unmount();

    const linked = await mountHistory({ view: 'tax' });
    expect(linked.wrapper.find('[data-test="stub-tax"]').exists()).toBe(true);
    expect(linked.wrapper.find('[data-test="vault-history"]').exists()).toBe(false);
  });
});
