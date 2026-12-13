// The vault's Overview (its home tab): each widget from the same sources as its tab, each opening
// that tab. Needs you (the proposals waiting for this owner), Signatures (who is verified here),
// Recovery (the package on this device, the backup path), Staking (pool, rewards, the next payout
// with its mini chart), Governance (the vote delegate) and the latest ledger rows.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_TAB_ROUTES, GEROVAULT_TABS } from '@/modules/gerovault/gerovaultRoutes';
import { vaultFacts } from '@/modules/gerovault/detail/vaultFacts';
import { vaultFixture, type VaultFixture } from '@/modules/gerovault/detail/__fixtures__/vaultFixtures';

const POOL = 'pool12yscr8j3zs34ewxrwlk0p2w5uvgcnrzywpp78ddjsj8kxd530f9';
const mocks = vi.hoisted(() => ({ rows: [] as unknown[], context: null as unknown }));

vi.mock('@/modules/gerovault/proposals/useVaultProposals', async () => {
  const { ref: r, computed: c } = await import('vue');
  return { useVaultProposals: () => ({ state: r('ready'), rows: c(() => mocks.rows), refresh: async () => undefined }) };
});
vi.mock('@/modules/gerovault/spend/useVaultSpend', async () => {
  const { computed: c, ref: r } = await import('vue');
  return { useVaultSpend: () => ({ load: r({ status: 'ready', context: mocks.context }), wallet: c(() => ({ chain: 'cardano', network: 'preprod' })) }) };
});
vi.mock('@/modules/gerovault/staking/vaultStakeAccount', async importActual => ({
  ...(await importActual<typeof import('@/modules/gerovault/staking/vaultStakeAccount')>()),
  walletStakeAccountSource: () => async () => ({ active: true, pool_id: POOL, drep_id: 'drep_always_abstain', withdrawable_amount: '4200000' }),
  walletRewardHistorySource: () => async () => [{ epoch: 320, amount: '3000000' }, { epoch: 321, amount: '1000000' }],
}));
vi.mock('@/api/blockchain-api', () => ({ default: { getPoolById: vi.fn(async () => ({ ticker: 'LOGIC', name: 'Logical Mechanism' })) } }));
vi.mock('@/modules/gerovault/spend/buildStake', async importActual => ({
  ...(await importActual<typeof import('@/modules/gerovault/spend/buildStake')>()),
  vaultRewardAccount: () => 'stake_test1vault',
}));

import VaultHomePanel from '@/modules/gerovault/detail/components/VaultHomePanel.vue';

enableAutoUnmount(afterEach);
let f: VaultFixture;
beforeAll(async () => {
  f = await vaultFixture();
  mocks.context = { drep: undefined };
});

const $t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

async function mountHome() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      ...GEROVAULT_TABS.map(tab => ({ path: `/vaults/:vaultId/${tab}`, name: GEROVAULT_TAB_ROUTES[tab], component: { render: () => null } })),
      { path: '/vaults/:vaultId/proposal/:proposalId', name: GEROVAULT_PROPOSAL_ROUTE, component: { render: () => null } },
    ],
  });
  await router.push('/');
  const facts = vaultFacts(f.record)!;
  const history = [{ txHash: 'ab'.repeat(32), blockHeight: 100, blockTime: 1_796_000_000 }];
  const wrapper = mount(VaultHomePanel, {
    props: {
      record: f.record,
      facts,
      checks: [{ credential: f.record.participants[1].credential, state: 'checked' }],
      walletId: 7,
      utxos: [],
      utxosKnown: true,
      balanceLovelace: 1_297_000_000n,
      history,
      ledger: new Map(),
      reading: new Set<string>(),
      proposalsByTx: new Map(),
      names: { self: 'Main wallet', vault: 'Treasury' } as never,
    },
    global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t }) } },
  });
  await flushPromises();
  return { wrapper, router };
}

describe('the vault Overview', () => {
  it('counts what waits for this owner and links each to its proposal', async () => {
    mocks.rows = [
      { view: { proposalId: 'p1'.padEnd(32, '0'), memo: 'Move the stake' }, needsMe: true, closed: false, signed: 1, threshold: 2 },
      { view: { proposalId: 'p2'.padEnd(32, '0'), memo: 'Old' }, needsMe: false, closed: true, signed: 2, threshold: 2 },
    ];
    const { wrapper } = await mountHome();
    expect(wrapper.get('[data-test="vault-home-needs-count"]').text()).toBe('1');
    expect(wrapper.get('[data-test="vault-home-need"]').attributes('href')).toBe(`/vaults/${f.id}/proposal/${'p1'.padEnd(32, '0')}`);
  });

  it('shows the owners with this device’s checks, and the recovery state', async () => {
    mocks.rows = [];
    const { wrapper } = await mountHome();
    expect(wrapper.findAll('[data-test="vault-home-owner"]')).toHaveLength(3);
    expect(wrapper.get('[data-test="vault-home-signatures"]').text()).toContain('gerovault.home.signatures.verified');
    expect(wrapper.get('[data-test="vault-home-package"]').text()).toBe('gerovault.home.recovery.never');
    expect(wrapper.get('[data-test="vault-home-backup"]').text()).toBe('None');
  });

  it('shows the pool, the rewards, the next payout with its mini chart, and the vote delegate', async () => {
    const { wrapper } = await mountHome();
    expect(wrapper.get('[data-test="vault-home-pool"]').text()).toBe('[LOGIC] Logical Mechanism');
    expect(wrapper.get('[data-test="vault-home-next"]').text()).toContain('"amount":"2"');
    expect(wrapper.findAll('.vault-home__bars i')).toHaveLength(12);
    expect(wrapper.get('[data-test="vault-home-vote"]').text()).toContain('Always abstain');
  });

  it('lists the latest ledger rows, each opening History on its row', async () => {
    const { wrapper } = await mountHome();
    expect(wrapper.get('[data-test="vault-home-activity-row"]').attributes('href')).toBe(`/vaults/${f.id}/history?tx=${'ab'.repeat(32)}`);
  });
});
