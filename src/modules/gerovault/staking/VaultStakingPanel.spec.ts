// The vault's Staking tab (GV-31) mounted (text set in the script renders in English, template text as keys): what it shows for each stake account, and that each
// action opens its proposal in a dialog with the approval sheet, as the vault's vote delegate does.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { GEROVAULT_SPEND_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { clearSpendSession, spendSession, spendSessionKey } from '@/modules/gerovault/spend/spendSession';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, testOwner, testReader, testVaultRecord } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { VaultChainReader } from '@/modules/gerovault/contracts';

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
    getPoolsPaginated: vi.fn(async () => ({ items: [{ pool_id_bech32: POOL, ticker: 'GERO', name: 'Gero Wallet', ros: 2.91, margin: 0.015, live_saturation: 41 }], meta: {} })),
  },
}));

import VaultStakingPanel from './VaultStakingPanel.vue';

enableAutoUnmount(afterEach);

let context: VaultSpendContext;
let reader: VaultChainReader;

beforeAll(async () => {
  const owners = [await testOwner(1), await testOwner(2), await testOwner(3)];
  context = await spendContextOf(await testVaultRecord(owners, 2, 0));
  ({ reader } = testReader([fundingTransaction([lovelaceOutput(context.baseAddress, 30_000_000n)])]));
});

afterEach(() => clearSpendSession(spendSessionKey(WALLET_ID, context.vaultId)));

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);

async function mountPanel(account: unknown) {
  spend.load = ref({ status: 'ready', record: {}, context, reader, knownVaults: [] });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/vaults/:vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: { render: () => null } },
      { path: '/vaults/:vaultId/governance', name: GEROVAULT_TAB_ROUTES.governance, component: { render: () => null } },
    ],
  });
  await router.push('/');
  const accountSource = vi.fn(async () => {
    if (account instanceof Error) throw account;
    return account;
  });
  const rewardSource = vi.fn(async () => [{ epoch: 320, amount: '1500000' }]);
  const wrapper = mount(VaultStakingPanel, {
    props: { vaultId: context.vaultId, balanceLovelace: 30_000_000n, accountSource, rewardSource },
    global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t }) } },
  });
  await flushPromises();
  return { wrapper, router, accountSource };
}

const sessionBody = () => {
  const session = spendSession(spendSessionKey(WALLET_ID, context.vaultId));
  return session ? Serialization.TransactionBody.fromCbor(HexBlob(session.bundle.bodyCbor)).toCore() : undefined;
};

describe('the vault Staking tab', () => {
  it('shows the vault rewards per epoch in place of a picture, read from its own reward address', async () => {
    const { wrapper } = await mountPanel({ active: true, pool_id: POOL, drep_id: 'drep_always_abstain', withdrawable_amount: '0' });
    expect(wrapper.find('[data-test="vault-rewards"]').exists()).toBe(true);
    expect(wrapper.find('figure').exists()).toBe(false);
    expect(wrapper.get('[data-test="vault-rewards-estimate"]').text()).toContain('1.5');
  });

  it('reads the stake account of the vault\'s own reward address', async () => {
    const { accountSource } = await mountPanel({ active: false, pool_id: null, drep_id: null, withdrawable_amount: '0' });
    expect(accountSource).toHaveBeenCalledWith(Cardano.RewardAccount.fromCredential({ type: Cardano.CredentialType.ScriptHash, hash: context.stakeScriptHash as Cardano.Credential['hash'] }, context.networkId));
  });

  it('proposes staking with a chosen pool in a dialog: registration and delegation on the sheet, never the spend page', async () => {
    const { wrapper, router } = await mountPanel({ active: false, pool_id: null, drep_id: null, withdrawable_amount: '0' });
    expect(wrapper.get('[data-test="vault-staking-state"]').text()).toBe('The vault is not staking');
    await wrapper.get('[data-test="vault-staking-choose"]').trigger('click');
    await flushPromises();
    // The backend's margin is a fraction: 0.015 is a 1.5% fee.
    expect(wrapper.get('[data-test="vault-staking-pool"]').text()).toContain('"margin":"1.5"');
    await wrapper.get('[data-test="vault-staking-pool"]').trigger('click');
    await wrapper.get('[data-test="vault-staking-propose"]').trigger('click');
    await vi.waitFor(() => expect(document.body.querySelector('[data-test="gov-sign-checked"]')).not.toBeNull());
    expect(router.currentRoute.value.name).not.toBe(GEROVAULT_SPEND_ROUTE);
    expect(sessionBody()).toBeUndefined();
    const sheet = document.body.querySelector('[data-test="stake-propose"]')?.textContent ?? '';
    expect(sheet).toContain(POOL);
    // Two lines, the registration and the delegation: one certificate each (GV-107).
    expect(sheet).toContain('gerovault.spend.sheet.stake.register');
    expect(sheet).toContain('gerovault.spend.sheet.stake.delegate');
    // The picker closed: the dialog carries the proposal now.
    expect(wrapper.find('[data-test="vault-staking-picker"]').exists()).toBe(false);
  });

  it('proposes withdrawing the whole reward balance when the vault has a vote delegate', async () => {
    const { wrapper } = await mountPanel({ active: true, pool_id: POOL, drep_id: 'drep_always_abstain', withdrawable_amount: '4200000' });
    expect(wrapper.get('[data-test="vault-staking-state"]').text()).toBe('[GERO] Gero Wallet');
    expect(wrapper.get('[data-test="vault-staking-vote"]').text()).toContain('Vote delegate: Always abstain');
    await wrapper.get('[data-test="vault-staking-withdraw"]').trigger('click');
    await vi.waitFor(() => expect(document.body.querySelector('[data-test="gov-sign-checked"]')).not.toBeNull());
    expect(document.body.querySelector('[data-test="stake-propose"]')?.textContent).toContain('4.2');
  });

  it('holds withdrawing and stopping back without a vote delegate, and says why', async () => {
    const { wrapper } = await mountPanel({ active: true, pool_id: POOL, drep_id: null, withdrawable_amount: '4200000' });
    expect(wrapper.get('[data-test="vault-staking-withdraw"]').attributes('disabled')).toBeDefined();
    expect(wrapper.get('[data-test="vault-staking-stop"]').attributes('disabled')).toBeDefined();
    expect(wrapper.get('[data-test="vault-staking-block"]').text()).toBe('Set a vote delegate first. Until then, the vault can\'t withdraw rewards or stop staking.');
    expect(wrapper.get('[data-test="vault-staking-vote"]').text()).toContain('gerovault.staking.voteMissing');
  });

  it('says so when the stake account cannot be read, rather than showing "not staking"', async () => {
    const { wrapper } = await mountPanel(new Error('offline'));
    expect(wrapper.find('[data-test="vault-staking-error"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="vault-staking-state"]').exists()).toBe(false);
  });
});
