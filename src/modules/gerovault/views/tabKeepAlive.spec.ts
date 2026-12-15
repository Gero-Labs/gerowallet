// Moving between a vault's tabs (GerovaultTabPanel): Proposals, Staking and Governance load their own
// data, so they stay alive while the vault's page does: a tab shown again is the same instance (no
// second load, no skeleton), it is told it was shown again, and another vault starts fresh.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, onActivated, onMounted } from 'vue';
import { createMemoryHistory, createRouter, RouterView, type RouteLocationNormalized } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';

const counts = vi.hoisted(() => ({ mounted: {} as Record<string, number>, activated: {} as Record<string, number> }));
function stub(name: string) {
  return defineComponent({
    name,
    setup() {
      onMounted(() => { counts.mounted[name] = (counts.mounted[name] ?? 0) + 1; });
      onActivated(() => { counts.activated[name] = (counts.activated[name] ?? 0) + 1; });
      return () => h('div', { 'data-test': `stub-${name}` });
    },
  });
}
vi.mock('@/modules/gerovault/staking/VaultStakingPanel.vue', () => ({ default: stub('staking') }));
vi.mock('@/modules/gerovault/staking/VaultGovernancePanel.vue', () => ({ default: stub('governance') }));
vi.mock('@/modules/gerovault/proposals/ProposalsTab.vue', () => ({ default: stub('proposals') }));

import GerovaultVault from '@/modules/gerovault/views/GerovaultVault.vue';
import GerovaultTabPanel from '@/modules/gerovault/views/GerovaultTabPanel.vue';
import { GEROVAULT_CREATE_ROUTE, GEROVAULT_OVERVIEW_ROUTE, GEROVAULT_SPEND_ROUTE, GEROVAULT_TAB_ROUTES, GEROVAULT_TABS, GEROVAULT_VAULT_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { GEROVAULT_CHAIN_READER, GEROVAULT_CHAIN_TICK, GEROVAULT_STORE, GEROVAULT_WALLET } from '@/modules/gerovault/detail/context';
import { memoryStore, mockReader, vaultFixture, type VaultFixture } from '@/modules/gerovault/detail/__fixtures__/vaultFixtures';

enableAutoUnmount(afterEach);

let f: VaultFixture;
beforeAll(async () => { f = await vaultFixture(); });

async function mountVault(path: string) {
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
  await router.push(path);
  await router.isReady();
  const reader = mockReader();
  mount(defineComponent({ render: () => h(RouterView) }), {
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
  return router;
}

describe('moving between a vault\u2019s tabs', () => {
  it('keeps Proposals, Staking and Governance alive: each is built once and shown again from memory', async () => {
    counts.mounted = {};
    counts.activated = {};
    const router = await mountVault(`/vaults/${f.id}/proposals`);
    for (const tab of ['staking', 'governance', 'history', 'proposals', 'staking', 'governance'] as const) {
      await router.push({ name: GEROVAULT_TAB_ROUTES[tab], params: { vaultId: f.id } });
      await flushPromises();
    }
    expect(counts.mounted).toEqual({ proposals: 1, staking: 1, governance: 1 });
    // Shown again: each was told, so it can refresh quietly.
    expect(counts.activated['staking']).toBe(2);
    expect(counts.activated['governance']).toBe(2);
    expect(counts.activated['proposals']).toBe(2);
  });
});
