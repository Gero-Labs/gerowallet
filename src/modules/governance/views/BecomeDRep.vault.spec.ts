// Become a DRep with a GeroVault vault as the signer (`?vault=<id>`, GV-93): the vault's own DRep id
// and address, its registration read from the chain's record, and retiring as a vault proposal this
// owner signs here. The single-wallet flow is not touched.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { networkStore } from '@/stores/networkStore';
import { walletStore } from '@/stores/walletStore';
import { GEROVAULT_PROPOSAL_CLIENT, type ProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import VaultSignPanel from '@/modules/gerovault/spend/components/VaultSignPanel.vue';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, testReader, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { UnsignedTxBundle, VaultChainReader, VaultRecord } from '@/modules/gerovault/contracts';
import { drepVault, ownerWitnessFile } from '@/modules/gerovault/governance/__fixtures__/govFixture';

const TIP = 70_000_000;
const WALLET_ID = 7;

const route = vi.hoisted(() => ({ query: {} as Record<string, string> }));
const push = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('vue-router', async importOriginal => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => ({ params: {}, query: route.query }),
  useRouter: () => ({ push, replace: vi.fn() }),
}));
const spend = vi.hoisted(() => ({ load: null as unknown }));
vi.mock('@/modules/gerovault/spend/useVaultSpend', () => ({
  useVaultSpend: () => ({
    load: spend.load,
    wallet: computed(() => ({ type: 'Normal', encryptedPrivateKey: 'x', chain: 'cardano', network: 'Preprod' })),
    walletId: computed(() => WALLET_ID),
    currentSlot: computed(() => TIP),
    protocolParameters: computed(() => ({ ...TEST_PARAMS, dRepDeposit: 500_000_000 })),
    reload: async () => undefined,
  }),
}));
const chain = vi.hoisted(() => ({ record: null as unknown }));
vi.mock('@/modules/gerovault/governance/vaultDRepSource', () => ({ koiosDRepSource: () => async () => chain.record }));
vi.mock('@/stores/featureFlagsStore', async importOriginal => {
  const original = await importOriginal<typeof import('@/stores/featureFlagsStore')>();
  const store = { ...original.featureFlagsStore, isVaultsEnabled: () => true };
  return { ...original, featureFlagsStore: store, default: store };
});
const sign = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/modules/gerovault/spend/signClient', () => ({ requestVaultWitnessFile: sign.request }));

import BecomeDRep from './BecomeDRep.vue';

enableAutoUnmount(afterEach);

let owners: TestOwner[];
let record: VaultRecord;
let context: VaultSpendContext;
let reader: VaultChainReader;

beforeAll(async () => {
  ({ owners, record } = await drepVault());
  record = { ...record, name: 'Ops treasury' };
  context = await spendContextOf(record);
  ({ reader } = testReader([fundingTransaction([lovelaceOutput(context.baseAddress, 900_000_000n)])]));
});
beforeEach(() => {
  walletStore.loggedWallet = { id: WALLET_ID, chain: 'Cardano', network: 'Preprod', type: 'Normal' } as never;
  networkStore.epochParams = { ...TEST_PARAMS, dRepDeposit: 500_000_000 } as never;
  spend.load = ref({ status: 'ready', record, context, reader, knownVaults: [] });
  push.mockClear();
  sign.request.mockReset();
  sign.request.mockImplementation(async (input: { bundle: UnsignedTxBundle }) => ownerWitnessFile(owners[0], context, input.bundle));
});

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);

async function mountPage(query: Record<string, string>) {
  route.query = query;
  const propose = vi.fn(async () => ({ proposalId: 'ef'.repeat(16) }));
  const wrapper = mount(BecomeDRep, {
    global: {
      plugins: [createTestVuetify()],
      provide: { [GEROVAULT_PROPOSAL_CLIENT as symbol]: { propose } as unknown as ProposalClient },
      config: { globalProperties: mockGlobalProperties({ $t }) },
      stubs: { KeystoneSignDialog: true, TransactionAuthSection: { name: 'TransactionAuthSection', template: '<div data-test="wallet-auth" />' } },
    },
  });
  await flushPromises();
  await flushPromises();
  return { wrapper, propose };
}

describe('Become a DRep for a vault', () => {
  it('names the vault and its own DRep id, and offers registration while the chain has none', async () => {
    chain.record = null;
    const { wrapper } = await mountPage({ vault: context.vaultId });
    expect(wrapper.text()).toContain('gerovault.gov.become.title {"vault":"Ops treasury"}');
    expect(wrapper.find('.become-drep__steps').exists()).toBe(true);
    expect(wrapper.find('.become-drep__registered').exists()).toBe(false);
  });

  it('retires a registered vault as a proposal this owner signs here, refunding what it paid', async () => {
    chain.record = { registered: true, deposit: '400000000', votes: [] };
    const { wrapper, propose } = await mountPage({ vault: context.vaultId });
    expect(wrapper.find('.become-drep__registered').exists()).toBe(true);
    expect(wrapper.text()).toContain(context.drep?.drepId.slice(0, 7));
    expect(wrapper.text()).toContain('₳400');
    await wrapper.get('.become-drep__registered .g-btn').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="wallet-auth"]').exists()).toBe(false);
    wrapper.findComponent(VaultSignPanel).vm.$emit('sign', 'right');
    await flushPromises();
    const bundle = sign.request.mock.calls[0][0].bundle as UnsignedTxBundle;
    expect(Serialization.TransactionBody.fromCbor(HexBlob(bundle.bodyCbor)).toCore().certificates).toEqual([
      expect.objectContaining({ __typename: Cardano.CertificateType.UnregisterDelegateRepresentative, deposit: 400_000_000n }),
    ]);
    expect(propose).toHaveBeenCalledWith(WALLET_ID, context.vaultId, expect.objectContaining({ memo: 'Retire the vault as a DRep' }));
  });

  it('runs the profile steps again for a registered vault asked to update', async () => {
    chain.record = { registered: true, deposit: '500000000', votes: [] };
    const { wrapper } = await mountPage({ vault: context.vaultId, update: '1' });
    expect(wrapper.find('.become-drep__registered').exists()).toBe(false);
    expect(wrapper.find('.become-drep__steps').exists()).toBe(true);
    // An update, so the steps say so: no deposit step, and no "Update profile" of the single-wallet kind.
    // The step labels are built in the script, so they go through the real translator.
    expect(wrapper.find('.become-drep__steps').text()).toContain('Host the new file');
    expect(wrapper.find('.become-drep__steps').text()).not.toContain('Deposit and keys');
    expect(wrapper.find('[data-test="become-drep-update-source"]').exists()).toBe(false);
  });

  it('offers no single-wallet update on a registered vault’s panel', async () => {
    chain.record = { registered: true, deposit: '500000000', votes: [] };
    const { wrapper } = await mountPage({ vault: context.vaultId });
    expect(wrapper.find('.become-drep__registered').exists()).toBe(true);
    expect(wrapper.find('[data-test="become-drep-update"]').exists()).toBe(false);
  });
});
