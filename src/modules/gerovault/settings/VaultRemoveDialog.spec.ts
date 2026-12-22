// Remove from this wallet (GV-90), mounted: what the vault holds decides whether the owner types the
// vault's name and is offered Close out first; the worker's refusal to remove while a cancel
// is unsent is shown, and nothing is removed then. Text set in the script renders in English,
// template text as keys.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { GEROVAULT_PROPOSAL_CLIENT, ProposalClientError, type ProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import { testOwner, testVaultRecord } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { drepVault } from '@/modules/gerovault/governance/__fixtures__/govFixture';
import VaultRemoveDialog from './VaultRemoveDialog.vue';

enableAutoUnmount(afterEach);

let record: VaultRecord;
beforeAll(async () => {
  record = await testVaultRecord([await testOwner(1), await testOwner(2)], 2, 0, { name: 'Ops treasury' });
});

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const SELF = 'ab'.repeat(28);

interface Setup {
  lovelace?: bigint;
  stake?: { registered: boolean; rewards: string } | Error;
  leave?: () => Promise<unknown>;
  mineOpen?: number;
  /** Another record than the plain one (a vault with DRep keys). */
  record?: VaultRecord;
  /** The vault's DRep record: registered, never seen (null), or unreadable. */
  drep?: boolean | Error;
}

async function mountDialog(setup: Setup = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
    ],
  });
  await router.push('/');
  const proposals = Array.from({ length: setup.mineOpen ?? 0 }, (_, i) => ({
    vaultId: record.vaultId, proposalId: `${i}`.repeat(32), status: 'open', memo: '', proposer: SELF, proposedHere: true,
    signed: [], rejects: [], cancelled: false, submitted: false, submittedHere: false, chunks: { have: 1, of: 1 }, unsent: 0, uploadFailed: false, createdAt: 0, updatedAt: 0,
  }));
  const client = {
    list: vi.fn(async () => ({ room: { available: true, deviceCredential: SELF }, proposals })),
    leave: vi.fn(setup.leave ?? (async () => ({ cancelled: setup.mineOpen ?? 0, left: true }))),
  };
  const stake = setup.stake ?? { registered: false, rewards: '0' };
  const stakeSource = vi.fn(async () => {
    if (stake instanceof Error) throw stake;
    return { active: stake.registered, pool_id: null, drep_id: null, withdrawable_amount: stake.rewards };
  });
  // The vault's history, read for a DRep registration when this device holds no DRep keys: none here.
  const historyReader = { history: vi.fn(async () => []), txCbor: vi.fn(async () => new Map<string, string>()) };
  const drepSource = vi.fn(async () => {
    if (setup.drep instanceof Error) throw setup.drep;
    return setup.drep ? { registered: true, deposit: '500000000', votes: [] } : null;
  });
  const wrapper = mount(VaultRemoveDialog, {
    props: { isOpen: true, record: setup.record ?? record, walletId: 7, balance: { lovelace: setup.lovelace ?? 0n, assets: [] }, stakeSource, drepSource, historyReader },
    global: {
      plugins: [createTestVuetify(), router],
      provide: { [GEROVAULT_PROPOSAL_CLIENT as symbol]: client as unknown as ProposalClient },
      config: { globalProperties: mockGlobalProperties({ $t }) },
    },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, client, router };
}

const byTest = (test: string) => document.body.querySelector(`[data-test="${test}"]`);
const confirmButton = () => byTest('vault-remove-confirm') as HTMLButtonElement;
async function type(value: string): Promise<void> {
  const field = document.body.querySelector('[data-test="vault-remove-typed"] input') as HTMLInputElement;
  field.value = value;
  field.dispatchEvent(new Event('input'));
  await flushPromises();
}

describe('removing a vault from this wallet', () => {
  it('asks for the vault’s name typed while it holds funds, and offers to close it out first', async () => {
    const { wrapper, client } = await mountDialog({ lovelace: 18_104_370_000n });
    expect(byTest('vault-remove-holds')).not.toBeNull();
    expect(confirmButton().disabled).toBe(true);
    await type('Ops treas');
    expect(confirmButton().disabled).toBe(true);
    await type('Ops treasury ');
    expect(confirmButton().disabled).toBe(false);

    confirmButton().click();
    await flushPromises();
    expect(client.leave).toHaveBeenCalledWith(7, record.vaultId, false);
    expect(wrapper.emitted('removed')).toHaveLength(1);
  });

  it('offers Close out first while the vault holds funds, which sends everything and ends staking', async () => {
    const { wrapper, client } = await mountDialog({ lovelace: 5_000_000n });
    expect(byTest('vault-remove-close-out')?.textContent).toContain('gerovault.remove.closeOutFirst');
    (byTest('vault-remove-close-out') as HTMLButtonElement).click();
    await flushPromises();
    expect(wrapper.emitted('closeOut')).toHaveLength(1);
    expect(client.leave).not.toHaveBeenCalled();
  });

  it('offers Close out first too while only the stake is left, which Send could not end', async () => {
    const { wrapper } = await mountDialog({ stake: { registered: true, rewards: '0' } });
    (byTest('vault-remove-close-out') as HTMLButtonElement).click();
    await flushPromises();
    expect(wrapper.emitted('closeOut')).toHaveLength(1);
  });

  it('offers no Close out for a candidate, which is never spent from', async () => {
    await mountDialog({ lovelace: 5_000_000n, record: { ...record, status: 'candidate' } as VaultRecord });
    expect(byTest('vault-remove-holds')).not.toBeNull();
    expect(byTest('vault-remove-close-out')).toBeNull();
  });

  it('asks for it too while the vault is registered for staking, or its stake cannot be read', async () => {
    await mountDialog({ stake: { registered: true, rewards: '0' } });
    expect(byTest('vault-remove-typed')).not.toBeNull();
    document.body.innerHTML = '';
    await mountDialog({ stake: new Error('offline') });
    expect(byTest('vault-remove-typed')).not.toBeNull();
    expect(byTest('vault-remove-stake')?.textContent).toContain("Couldn't read");
  });

  it('asks for it too while the vault is a registered DRep, whose deposit only the owners can get back', async () => {
    const { record: drepRecord } = await drepVault();
    await mountDialog({ drep: true, record: drepRecord });
    expect(byTest('vault-remove-drep')).not.toBeNull();
    expect(byTest('vault-remove-holds')).not.toBeNull();
    expect(byTest('vault-remove-typed')).not.toBeNull();
  });

  it('removes an empty vault without the typed name', async () => {
    const { wrapper } = await mountDialog();
    // Amounts carry their unit, an empty vault's too (seen without it on preprod).
    expect(byTest('vault-remove-balance')?.textContent?.trim()).toBe('0 ADA');
    expect(byTest('vault-remove-holds')).toBeNull();
    expect(byTest('vault-remove-typed')).toBeNull();
    expect(byTest('vault-remove-close-out')).toBeNull();
    confirmButton().click();
    await flushPromises();
    expect(wrapper.emitted('removed')).toHaveLength(1);
  });

  it('removes the vault’s request records with it unless the owner keeps them (GV-112)', async () => {
    const first = await mountDialog();
    expect((byTest('vault-remove-keep-records')?.querySelector('input') as HTMLInputElement).checked).toBe(false);
    confirmButton().click();
    await flushPromises();
    expect(first.client.leave).toHaveBeenCalledWith(7, record.vaultId, false);
    first.wrapper.unmount();

    const { client } = await mountDialog();
    (byTest('vault-remove-keep-records')?.querySelector('input') as HTMLInputElement).click();
    await flushPromises();
    confirmButton().click();
    await flushPromises();
    expect(client.leave).toHaveBeenCalledWith(7, record.vaultId, true);
  });

  it('says which of the open proposals are this owner’s, cancelled by removing', async () => {
    await mountDialog({ mineOpen: 2 });
    expect(byTest('vault-remove-proposals')?.textContent?.trim()).toBe('2');
    expect(byTest('vault-remove-cancels')?.textContent).toContain('gerovault.remove.what.cancel');
  });

  it('removes nothing when a cancel could not reach the room, and says so', async () => {
    const { wrapper } = await mountDialog({ leave: async () => { throw new ProposalClientError('UNSENT'); } });
    confirmButton().click();
    await flushPromises();
    expect(byTest('vault-remove-problem')?.textContent).toContain("Gero couldn't reach the other owners to cancel your requests");
    expect(wrapper.emitted('removed')).toBeUndefined();
  });
});
