// The Backup path step (GV-69), mounted on the real create flow with test keys: a card per backup
// holder, Remove only with more than one, the 180-day refusal under the date, when the path opens,
// the slot in Details, and the rules said before anyone continues. Nothing calls it guardian recovery.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { effectScope, type EffectScope } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { multisigAccountPublicKey, type MultisigAccountPublicKey } from '@/shared/gerovault';
import { testAccounts } from '@/shared/gerovault/__fixtures__/manifest';
import { clearDbCache } from '@/db/wallet-db';
import { vaultStore } from '@/db/vaultStore';
import { ownVaultKeys, shareText } from './createVault';
import { useCreateVault } from './useCreateVault';
import BackupStep from './BackupStep.vue';

enableAutoUnmount(afterEach);

const NOW = 1_790_000_000_000;
let accounts: MultisigAccountPublicKey[];
let texts: string[];
const scopes: EffectScope[] = [];
const wallets: number[] = [];

beforeAll(async () => {
  accounts = (await testAccounts()).map(a => multisigAccountPublicKey(a.toPublic().hex()));
  texts = await Promise.all(accounts.map(async (a, i) => shareText((await ownVaultKeys(a, { index: i + 1, reused: false })).encoded)));
});

afterEach(async () => {
  for (const scope of scopes.splice(0)) scope.stop();
  for (const id of wallets.splice(0)) {
    clearDbCache(id);
    await Dexie.delete(`wallet-${id}`);
  }
});

const $t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

async function mountStep() {
  const walletId = 538200 + wallets.length;
  wallets.push(walletId);
  const scope = effectScope();
  scopes.push(scope);
  const flow = scope.run(() => useCreateVault({ store: vaultStore, walletId, network: 'preprod', unlockAccountKey: async () => accounts[0], registeredKeyHashes: async () => new Set<string>(), now: () => NOW }))!;
  flow.setBackupEnabled(true);
  flow.goToCosigners();
  await flow.unlock('right');
  flow.updateDraft(flow.drafts.value[0].id, { label: 'Dana', keys: texts[1] });
  flow.updateDraft(flow.drafts.value[1].id, { label: 'Yuval', keys: texts[2] });
  await vi.waitFor(() => expect(flow.cosignersReady.value).toBe(true));
  await flow.goToVerify();
  const wrapper = mount(BackupStep, {
    props: { flow, details: true, now: () => NOW },
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
  });
  return { flow, wrapper };
}

describe('the Backup path step', () => {
  it('shows a card per backup holder, Remove only when there are two, and the rules before continuing', async () => {
    const { flow, wrapper } = await mountStep();
    expect(wrapper.findAll('[data-test^="create-backup-holder-"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="create-backup-remove"]').exists()).toBe(false);
    await wrapper.get('[data-test="create-backup-add"]').trigger('click');
    expect(wrapper.findAll('[data-test^="create-backup-holder-"]')).toHaveLength(2);
    expect(wrapper.findAll('[data-test="create-backup-remove"]')).toHaveLength(2);
    await wrapper.findAll('[data-test="create-backup-remove"]')[1].trigger('click');
    expect(flow.holderDrafts.value).toHaveLength(1);
    const rules = wrapper.get('[data-test="create-backup-rules"]').text();
    expect(rules).toContain('gerovault.create.backup.ruleFixed');
    expect(rules).toContain('gerovault.create.backup.ruleTheft {"threshold":2}');
    expect(wrapper.text().toLowerCase()).not.toContain('guardian');
  });

  it('says when the path opens with the slot in Details, and refuses a date less than 180 days away', async () => {
    const { flow, wrapper } = await mountStep();
    expect(wrapper.get('[data-test="create-backup-opens"]').text()).toContain('gerovault.create.backup.opens');
    expect(wrapper.get('[data-test="create-backup-details"]').text()).toMatch(/\d{3},\d{3},\d{3}/);
    flow.setBackupTime({ date: '2026-09-01', time: '12:00' });
    await flushPromises();
    expect(wrapper.get('[data-test="create-backup-problem"]').text()).toContain('gerovault.create.backup.problem.tooSoon');
    expect(wrapper.find('[data-test="create-backup-opens"]').exists()).toBe(false);
  });

  it('says so when a backup holder is named like an owner', async () => {
    const { flow, wrapper } = await mountStep();
    flow.updateDraft(flow.holderDrafts.value[0].id, { label: 'Dana', keys: texts[3] });
    await vi.waitFor(() => expect(flow.holderOwnerNames.value).toEqual(['Dana']));
    await flushPromises();
    expect(wrapper.get('[data-test="create-backup-owner"]').text()).toContain('Dana');
  });
});
