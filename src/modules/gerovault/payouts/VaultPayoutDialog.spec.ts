// Pay contributors (GV-94), mounted: a list with a row to fix builds nothing; a clean list shows its
// receipt, this owner signs in place, and the payout goes to the co-owners as a proposal. Text set in
// the script renders in English, template text as keys.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_SPEND_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { GEROVAULT_PROPOSAL_CLIENT, type ProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import VaultSignPanel from '@/modules/gerovault/spend/components/VaultSignPanel.vue';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, testReader, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { UnsignedTxBundle, VaultChainReader, VaultRecord } from '@/modules/gerovault/contracts';
import { drepVault, ownerWitnessFile } from '@/modules/gerovault/governance/__fixtures__/govFixture';
import type { GovProposalSpend } from '@/modules/gerovault/governance/useVaultGovProposal';

const sign = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/modules/gerovault/spend/signClient', () => ({ requestVaultWitnessFile: sign.request }));

import VaultPayoutDialog from './VaultPayoutDialog.vue';

enableAutoUnmount(afterEach);

const WALLET_ID = 7;
let owners: TestOwner[];
let record: VaultRecord;
let context: VaultSpendContext;
let reader: VaultChainReader;

beforeAll(async () => {
  ({ owners, record } = await drepVault());
  context = await spendContextOf(record);
  ({ reader } = testReader([fundingTransaction([lovelaceOutput(context.baseAddress, 300_000_000n)])]));
});
beforeEach(() => {
  sign.request.mockReset();
  sign.request.mockImplementation(async (input: { bundle: UnsignedTxBundle }) => ownerWitnessFile(owners[0], context, input.bundle));
});

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const settle = async () => { await new Promise(r => setTimeout(r, 450)); await flushPromises(); await flushPromises(); };

async function mountDialog() {
  const spend: GovProposalSpend = {
    load: ref({ status: 'ready', record, context, reader, knownVaults: [] }),
    wallet: computed(() => ({ type: 'Normal', encryptedPrivateKey: 'x', chain: 'cardano', network: 'Preprod' })),
    walletId: computed(() => WALLET_ID),
    currentSlot: computed(() => 70_000_000),
    protocolParameters: computed(() => TEST_PARAMS),
  };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/vaults/:vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: { render: () => null } },
      { path: '/vaults/:vaultId/proposal/:proposalId', name: GEROVAULT_PROPOSAL_ROUTE, component: { render: () => null } },
      { path: '/vaults/:vaultId/proposals', name: GEROVAULT_TAB_ROUTES.proposals, component: { render: () => null } },
    ],
  });
  await router.push('/');
  const client = {
    propose: vi.fn(async () => ({ proposalId: 'ef'.repeat(16) })),
    sync: vi.fn(async () => ({ room: { available: true } })),
  };
  const wrapper = mount(VaultPayoutDialog, {
    props: { isOpen: true, spend, vaultName: 'Builders guild' },
    global: {
      plugins: [createTestVuetify(), router],
      provide: { [GEROVAULT_PROPOSAL_CLIENT as symbol]: client as unknown as ProposalClient },
      config: { globalProperties: mockGlobalProperties({ $t }) },
    },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, router, client };
}

const byTest = (test: string) => document.body.querySelector(`[data-test="${test}"]`);
/** The dialog renders into the page body: its fields are set there. */
async function setField(test: string, value: string): Promise<void> {
  const field = document.body.querySelector(`[data-test="${test}"] textarea, [data-test="${test}"] input`) as HTMLInputElement;
  field.value = value;
  field.dispatchEvent(new Event('input'));
  await flushPromises();
}

describe('paying contributors from a vault', () => {
  it('builds nothing while a row needs fixing, and says which', async () => {
    const { wrapper } = await mountDialog();
    await setField('payout-list', `${payeeAddress('a1')}, 10\nnot an address, 5`);
    await settle();
    expect(byTest('payout-problem')?.textContent).toContain('2');
    expect(byTest('payout-receipt')).toBeNull();
    expect(byTest('payout-sheets')).toBeNull();
    // Only the row to fix is listed, never a payable row with a shortened address.
    expect(document.body.querySelectorAll('[data-test="payout-table"] tbody tr')).toHaveLength(1);
    expect(wrapper.findComponent(VaultSignPanel).exists()).toBe(false);
  });

  it('shows the receipt, signs in place and proposes the payout with the note', async () => {
    const { wrapper, router, client } = await mountDialog();
    await setField('payout-list', `${payeeAddress('a1')}, 10\n${payeeAddress('a2')}, 20.5`);
    await setField('payout-memo', 'Guild payroll · November');
    await settle();
    expect(byTest('payout-receipt')?.textContent).toContain('30.5');
    // Every destination in full, from this device's review, before the signature (GV-62).
    const shown = Array.from(document.body.querySelectorAll('[data-test="payout-sheets"] [data-test="chunked-address"]')).map(e => e.textContent?.replace(/\s+/g, ''));
    expect(shown).toEqual([payeeAddress('a1'), payeeAddress('a2')]);
    expect(byTest('payout-table')).toBeNull();
    wrapper.findComponent(VaultSignPanel).vm.$emit('sign', 'right');
    await flushPromises();
    await flushPromises();
    const bundle = sign.request.mock.calls[0][0].bundle as UnsignedTxBundle;
    const outputs = Serialization.TransactionBody.fromCbor(HexBlob(bundle.bodyCbor)).toCore().outputs;
    expect(outputs.slice(0, 2).map(o => o.value.coins)).toEqual([10_000_000n, 20_500_000n]);
    expect(client.propose).toHaveBeenCalledWith(WALLET_ID, context.vaultId, expect.objectContaining({ memo: 'Guild payroll · November' }));
    expect(client.sync).not.toHaveBeenCalled();
    await flushPromises();
    expect(router.currentRoute.value.name).toBe(GEROVAULT_PROPOSAL_ROUTE);
  });
});
