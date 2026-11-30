// The vault's Governance tab (GV-92) mounted (text set in the script renders in English, template text as keys):
// its vote delegate, and a proposal that sets one, built into the spend session and opened on the spend page.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { GEROVAULT_SPEND_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { clearSpendSession, spendSession, spendSessionKey } from '@/modules/gerovault/spend/spendSession';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, testOwner, testReader, testVaultRecord } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { VaultChainReader, VaultRecord } from '@/modules/gerovault/contracts';

const POOL = 'pool12yscr8j3zs34ewxrwlk0p2w5uvgcnrzywpp78ddjsj8kxd530f9';
const TIP = 70_000_000;
const WALLET_ID = 7;

const spend = vi.hoisted(() => ({ load: null as unknown }));
vi.mock('@/modules/gerovault/spend/useVaultSpend', () => ({
  useVaultSpend: () => ({
    load: spend.load,
    wallet: computed(() => ({ chain: 'cardano', network: 'preprod' })),
    walletId: computed(() => WALLET_ID),
    currentSlot: computed(() => TIP),
    protocolParameters: computed(() => ({ ...TEST_PARAMS, stakeKeyDeposit: 2_000_000 })),
    reload: async () => undefined,
  }),
}));
vi.mock('@/api/blockchain-api', () => ({
  default: {
    getPoolById: vi.fn(async () => ({ pool_id_bech32: POOL, ticker: 'GERO', name: 'Gero Wallet', ros: 2.91 })),
    getPoolsPaginated: vi.fn(async () => ({ items: [{ pool_id_bech32: POOL, ticker: 'GERO', name: 'Gero Wallet', ros: 2.91, margin: 1, live_saturation: 41 }], meta: {} })),
  },
}));

import VaultGovernancePanel from './VaultGovernancePanel.vue';

enableAutoUnmount(afterEach);

let context: VaultSpendContext;
let record: VaultRecord;
let reader: VaultChainReader;

beforeAll(async () => {
  const owners = [await testOwner(1), await testOwner(2), await testOwner(3)];
  record = await testVaultRecord(owners, 2, 0);
  context = await spendContextOf(record);
  ({ reader } = testReader([fundingTransaction([lovelaceOutput(context.baseAddress, 30_000_000n)])]));
});

afterEach(() => clearSpendSession(spendSessionKey(WALLET_ID, context.vaultId)));

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);

async function mountPanel(account: unknown) {
  spend.load = ref({ status: 'ready', record, context, reader, knownVaults: [] });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/vaults/:vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: { render: () => null } },
    ],
  });
  await router.push('/');
  const accountSource = vi.fn(async () => {
    if (account instanceof Error) throw account;
    return account;
  });
  const wrapper = mount(VaultGovernancePanel, {
    props: { vaultId: context.vaultId, accountSource },
    global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t }) } },
  });
  await flushPromises();
  return { wrapper, router, accountSource };
}

const sessionBody = () => {
  const session = spendSession(spendSessionKey(WALLET_ID, context.vaultId));
  return session ? Serialization.TransactionBody.fromCbor(HexBlob(session.bundle.bodyCbor)).toCore() : undefined;
};

describe('the vault Governance tab', () => {
  it('shows that no vote delegate is set', async () => {
    const { wrapper } = await mountPanel({ active: true, pool_id: POOL, drep_id: null, withdrawable_amount: '0' });
    expect(wrapper.get('[data-test="vault-gov-current"]').text()).toBe('Not set');
  });

  it('shows the predefined option the vault delegates to', async () => {
    const { wrapper } = await mountPanel({ active: true, pool_id: POOL, drep_id: 'drep_always_abstain', withdrawable_amount: '0' });
    expect(wrapper.get('[data-test="vault-gov-current"]').text()).toBe('Always abstain');
  });

  it('proposes Always abstain for a registered vault: a vote delegation, opened on the spend page', async () => {
    const { wrapper, router } = await mountPanel({ active: true, pool_id: POOL, drep_id: null, withdrawable_amount: '0' });
    expect(wrapper.find('[data-test="vault-gov-register-note"]').exists()).toBe(false);
    await wrapper.get('[data-test="vault-gov-choice-abstain"]').trigger('click');
    await wrapper.get('[data-test="vault-gov-propose"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.name).toBe(GEROVAULT_SPEND_ROUTE);
    expect(router.currentRoute.value.query).toEqual({ stake: 'vote_delegate', pool: 'Always abstain' });
    expect(sessionBody()?.certificates).toEqual([expect.objectContaining({ __typename: Cardano.CertificateType.VoteDelegation, dRep: { __typename: 'AlwaysAbstain' } })]);
  });

  it('registers an unregistered vault in the same proposal, and says so', async () => {
    const { wrapper } = await mountPanel({ active: false, pool_id: null, drep_id: null, withdrawable_amount: '0' });
    expect(wrapper.find('[data-test="vault-gov-register-note"]').exists()).toBe(true);
    await wrapper.get('[data-test="vault-gov-choice-noConfidence"]').trigger('click');
    await wrapper.get('[data-test="vault-gov-propose"]').trigger('click');
    await flushPromises();
    expect(sessionBody()?.certificates).toEqual([expect.objectContaining({ __typename: Cardano.CertificateType.VoteRegistrationDelegation, deposit: 2_000_000n })]);
  });

  it('refuses a DRep id that does not read, before building anything', async () => {
    const { wrapper, router } = await mountPanel({ active: true, pool_id: POOL, drep_id: null, withdrawable_amount: '0' });
    await wrapper.get('[data-test="vault-gov-choice-drep"]').trigger('click');
    await wrapper.get('[data-test="vault-gov-drep"] input').setValue('drep1nope');
    await wrapper.get('[data-test="vault-gov-propose"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain("That isn't a DRep ID.");
    expect(router.currentRoute.value.name).not.toBe(GEROVAULT_SPEND_ROUTE);
    expect(sessionBody()).toBeUndefined();
  });
});
