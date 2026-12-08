// The vault's vote on one governance action (GV-93), mounted: refused for a vault that is not a
// registered DRep, a vote waiting for signatures shown as such, and a new vote built, signed in place
// and proposed. Text set in the script renders in English, template text as keys.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { GEROVAULT_PROPOSAL_CLIENT, type ProposalClient, type ProposalView } from '@/modules/gerovault/proposals/proposalClient';
import { buildVaultStake } from '@/modules/gerovault/spend/buildStake';
import { vaultUtxos } from '@/modules/gerovault/spend/buildSpend';
import { createUnsignedBundle, signingFileText } from '@/modules/gerovault/spend/bundle';
import VaultSignPanel from '@/modules/gerovault/spend/components/VaultSignPanel.vue';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, seededRandom, testReader, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { UnsignedTxBundle, VaultChainReader, VaultRecord } from '@/modules/gerovault/contracts';
import { drepVault, ownerWitnessFile } from './__fixtures__/govFixture';

const TIP = 70_000_000;
const WALLET_ID = 7;
const TX = 'cd'.repeat(32);

const spend = vi.hoisted(() => ({ load: null as unknown }));
vi.mock('@/modules/gerovault/spend/useVaultSpend', () => ({
  useVaultSpend: () => ({
    load: spend.load,
    wallet: computed(() => ({ type: 'Normal', encryptedPrivateKey: 'x', chain: 'cardano', network: 'Preprod' })),
    walletId: computed(() => WALLET_ID),
    currentSlot: computed(() => TIP),
    protocolParameters: computed(() => TEST_PARAMS),
    reload: async () => undefined,
  }),
}));
const sign = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/modules/gerovault/spend/signClient', () => ({ requestVaultWitnessFile: sign.request }));

import VaultVoteCard from './VaultVoteCard.vue';

enableAutoUnmount(afterEach);

let owners: TestOwner[];
let record: VaultRecord;
let context: VaultSpendContext;
let reader: VaultChainReader;

beforeAll(async () => {
  ({ owners, record } = await drepVault());
  context = await spendContextOf(record);
  ({ reader } = testReader([fundingTransaction([lovelaceOutput(context.baseAddress, 60_000_000n)])]));
});
beforeEach(() => {
  sign.request.mockReset();
  sign.request.mockImplementation(async (input: { bundle: UnsignedTxBundle }) => ownerWitnessFile(owners[0], context, input.bundle));
});

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const ACTION = { govActionId: `${TX}#1`, govActionIdCip129: null, txHash: TX, index: 1, title: 'Fund the docs', type: 'InfoAction' };

async function voteBundle(vote: 'yes' | 'no' | 'abstain'): Promise<UnsignedTxBundle> {
  const utxos = vaultUtxos(await reader.utxos(context.baseAddress), context);
  const built = await buildVaultStake({ context, utxos, action: { kind: 'vote', actionTxId: TX, actionIndex: 1, vote }, protocolParameters: TEST_PARAMS, currentSlot: TIP, random: seededRandom(4) });
  return createUnsignedBundle(context, built, reader.txCbor);
}

async function mountCard(options: { drep?: unknown; pending?: UnsignedTxBundle } = {}) {
  spend.load = ref({ status: 'ready', record, context, reader, knownVaults: [] });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/vaults/:vaultId/proposal/:proposalId', name: GEROVAULT_PROPOSAL_ROUTE, component: { render: () => null } },
      { path: '/vaults/:vaultId/governance', name: GEROVAULT_TAB_ROUTES.governance, component: { render: () => null } },
    ],
  });
  await router.push('/');
  const views: ProposalView[] = options.pending
    ? [{ vaultId: context.vaultId, proposalId: 'p1', status: 'open', memo: 'Vote Yes', proposedHere: false, signed: [context.owners[1]], rejects: [], cancelled: false, submitted: false, submittedHere: false, chunks: { have: 1, of: 1 }, unsent: 0, uploadFailed: false, createdAt: 1, updatedAt: 1 }]
    : [];
  const client = {
    list: vi.fn(async () => ({ room: { available: true }, proposals: views })),
    get: vi.fn(async () => ({ bundleText: options.pending ? signingFileText(options.pending) : undefined })),
    propose: vi.fn(async () => ({ proposalId: 'ef'.repeat(16) })),
  };
  const wrapper = mount(VaultVoteCard, {
    props: { vaultId: context.vaultId, action: ACTION, drepSource: async () => (options.drep === undefined ? { registered: true, votes: [] } : options.drep) },
    global: {
      plugins: [createTestVuetify(), router],
      provide: { [GEROVAULT_PROPOSAL_CLIENT as symbol]: client as unknown as ProposalClient },
      config: { globalProperties: mockGlobalProperties({ $t }) },
    },
  });
  await flushPromises();
  return { wrapper, router, client };
}

describe('the vault’s vote on an action', () => {
  it('is not offered for a vault that is not a registered DRep', async () => {
    const { wrapper } = await mountCard({ drep: null });
    expect(wrapper.find('[data-test="vault-vote-not-drep"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="vault-vote-propose"]').exists()).toBe(false);
  });

  it('shows the vote waiting for signatures, and the vault’s position', async () => {
    const { wrapper } = await mountCard({ pending: await voteBundle('yes') });
    expect(wrapper.get('[data-test="vault-vote-position"]').text()).toBe('Requested: Yes · 1 of 2');
    expect(wrapper.find('[data-test="vault-vote-proposed"]').exists()).toBe(true);
  });

  it('marks the vote the chain already has', async () => {
    const { wrapper } = await mountCard({ drep: { registered: true, votes: [{ proposal_id: 'gov_action1z', proposal_ref: `${TX}#1`, vote: 'Abstain' }] } });
    expect(wrapper.get('[data-test="vault-vote-position"]').text()).toBe('The vault voted Abstain');
  });

  it('refuses a rationale link without its file, before building anything', async () => {
    const { wrapper } = await mountCard();
    await wrapper.get('[data-test="vault-vote-no"]').trigger('click');
    await wrapper.get('[data-test="vault-vote-anchor-url"] input').setValue('https://example.org/why.jsonld');
    await wrapper.get('[data-test="vault-vote-propose"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('gerovault.drep.anchorIncomplete');
    expect(sign.request).not.toHaveBeenCalled();
  });

  it('builds the vote as the vault’s DRep, signs it here and proposes it', async () => {
    const { wrapper, router, client } = await mountCard();
    await wrapper.get('[data-test="vault-vote-no"]').trigger('click');
    await wrapper.get('[data-test="vault-vote-propose"]').trigger('click');
    await flushPromises();
    wrapper.findComponent(VaultSignPanel).vm.$emit('sign', 'right');
    await flushPromises();
    await flushPromises();
    const bundle = sign.request.mock.calls[0][0].bundle as UnsignedTxBundle;
    expect(Serialization.TransactionBody.fromCbor(HexBlob(bundle.bodyCbor)).toCore().votingProcedures).toEqual([{
      voter: { __typename: Cardano.VoterType.dRepScriptHash, credential: { type: Cardano.CredentialType.ScriptHash, hash: context.drep?.hash } },
      votes: [{ actionId: { id: TX, actionIndex: 1 }, votingProcedure: { vote: Cardano.Vote.no, anchor: null } }],
    }]);
    expect(client.propose).toHaveBeenCalledWith(WALLET_ID, context.vaultId, expect.objectContaining({ memo: 'Vote No · Fund the docs' }));
    expect(router.currentRoute.value.name).toBe(GEROVAULT_PROPOSAL_ROUTE);
  });
});
