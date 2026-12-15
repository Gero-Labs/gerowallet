// "Change owners" on the vault's Owners card (GV-110): offered to an owner of an accepted vault on a
// network open to new vaults, before any close-out; once a change is under way, its status instead.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { testOwner, testVaultRecord } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { spendContextOf } from '@/modules/gerovault/spend/vaultSpendContext';
import ProposalsAside from '@/modules/gerovault/proposals/ProposalsAside.vue';

enableAutoUnmount(afterEach);

let record: VaultRecord;
beforeAll(async () => {
  record = await testVaultRecord(await Promise.all([0, 1, 2].map(i => testOwner(i))), 2, 0, { name: 'Family' });
});

async function mountAside(rec: VaultRecord) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:any(.*)*', name: 'gerovaultPolicy', component: { render: () => null } }] });
  await router.push('/');
  const wrapper = mount(ProposalsAside, {
    props: { record: rec, walletId: 7, context: await spendContextOf(record), rows: [] },
    global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t: (k: string) => k }) } },
  });
  await flushPromises();
  return wrapper;
}

describe('the Owners card', () => {
  it('offers Change owners to an owner of an accepted vault, and opens the dialog', async () => {
    const wrapper = await mountAside(record);
    await wrapper.get('[data-test="change-owners-open"]').trigger('click');
    await flushPromises();
    expect(document.body.querySelector('[data-test="change-owners"]')).not.toBeNull();
  });

  it('does not offer it once the vault is being closed out or moved, or to a backup holder', async () => {
    expect((await mountAside({ ...record, closeOut: { destination: 'addr_test1x', startedAt: 1 } })).find('[data-test="change-owners-open"]').exists()).toBe(false);
    const holder = { ...record, participants: record.participants.map(p => (p.self ? { ...p, role: 'backupHolder' as const } : p)) };
    expect((await mountAside(holder)).find('[data-test="change-owners-open"]').exists()).toBe(false);
  });

  it('shows where a change stands instead, once one started', async () => {
    const wrapper = await mountAside({ ...record, ownerChange: { startedAt: 1, change: 'kkk.1.2', walletId: 7 } });
    expect(wrapper.find('[data-test="change-owners-open"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="change-owners-status"]').exists()).toBe(true);
  });
});
