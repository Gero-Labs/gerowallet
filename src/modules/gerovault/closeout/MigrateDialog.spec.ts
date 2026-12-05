// Move to a new vault (GV-32), mounted: only vaults this wallet accepted are offered, never a typed
// address; the moves are proposed with the migration's note, and the device remembers the vault it
// moves to and the transactions proposed. Text set in the script renders in English, template text
// as keys.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { GEROVAULT_CREATE_ROUTE, GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { GEROVAULT_PROPOSAL_CLIENT, type ProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import VaultSignPanel from '@/modules/gerovault/spend/components/VaultSignPanel.vue';
import { knownVaultsOf } from '@/modules/gerovault/spend/review';
import { spendContextOf, vaultBaseAddress, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, testOwner, testReader, testVaultRecord, type FundingTx, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { UnsignedTxBundle, VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import { drepVault, ownerWitnessFile } from '@/modules/gerovault/governance/__fixtures__/govFixture';
import type { GovProposalSpend } from '@/modules/gerovault/governance/useVaultGovProposal';

const sign = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/modules/gerovault/spend/signClient', () => ({ requestVaultWitnessFile: sign.request }));

import VaultCloseOutDialog from './VaultCloseOutDialog.vue';
import { GEROVAULT_DRILL_INPUTS, GEROVAULT_STORE, GEROVAULT_WALLET } from '@/modules/gerovault/detail/contextKeys';

enableAutoUnmount(afterEach);

const WALLET_ID = 7;
const NOW = 1_800_000_000_000;
let owners: TestOwner[];
let record: VaultRecord;
let target: VaultRecord;
let context: VaultSpendContext;
let funding: FundingTx;

beforeAll(async () => {
  ({ owners, record } = await drepVault());
  target = await testVaultRecord([owners[0], await testOwner(5)], 2, 0, { name: 'Payroll' });
  context = await spendContextOf(record);
  funding = fundingTransaction([lovelaceOutput(context.baseAddress, 120_000_000n)]);
});
beforeEach(() => {
  sign.request.mockReset();
  sign.request.mockImplementation(async (input: { bundle: UnsignedTxBundle }) => ownerWitnessFile(owners[0], context, input.bundle));
});

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const settle = async () => { await new Promise(r => setTimeout(r, 450)); await flushPromises(); await flushPromises(); };

/** `held`: the vaults this wallet holds (the dialog offers the others among them). */
async function mountDialog(extra: Record<string, unknown> = {}, held: () => VaultRecord[] = () => [record, target]) {
  const { reader } = testReader([funding]);
  const spend: GovProposalSpend = {
    load: ref({ status: 'ready', record, context, reader, knownVaults: knownVaultsOf(held(), record.vaultId) }),
    wallet: computed(() => ({ type: 'Normal', encryptedPrivateKey: 'x', chain: 'cardano', network: 'Preprod' })),
    walletId: computed(() => WALLET_ID),
    currentSlot: computed(() => 70_000_000),
    protocolParameters: computed(() => ({ ...TEST_PARAMS, stakeKeyDeposit: 2_000_000 })),
  };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/vaults/create', name: GEROVAULT_CREATE_ROUTE, component: { render: () => null } },
      { path: '/vaults/:vaultId/proposal/:proposalId', name: GEROVAULT_PROPOSAL_ROUTE, component: { render: () => null } },
      { path: '/vaults/:vaultId/proposals', name: GEROVAULT_TAB_ROUTES.proposals, component: { render: () => null } },
    ],
  });
  await router.push('/');
  const client = { propose: vi.fn(async () => ({ proposalId: 'ef'.repeat(16) })), sync: vi.fn(async () => ({ room: { available: true } })) };
  const update = vi.fn(async () => record);
  const accountSource = vi.fn(async () => ({ active: false, pool_id: null, drep_id: null, withdrawable_amount: '0' }));
  const drepSource = vi.fn(async () => null);
  const wrapper = mount(VaultCloseOutDialog, {
    props: { isOpen: true, vaultId: record.vaultId, spend, accountSource, drepSource, store: { update } as unknown as VaultStore, now: () => NOW, mode: 'migrate', ...extra },
    global: {
      plugins: [createTestVuetify(), router],
      // The new vault has spent once already: its first-spend drill (GV-21) takes no payment from a vault before that.
      provide: {
        [GEROVAULT_PROPOSAL_CLIENT as symbol]: client as unknown as ProposalClient,
        // The wallet's vaults, read for the drill of the vault it moves to.
        [GEROVAULT_STORE as symbol]: { list: async () => [record, target] } as unknown as VaultStore,
        [GEROVAULT_WALLET as symbol]: () => ({ walletId: WALLET_ID, network: 'preprod' }),
        [GEROVAULT_DRILL_INPUTS as symbol]: { state: async () => ({ kind: 'done' as const, txId: 'cd'.repeat(32) }), held: async () => ({ lovelace: 0n, assets: 0 }) },
      },
      config: { globalProperties: mockGlobalProperties({ $t }) },
    },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, router, client, update };
}

describe('moving a vault to a new one', () => {
  it('offers only the vaults this wallet accepted, never a typed address', async () => {
    await mountDialog();
    expect(document.body.querySelector('[data-test="close-out-destination"]')).toBeNull();
    const offered = Array.from(document.body.querySelectorAll('[data-test="migrate-vault"]')).map(e => e.textContent?.replace(/[⁦-⁩]/g, '').trim());
    expect(offered).toEqual(['Payroll']);
  });

  it('proposes the moves with the migration’s note and remembers where they go', async () => {
    const { wrapper, client, update, router } = await mountDialog();
    (document.body.querySelector('[data-test="migrate-vault"]') as HTMLButtonElement).click();
    await settle();
    const shown = Array.from(document.body.querySelectorAll('[data-test="close-out-sheets"] [data-test="chunked-address"]')).map(e => e.textContent?.replace(/\s+/g, ''));
    expect(shown).toEqual([vaultBaseAddress(target.network, target.paymentScriptHash, target.stakeScriptHash).bech32]);

    wrapper.findComponent(VaultSignPanel).vm.$emit('sign', 'right');
    await flushPromises();
    await flushPromises();
    expect(client.propose).toHaveBeenCalledWith(WALLET_ID, context.vaultId, expect.objectContaining({ memo: 'Migration to Payroll' }));
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe(GEROVAULT_PROPOSAL_ROUTE));
    const bundle = sign.request.mock.calls[0][0].bundle as UnsignedTxBundle;
    expect(update).toHaveBeenCalledWith(WALLET_ID, context.vaultId, {
      closeOut: {
        destination: vaultBaseAddress(target.network, target.paymentScriptHash, target.stakeScriptHash).bech32,
        startedAt: NOW,
        toVaultId: target.vaultId,
        batchTxIds: [bundle.txId],
      },
    });
  });

  it('opens with the vault a renewal made already picked (GV-70)', async () => {
    await mountDialog({ preferVaultId: target.vaultId });
    expect(document.body.querySelector('[data-test="migrate-vault"]')?.getAttribute('aria-checked')).toBe('true');
  });

  it('offers the new vault of a change of owners that another wallet on this device holds, picked (GV-110)', async () => {
    await mountDialog({ preferVaultId: target.vaultId, successorElsewhere: target }, () => [record]);
    const offered = Array.from(document.body.querySelectorAll('[data-test="migrate-vault"]'));
    expect(offered.map(e => e.textContent?.replace(/[⁦-⁩]/g, '').trim())).toEqual(['Payroll']);
    expect(offered[0].getAttribute('aria-checked')).toBe('true');
  });

  it('never offers such a vault that is not accepted, or of another network', async () => {
    await mountDialog({ successorElsewhere: { ...target, status: 'candidate' } }, () => [record]);
    expect(document.body.querySelectorAll('[data-test="migrate-vault"]')).toHaveLength(0);
  });

  it('picks nothing for a renewal vault that is not among the accepted vaults', async () => {
    await mountDialog({ preferVaultId: 'ee'.repeat(32) });
    expect(document.body.querySelector('[data-test="migrate-vault"]')?.getAttribute('aria-checked')).toBe('false');
  });
});
