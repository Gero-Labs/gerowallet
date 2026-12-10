// Moving a vault to a new one (GV-32): a move shows "to vault X" only on a device that accepted X
// and is an external payment with the full address elsewhere; the new vault's History tags the moves
// in from the legacy address; the old address is watched for six months; the old vault's notice
// counts the moves on chain. Text set in the script renders in English, template text as keys.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { GEROVAULT_TAB_ROUTES, GEROVAULT_VAULT_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { historyRow } from '@/modules/gerovault/history/historyDisplay';
import type { LedgerEntry } from '@/modules/gerovault/history/ledger';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, testOwner, testReader, testVaultRecord } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { knownVaultsOf, reviewBundle } from '@/modules/gerovault/spend/review';
import { spendContextOf, vaultBaseAddress } from '@/modules/gerovault/spend/vaultSpendContext';
import VaultClosedBanner from './VaultClosedBanner.vue';
import { planSweep } from './sweep';
import { MIGRATION_WATCH_MS, readClosedVaultDeposits } from './useClosedVaultDeposits';

enableAutoUnmount(afterEach);

const SLOT = 70_000_000;
let oldVault: VaultRecord;
let newVault: VaultRecord;
const addressOf = (v: VaultRecord) => vaultBaseAddress(v.network, v.paymentScriptHash, v.stakeScriptHash).bech32;

beforeAll(async () => {
  const [a, b, c, d] = [await testOwner(1), await testOwner(2), await testOwner(3), await testOwner(4)];
  oldVault = await testVaultRecord([a, b, c], 2, 0, { name: 'Ops treasury' });
  newVault = await testVaultRecord([a, b, d], 2, 0, { name: 'Ops treasury 2027' });
});

describe('a migration move on the approval sheet', () => {
  it('says "to vault X" where X is accepted, and is an external payment with the full address elsewhere', async () => {
    const context = await spendContextOf(oldVault);
    const funding = fundingTransaction([lovelaceOutput(context.baseAddress, 50_000_000n)]);
    const { reader } = testReader([funding]);
    const plan = await planSweep({ context, utxos: funding.utxos, destination: addressOf(newVault), protocolParameters: TEST_PARAMS, currentSlot: SLOT, txCbor: reader.txCbor });
    if (plan.ok === false) throw new Error(plan.reason);
    const bundle = plan.batches[0].bundle;

    const accepted = await reviewBundle(bundle, context, { currentSlot: SLOT, knownVaults: knownVaultsOf([oldVault, newVault], oldVault.vaultId) });
    if (accepted.status !== 'ready') throw new Error('refused');
    expect(accepted.outputs[0]).toMatchObject({ kind: 'other_vault', vault: { vaultId: newVault.vaultId, name: 'Ops treasury 2027' } });

    const elsewhere = await reviewBundle(bundle, context, { currentSlot: SLOT, knownVaults: [] });
    if (elsewhere.status !== 'ready') throw new Error('refused');
    expect(elsewhere.outputs[0]).toMatchObject({ kind: 'external', address: addressOf(newVault) });
    expect(elsewhere.sweep).toBe(true);
  });
});

const t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const entry = (kind: 'received' | 'sent', address: string): LedgerEntry => ({
  txHash: 'aa'.repeat(32), kind, amount: { lovelace: 6_000_000_000n, tokens: [] }, counterparty: { address, party: 'external' },
  more: 0, fee: 200_000n, feeFromVault: kind === 'sent', inputs: [], outputs: [], left: { lovelace: 0n, tokens: [] }, arrived: { lovelace: 0n, tokens: [] },
});

describe('the History of a migration', () => {
  it('tags a move in from the legacy address on the new vault', () => {
    const names = { vault: 'Ops treasury 2027', wallet: 'Adam', migratedFrom: new Map([[addressOf(oldVault), 'Ops treasury']]) };
    const row = historyRow({ txHash: 'aa'.repeat(32) }, entry('received', addressOf(oldVault)), false, undefined, names, t);
    expect(row).toMatchObject({ title: 'gerovault.history.title.migratedIn', tag: 'gerovault.history.legacyAddress', counterparty: 'Ops treasury' });
    const other = historyRow({ txHash: 'aa'.repeat(32) }, entry('received', addressOf(newVault)), false, undefined, names, t);
    expect(other.tag).toBeUndefined();
  });

  it('names the move out on the old vault', () => {
    const names = { vault: 'Ops treasury', wallet: 'Adam', migratedTo: { address: addressOf(newVault), name: 'Ops treasury 2027' } };
    const row = historyRow({ txHash: 'aa'.repeat(32) }, entry('sent', addressOf(newVault)), false, undefined, names, t);
    expect(row).toMatchObject({ title: 'gerovault.history.title.migratedOut {"name":"Ops treasury 2027"}', counterparty: 'Ops treasury 2027' });
  });
});

describe('watching the old address', () => {
  it('watches a migrated vault for six months after it was emptied, a closed-out one for good', async () => {
    const closedAt = 1_800_000_000_000;
    const migrated = { ...oldVault, closeOut: { destination: addressOf(newVault), startedAt: 1, closedAt, toVaultId: newVault.vaultId } };
    const closed = { ...newVault, closeOut: { destination: addressOf(oldVault), startedAt: 1, closedAt } };
    const reader = () => ({ utxos: vi.fn(async () => [{}]) }) as never;
    const store = { list: async () => [migrated, closed] };
    const inside = await readClosedVaultDeposits(7, { store, reader, now: () => closedAt + MIGRATION_WATCH_MS - 1 });
    expect(inside.map(v => v.vaultId)).toEqual([oldVault.vaultId, newVault.vaultId]);
    const after = await readClosedVaultDeposits(7, { store, reader, now: () => closedAt + MIGRATION_WATCH_MS });
    expect(after.map(v => v.vaultId)).toEqual([newVault.vaultId]);
  });
});

describe('the old vault’s notice', () => {
  async function mountBanner(record: VaultRecord, history: { txHash: string }[], balance = { lovelace: 0n, utxoCount: 0 }) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { render: () => null } },
        { path: '/vaults/:vaultId', name: GEROVAULT_VAULT_ROUTE, component: { render: () => null } },
        { path: '/vaults/:vaultId/settings', name: GEROVAULT_TAB_ROUTES.settings, component: { render: () => null } },
      ],
    });
    await router.push('/');
    return mount(VaultClosedBanner, {
      props: { record, history, vaults: [oldVault, newVault], balance: { ...balance, assets: [] }, balanceKnown: true, now: () => 1_800_000_000_000 },
      global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t: t }) } },
    });
  }

  it('counts the moves on chain while the migration runs', async () => {
    const batchTxIds = ['01'.repeat(32), '02'.repeat(32), '03'.repeat(32)];
    const record = { ...oldVault, closeOut: { destination: addressOf(newVault), startedAt: 1, toVaultId: newVault.vaultId, batchTxIds } };
    const wrapper = await mountBanner(record, [{ txHash: batchTxIds[0] }, { txHash: batchTxIds[1] }, { txHash: 'ff'.repeat(32) }]);
    expect(wrapper.get('[data-test="vault-closed-title"]').text().replace(/[⁦-⁩]/g, '')).toBe('Migrating to Ops treasury 2027 · 2 of 3');
    expect(wrapper.find('[data-test="vault-migrated-open"]').exists()).toBe(true);
  });

  it('says how long the old address stays watched, and offers to sweep a late deposit to the new vault', async () => {
    const record = { ...oldVault, closeOut: { destination: addressOf(newVault), startedAt: 1, closedAt: 1_799_000_000_000, toVaultId: newVault.vaultId } };
    const wrapper = await mountBanner(record, [], { lovelace: 3_120_000n, utxoCount: 1 });
    expect(wrapper.get('[data-test="vault-closed-title"]').text().replace(/[⁦-⁩]/g, '')).toBe('Migrated to Ops treasury 2027');
    expect(wrapper.text()).toContain('Gero watches this address until');
    expect(wrapper.get('[data-test="vault-closed-deposit"]').text()).toContain('gerovault.migrated.deposit');
    expect(wrapper.find('[data-test="vault-closed-empty"]').exists()).toBe(false);
  });
});
