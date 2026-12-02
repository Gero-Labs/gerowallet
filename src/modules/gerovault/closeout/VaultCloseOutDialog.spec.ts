// Close out (GV-91), mounted: a destination at the vault's own script is refused; a key address
// plans the sweep, shows every proposal's sheet labelled Close-out, and this owner signs in place,
// which also remembers the close-out; with the stake registered one UTxO stays and the waiting
// period is shown. Text set in the script renders in English, template text as keys.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { GEROVAULT_PROPOSAL_CLIENT, type ProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import VaultSignPanel from '@/modules/gerovault/spend/components/VaultSignPanel.vue';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, testReader, type FundingTx, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { UnsignedTxBundle, VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import { drepVault, ownerWitnessFile, signedByOwners } from '@/modules/gerovault/governance/__fixtures__/govFixture';
import type { GovProposalSpend } from '@/modules/gerovault/governance/useVaultGovProposal';
import { buildVaultStake } from '@/modules/gerovault/spend/buildStake';

const sign = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/modules/gerovault/spend/signClient', () => ({ requestVaultWitnessFile: sign.request }));

import VaultCloseOutDialog from './VaultCloseOutDialog.vue';

enableAutoUnmount(afterEach);

const WALLET_ID = 7;
const NOW = 1_800_000_000_000;
let owners: TestOwner[];
let record: VaultRecord;
let context: VaultSpendContext;
let funding: FundingTx;

beforeAll(async () => {
  ({ owners, record } = await drepVault());
  context = await spendContextOf(record);
  funding = fundingTransaction([
    lovelaceOutput(context.baseAddress, 300_000_000n),
    lovelaceOutput(context.baseAddress, 1_840_000n),
  ]);
});
beforeEach(() => {
  sign.request.mockReset();
  sign.request.mockImplementation(async (input: { bundle: UnsignedTxBundle }) => ownerWitnessFile(owners[0], context, input.bundle));
});

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const settle = async () => { await new Promise(r => setTimeout(r, 450)); await flushPromises(); await flushPromises(); };

async function mountDialog(options: {
  registered?: boolean;
  funding?: FundingTx;
  emptiedAt?: number;
  drep?: boolean;
  /** A restored vault: the registration its history holds, or a history longer than the scan reads. */
  noDRepKeys?: { registration?: FundingTx; fullHistory?: boolean };
  /** The close-out this device stored. */
  closeOut?: VaultRecord['closeOut'];
} = {}) {
  const used = options.funding ?? funding;
  const registration = options.noDRepKeys?.registration;
  const { reader } = testReader(registration ? [used, registration] : [used]);
  if (options.emptiedAt !== undefined) vi.mocked(reader.history).mockResolvedValue([{ txHash: used.id, blockHeight: 100, blockTime: options.emptiedAt / 1000 }]);
  if (registration) vi.mocked(reader.history).mockResolvedValue([{ txHash: registration.id, blockHeight: 90, blockTime: 1 }]);
  // Every page full: 100 rows of the same transaction, which holds no registration.
  if (options.noDRepKeys?.fullHistory) vi.mocked(reader.history).mockResolvedValue(Array.from({ length: 100 }, () => ({ txHash: used.id, blockHeight: 100, blockTime: 1 })));
  // A restored vault: this device holds none of the owners' DRep keys, so it has no DRep script.
  const shownRecord = {
    ...record,
    ...(options.noDRepKeys ? { drep: undefined } : {}),
    ...(options.closeOut ? { closeOut: options.closeOut } : {}),
  };
  const shownContext = options.noDRepKeys ? await spendContextOf(shownRecord as VaultRecord) : context;
  const spend: GovProposalSpend = {
    load: ref({ status: 'ready', record: shownRecord, context: shownContext, reader, knownVaults: [] }),
    wallet: computed(() => ({ type: 'Normal', encryptedPrivateKey: 'x', chain: 'cardano', network: 'Preprod' })),
    walletId: computed(() => WALLET_ID),
    currentSlot: computed(() => 70_000_000),
    protocolParameters: computed(() => ({ ...TEST_PARAMS, stakeKeyDeposit: 2_000_000 })),
  };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/vaults/:vaultId/proposal/:proposalId', name: GEROVAULT_PROPOSAL_ROUTE, component: { render: () => null } },
      { path: '/vaults/:vaultId/proposals', name: GEROVAULT_TAB_ROUTES.proposals, component: { render: () => null } },
    ],
  });
  await router.push('/');
  const client = {
    propose: vi.fn(async () => ({ proposalId: 'ef'.repeat(16) })),
    sync: vi.fn(async () => ({ room: { available: true } })),
  };
  const update = vi.fn(async () => record);
  const accountSource = vi.fn(async () => ({ active: options.registered ?? false, pool_id: null, drep_id: null, withdrawable_amount: '0' }));
  // `drep: false` with a registration: the chain says that DRep retired.
  const drepSource = vi.fn(async () => (options.drep ? { registered: true, deposit: '500000000', votes: [] } : options.drep === false ? { registered: false, deposit: null, votes: [] } : null));
  const wrapper = mount(VaultCloseOutDialog, {
    props: { isOpen: true, vaultId: record.vaultId, spend, accountSource, drepSource, store: { update } as unknown as VaultStore, now: () => NOW },
    global: {
      plugins: [createTestVuetify(), router],
      provide: { [GEROVAULT_PROPOSAL_CLIENT as symbol]: client as unknown as ProposalClient },
      config: { globalProperties: mockGlobalProperties({ $t }) },
    },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, router, client, update };
}

const byTest = (test: string) => document.body.querySelector(`[data-test="${test}"]`);
async function setDestination(value: string): Promise<void> {
  const field = document.body.querySelector('[data-test="close-out-destination"] input') as HTMLInputElement;
  field.value = value;
  field.dispatchEvent(new Event('input'));
  await settle();
}

describe('closing out a vault', () => {
  it('refuses the vault’s own address as the destination, and builds nothing', async () => {
    await mountDialog();
    await setDestination(context.baseAddress);
    expect(document.body.textContent).toContain("This is the vault's own address");
    expect(byTest('close-out-sheets')).toBeNull();
  });

  it('withdraws everything to a key address, each sheet labelled, and remembers the close-out once signed', async () => {
    const { wrapper, router, client, update } = await mountDialog();
    await setDestination(payeeAddress('a1'));
    expect(byTest('close-out-sheets')?.querySelectorAll('[data-test="sheet-close-out"]')).toHaveLength(1);
    const shown = Array.from(document.body.querySelectorAll('[data-test="close-out-sheets"] [data-test="chunked-address"]')).map(e => e.textContent?.replace(/\s+/g, ''));
    expect(shown).toEqual([payeeAddress('a1')]);

    wrapper.findComponent(VaultSignPanel).vm.$emit('sign', 'right');
    await flushPromises();
    await flushPromises();
    expect(client.propose).toHaveBeenCalledWith(WALLET_ID, context.vaultId, expect.objectContaining({ memo: 'Close-out' }));
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe(GEROVAULT_PROPOSAL_ROUTE));
    const bundle = sign.request.mock.calls[0][0].bundle as UnsignedTxBundle;
    expect(update).toHaveBeenCalledWith(WALLET_ID, context.vaultId, { closeOut: { destination: payeeAddress('a1'), startedAt: NOW, batchTxIds: [bundle.txId] } });
  });

  it('counts the wait from the chain on a co-owner’s device, and offers ending staking once it is over', async () => {
    const kept = fundingTransaction([lovelaceOutput(context.baseAddress, 2_000_000n)], 9);
    // This device made no close-out of its own: the sweep that left the kept UTxO was 16 days ago.
    await mountDialog({ registered: true, funding: kept, emptiedAt: NOW - 16 * 24 * 3600 * 1000 });
    await setDestination(payeeAddress('a1'));
    expect(byTest('close-out-waiting')).toBeNull();
    expect(byTest('close-out-start')).toBeNull();
    expect(byTest('close-out-sheets')?.querySelectorAll('[data-test="sheet-close-out"]')).toHaveLength(1);
  });

  it('retires a registered DRep first: no sweep is built or signable while its deposit waits', async () => {
    await mountDialog({ drep: true });
    await setDestination(payeeAddress('a1'));
    expect(byTest('close-out-drep')?.textContent).toContain('gerovault.closeOut.drepFirst');
    expect(byTest('close-out-drep')?.textContent).toContain('500');
    expect(byTest('close-out-retire-drep')).not.toBeNull();
    expect(byTest('close-out-sheets')).toBeNull();
    expect(byTest('close-out-closed')).toBeNull();
  });

  it('finds the DRep of a vault whose DRep keys this device does not hold, from the vault’s history, and asks for the keys before retiring', async () => {
    const built = await buildVaultStake({
      context,
      utxos: await testReader([funding]).reader.utxos(context.baseAddress),
      action: { kind: 'drep_register', depositLovelace: 2_000_000n },
      protocolParameters: TEST_PARAMS,
      currentSlot: 70_000_000,
    });
    // The registration as it went on chain: signed by two of the three owners.
    const registration: FundingTx = { id: built.txId, cbor: signedByOwners(owners.slice(0, 2), context, built.txId, built.bodyCbor), utxos: [] };
    await mountDialog({ drep: true, noDRepKeys: { registration } });
    await setDestination(payeeAddress('a1'));
    expect(byTest('close-out-drep')).not.toBeNull();
    expect(byTest('close-out-sheets')).toBeNull();
    // Retiring needs the DRep script: no Retire button that could only fail, the way to restore the keys instead.
    expect(byTest('close-out-retire-drep')).toBeNull();
    expect(byTest('close-out-drep-drepKeysFirst')?.textContent).toContain('gerovault.closeOut.drepKeysFirst');
    // No refund promised for a DRep this device has not tied to the vault.
    expect(byTest('close-out-drep')?.textContent).not.toContain('gerovault.closeOut.drepFirst');
  });

  it('waits for the owners’ DRep keys before sweeping past a registration the chain says retired: it may not be the vault’s', async () => {
    const built = await buildVaultStake({
      context,
      utxos: await testReader([funding]).reader.utxos(context.baseAddress),
      action: { kind: 'drep_register', depositLovelace: 2_000_000n },
      protocolParameters: TEST_PARAMS,
      currentSlot: 70_000_000,
    });
    const registration: FundingTx = { id: built.txId, cbor: signedByOwners(owners.slice(0, 2), context, built.txId, built.bodyCbor), utxos: [] };
    await mountDialog({ drep: false, noDRepKeys: { registration } });
    await setDestination(payeeAddress('a1'));
    expect(byTest('close-out-drep-drepKeysCheck')?.textContent).toContain('gerovault.closeOut.drepKeysCheck');
    expect(byTest('close-out-retire-drep')).toBeNull();
    expect(byTest('close-out-sheets')).toBeNull();
  });

  it('asks an empty vault for the owners’ DRep keys before a deposit, while a registered candidate is unresolved', async () => {
    const built = await buildVaultStake({
      context,
      utxos: await testReader([funding]).reader.utxos(context.baseAddress),
      action: { kind: 'drep_register', depositLovelace: 2_000_000n },
      protocolParameters: TEST_PARAMS,
      currentSlot: 70_000_000,
    });
    const registration: FundingTx = { id: built.txId, cbor: signedByOwners(owners.slice(0, 2), context, built.txId, built.bodyCbor), utxos: [] };
    // The vault holds nothing; the chain says the candidate is still registered.
    const elsewhere = fundingTransaction([lovelaceOutput(payeeAddress('b1'), 2_000_000n)], 12);
    await mountDialog({ drep: true, funding: elsewhere, noDRepKeys: { registration } });
    await settle();
    expect(byTest('close-out-drep-drepKeysFirst')?.textContent).toContain('gerovault.closeOut.drepKeysFirst');
    // No "send it 2 ADA, then retire it": this device cannot build that retirement yet.
    expect(byTest('close-out-needs-input')).toBeNull();
    expect(byTest('close-out-closed')).toBeNull();
  });

  it('never shows an empty vault Closed, or saves it so, while its history is longer than the scan reads', async () => {
    const elsewhere = fundingTransaction([lovelaceOutput(payeeAddress('b1'), 2_000_000n)], 11);
    const { update } = await mountDialog({
      funding: elsewhere,
      noDRepKeys: { fullHistory: true },
      closeOut: { destination: payeeAddress('a1'), startedAt: NOW - 1000, batchTxIds: [] },
    });
    await settle();
    expect(byTest('close-out-drep-drepUnchecked')?.textContent).toContain('gerovault.closeOut.drepUnchecked');
    expect(byTest('close-out-closed')).toBeNull();
    expect(byTest('close-out-remove')).toBeNull();
    expect(update).not.toHaveBeenCalled();
  });

  it('drops the built sweep the moment the destination changes, and saves the destination the signed batch pays', async () => {
    const { wrapper, update } = await mountDialog();
    await setDestination(payeeAddress('a1'));
    expect(wrapper.findComponent(VaultSignPanel).exists()).toBe(true);
    const field = document.body.querySelector('[data-test="close-out-destination"] input') as HTMLInputElement;
    field.value = payeeAddress('a2');
    field.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(byTest('close-out-sheets')).toBeNull();
    expect(wrapper.findComponent(VaultSignPanel).exists()).toBe(false);
    await settle();
    wrapper.findComponent(VaultSignPanel).vm.$emit('sign', 'right');
    await vi.waitFor(() => expect(update).toHaveBeenCalled());
    expect(update).toHaveBeenCalledWith(WALLET_ID, context.vaultId, expect.objectContaining({ closeOut: expect.objectContaining({ destination: payeeAddress('a2') }) }));
  });

  it('keeps one UTxO while the vault stakes, and says from when staking can end', async () => {
    await mountDialog({ registered: true });
    await setDestination(payeeAddress('a1'));
    expect(byTest('close-out-waiting')).not.toBeNull();
    // The 300 ADA leave; the 1.84 ADA stay for ending staking.
    expect(byTest('close-out-sweep-total')?.textContent).toContain('300');
    expect(byTest('close-out-sweep-total')?.textContent).not.toContain('301');
  });
});
