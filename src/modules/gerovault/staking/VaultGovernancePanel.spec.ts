// The vault's Governance tab as the design canvas draws it (GV-92, GV-93), mounted. Text set in the
// script renders in English, template text as keys. Proposals are signed in place: the worker's
// witness file is a real one over the body built here.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { GovProposal } from '@/api/governance.types';
import { GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_SPEND_ROUTE, GEROVAULT_TAB_ROUTES, GEROVAULT_VOTE_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { GEROVAULT_PROPOSAL_CLIENT, type ProposalClient, type ProposalView } from '@/modules/gerovault/proposals/proposalClient';
import { buildVaultStake } from '@/modules/gerovault/spend/buildStake';
import { vaultUtxos } from '@/modules/gerovault/spend/buildSpend';
import { createUnsignedBundle, signingFileText } from '@/modules/gerovault/spend/bundle';
import VaultSignPanel from '@/modules/gerovault/spend/components/VaultSignPanel.vue';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, seededRandom, testReader, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { UnsignedTxBundle, VaultChainReader, VaultRecord } from '@/modules/gerovault/contracts';
import { drepVault, ownerWitnessFile } from '@/modules/gerovault/governance/__fixtures__/govFixture';

const TIP = 70_000_000;
const WALLET_ID = 7;
const TX_A = 'aa'.repeat(32);
const TX_B = 'bb'.repeat(32);
const TX_C = 'cc'.repeat(32);

const spend = vi.hoisted(() => ({ load: null as unknown }));
vi.mock('@/modules/gerovault/spend/useVaultSpend', () => ({
  useVaultSpend: () => ({
    load: spend.load,
    wallet: computed(() => ({ type: 'Normal', encryptedPrivateKey: 'x', chain: 'cardano', network: 'Preprod' })),
    walletId: computed(() => WALLET_ID),
    currentSlot: computed(() => TIP),
    protocolParameters: computed(() => ({ ...TEST_PARAMS, stakeKeyDeposit: 2_000_000, dRepDeposit: 500_000_000 })),
    reload: async () => undefined,
  }),
}));
const sign = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/modules/gerovault/spend/signClient', () => ({ requestVaultWitnessFile: sign.request }));
vi.mock('@/api/blockchain-api', () => ({ default: { getDRepById: vi.fn(async () => null) } }));

import VaultGovernancePanel from './VaultGovernancePanel.vue';

enableAutoUnmount(afterEach);

let owners: TestOwner[];
let withKeys: VaultRecord;
let withoutKeys: VaultRecord;
let context: VaultSpendContext;
let reader: VaultChainReader;

beforeAll(async () => {
  ({ owners, record: withKeys } = await drepVault());
  withoutKeys = { ...withKeys, drep: undefined };
  context = await spendContextOf(withKeys);
  ({ reader } = testReader([fundingTransaction([lovelaceOutput(context.baseAddress, 900_000_000n)])]));
});
beforeEach(() => {
  sign.request.mockReset();
  sign.request.mockImplementation(async (input: { bundle: UnsignedTxBundle }) => ownerWitnessFile(owners[0], context, input.bundle));
});

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const action = (over: Partial<GovProposal>): GovProposal => ({
  govActionId: `${TX_A}#0`, govActionIdCip129: null, txHash: TX_A, index: 0, slot: null, type: 'InfoAction', status: 'active',
  deposit: null, returnAddress: null, anchorUrl: null, anchorHash: null, title: 'Fund the docs', submittedEpoch: 200, expiresEpoch: 210, ...over,
});
const view = (proposalId: string, memo: string): ProposalView => ({
  vaultId: '', proposalId, status: 'open', memo, proposedHere: true, signed: [], rejects: [], cancelled: false, submitted: false,
  submittedHere: false, chunks: { have: 1, of: 1 }, unsent: 0, uploadFailed: false, createdAt: 1, updatedAt: 1,
});

async function voteBundle(txHash: string, vote: 'yes' | 'no' | 'abstain'): Promise<UnsignedTxBundle> {
  const utxos = vaultUtxos(await reader.utxos(context.baseAddress), context);
  const built = await buildVaultStake({ context, utxos, action: { kind: 'vote', actionTxId: txHash, actionIndex: 0, vote }, protocolParameters: TEST_PARAMS, currentSlot: TIP, random: seededRandom(3) });
  return createUnsignedBundle(context, built, reader.txCbor);
}

interface MountOptions {
  record?: VaultRecord;
  account?: unknown;
  drep?: unknown;
  actions?: readonly GovProposal[];
  pending?: { view: ProposalView; bundle: UnsignedTxBundle }[];
}

async function mountTab(options: MountOptions = {}) {
  const held = options.record ?? withKeys;
  spend.load = ref({ status: 'ready', record: held, context: await spendContextOf(held), reader, knownVaults: [] });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/vaults/:vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: { render: () => null } },
      { path: '/vaults/:vaultId/proposal/:proposalId', name: GEROVAULT_PROPOSAL_ROUTE, component: { render: () => null } },
      { path: '/vaults/:vaultId/proposals', name: GEROVAULT_TAB_ROUTES.proposals, component: { render: () => null } },
      { path: '/vaults/:vaultId/vote/:txHash/:index', name: GEROVAULT_VOTE_ROUTE, component: { render: () => null } },
      { path: '/governance/register', name: 'governanceRegister', component: { render: () => null } },
      { path: '/governance/actions', name: 'governanceActions', component: { render: () => null } },
      { path: '/governance/dreps', name: 'governanceDReps', component: { render: () => null } },
    ],
  });
  await router.push('/');
  const pending = options.pending ?? [];
  const client = {
    list: vi.fn(async () => ({ room: { available: true }, proposals: pending.map(p => p.view) })),
    get: vi.fn(async (_w: number, _v: string, id: string) => ({ bundleText: signingFileText(pending.find(p => p.view.proposalId === id)!.bundle) })),
    propose: vi.fn(async () => ({ proposalId: 'ef'.repeat(16) })),
  };
  const wrapper = mount(VaultGovernancePanel, {
    props: {
      vaultId: context.vaultId,
      accountSource: async () => options.account ?? { active: true, pool_id: null, drep_id: 'drep_always_abstain', withdrawable_amount: '0' },
      drepSource: async () => options.drep ?? null,
      actionsSource: async () => options.actions ?? [],
    },
    global: {
      plugins: [createTestVuetify(), router],
      provide: { [GEROVAULT_PROPOSAL_CLIENT as symbol]: client as unknown as ProposalClient },
      stubs: { VaultDRepKeysCard: { template: '<div data-test="keys-card" />' } },
      config: { globalProperties: mockGlobalProperties({ $t }) },
    },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, router, client };
}

const text = (wrapper: Awaited<ReturnType<typeof mountTab>>['wrapper'], test: string) => wrapper.get(`[data-test="${test}"]`).text();
const certificatesOf = (bundle: UnsignedTxBundle) => Serialization.TransactionBody.fromCbor(HexBlob(bundle.bodyCbor)).toCore().certificates;

describe('the vault Governance tab', () => {
  it('shows the vault’s voting status as a delegator, and its rewards locked without a vote delegate', async () => {
    const { wrapper } = await mountTab({ account: { active: true, pool_id: null, drep_id: null, withdrawable_amount: '5000000' } });
    expect(text(wrapper, 'vault-gov-current')).toBe('Not set');
    expect(text(wrapper, 'vault-gov-tile-stake')).toContain('900');
    expect(text(wrapper, 'vault-gov-tile-rewards')).toContain('5');
    expect(text(wrapper, 'vault-gov-alert')).toContain("can't be withdrawn");
  });

  it('marks the vote delegate already set, and says an unregistered vault is registered with it', async () => {
    const abstaining = await mountTab();
    expect(text(abstaining.wrapper, 'vault-gov-current')).toBe('Always abstain');
    expect(abstaining.wrapper.get('[data-test="vault-gov-choice-abstain"]').attributes('disabled')).toBeDefined();
    const unregistered = await mountTab({ account: { active: false, pool_id: null, drep_id: null, withdrawable_amount: '0' } });
    expect(unregistered.wrapper.find('[data-test="vault-gov-register-note"]').exists()).toBe(true);
  });

  it('proposes No confidence from the dialog, signed in place, and opens the proposal', async () => {
    const { wrapper, router, client } = await mountTab();
    await wrapper.get('[data-test="vault-gov-choice-noConfidence"]').trigger('click');
    await flushPromises();
    const panel = wrapper.findComponent(VaultSignPanel);
    expect(panel.exists()).toBe(true);
    panel.vm.$emit('sign', 'right');
    await flushPromises();
    const bundle = sign.request.mock.calls[0][0].bundle as UnsignedTxBundle;
    expect(certificatesOf(bundle)).toEqual([expect.objectContaining({ __typename: Cardano.CertificateType.VoteDelegation, dRep: { __typename: 'AlwaysNoConfidence' } })]);
    expect(client.propose).toHaveBeenCalledWith(WALLET_ID, context.vaultId, expect.objectContaining({ bundle }));
    await flushPromises();
    expect(router.currentRoute.value.name).toBe(GEROVAULT_PROPOSAL_ROUTE);
  });

  it('asks for the owners’ DRep keys before it offers registration, then opens Become a DRep for the vault', async () => {
    const waiting = await mountTab({ record: withoutKeys });
    expect(waiting.wrapper.find('[data-test="keys-card"]').exists()).toBe(true);
    expect(waiting.wrapper.get('[data-test="vault-gov-register"]').attributes('disabled')).toBeDefined();

    const { wrapper, router } = await mountTab({ drep: null });
    expect(text(wrapper, 'vault-gov-drep-id')).toContain(context.drep?.drepId.slice(0, 10));
    await wrapper.get('[data-test="vault-gov-register"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.name).toBe('governanceRegister');
    expect(router.currentRoute.value.query).toEqual({ vault: context.vaultId });
  });

  it('as a DRep, lists the open actions closing soonest first with the vault’s vote on each', async () => {
    const proposed = await voteBundle(TX_B, 'yes');
    const { wrapper } = await mountTab({
      drep: { registered: true, deposit: '400000000', active: true, expires_epoch_no: 300, votes: [{ proposal_id: 'gov_action1x', proposal_ref: `${TX_C}#0`, vote: 'No', block_time: 1, meta_url: 'https://example.org/r.jsonld' }] },
      actions: [
        action({ govActionId: `${TX_A}#0`, txHash: TX_A, title: 'Late one', expiresEpoch: 220 }),
        action({ govActionId: `${TX_B}#0`, txHash: TX_B, title: 'Proposed one', expiresEpoch: 205 }),
        action({ govActionId: `${TX_C}#0`, txHash: TX_C, title: 'Voted one', expiresEpoch: 210 }),
        action({ govActionId: `${'dd'.repeat(32)}#0`, txHash: 'dd'.repeat(32), status: 'expired' }),
      ],
      pending: [{ view: view('p1', 'Vote Yes · Proposed one'), bundle: proposed }],
    });
    expect(text(wrapper, 'vault-gov-current')).toBe('The vault is a DRep');
    expect(text(wrapper, 'vault-gov-tile-votes')).toContain('1');
    expect(text(wrapper, 'vault-gov-tile-rationale')).toContain('100%');
    expect(text(wrapper, 'vault-gov-tile-expires')).toContain('300');
    expect(wrapper.find('[data-test="vault-gov-make-drep"]').exists()).toBe(false);

    const rows = wrapper.findAll('[data-test^="vault-drep-action-"]');
    expect(rows.map(r => r.text())).toEqual([
      expect.stringContaining('Proposed one'),
      expect.stringContaining('Voted one'),
      expect.stringContaining('Late one'),
    ]);
    expect(rows.map(r => r.get('[data-test="vault-drep-vote-state"]').text())).toEqual([
      'Requested: Yes · 0 of 2',
      'The vault voted No',
      "The vault hasn't voted",
    ]);
    expect(rows[0].attributes('href')).toContain(`/vote/${TX_B}/0`);
    expect(text(wrapper, 'vault-gov-record')).toContain('Voted one');
    expect(text(wrapper, 'vault-gov-waiting')).toContain('Vote Yes · Proposed one');
  });

  it('retires the registered vault, refunding the deposit its record says was paid', async () => {
    const { wrapper } = await mountTab({ drep: { registered: true, deposit: '400000000', votes: [] } });
    await wrapper.get('[data-test="vault-drep-retire"]').trigger('click');
    await flushPromises();
    wrapper.findComponent(VaultSignPanel).vm.$emit('sign', 'right');
    await flushPromises();
    const bundle = sign.request.mock.calls[0][0].bundle as UnsignedTxBundle;
    expect(certificatesOf(bundle)).toEqual([expect.objectContaining({ __typename: Cardano.CertificateType.UnregisterDelegateRepresentative, deposit: 400_000_000n })]);
  });
});

