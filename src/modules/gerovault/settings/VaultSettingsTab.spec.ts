// The vault's Settings tab (GV-35), mounted: names on this device with where each came from, the
// vault's notifications per event, and when a payment counts. Text set in the script renders in
// English, template text as keys.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import { testOwner, testVaultRecord } from '@/modules/gerovault/spend/__fixtures__/testVault';
import VaultSettingsTab from './VaultSettingsTab.vue';

enableAutoUnmount(afterEach);

let record: VaultRecord;
beforeAll(async () => {
  const base = await testVaultRecord([await testOwner(1), await testOwner(2), await testOwner(3)], 2, 0, { name: 'Ops treasury' });
  const [self, bob, carol] = base.participants;
  record = {
    ...base,
    participants: [self, { ...bob, label: 'Bob' }, { ...carol, label: 'Carol' }],
    labelsNamedHere: [carol.credential],
    notifications: { governance: false },
  };
});

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);

function mountTab(shown: VaultRecord = record) {
  const update = vi.fn(async (_w: number, _v: string, patch: Record<string, unknown>) => ({ ...record, ...patch }) as VaultRecord);
  const store = { update } as unknown as VaultStore;
  const wrapper = mount(VaultSettingsTab, {
    props: { record: shown, walletId: 7, store },
    global: {
      plugins: [createTestVuetify()],
      stubs: {
        RecoveryPackagePanel: { template: '<div data-test="recovery-panel" />' },
        VaultLookDialog: { name: 'VaultLookDialog', props: ['isOpen', 'record', 'walletId', 'store'], emits: ['saved', 'close'], template: '<div data-test="look-dialog" />' },
        VaultRemoveDialog: { name: 'VaultRemoveDialog', props: ['isOpen', 'record', 'walletId', 'balance'], emits: ['closeOut', 'close', 'removed'], template: '<div data-test="remove-dialog" :data-open="String(isOpen)" />' },
        VaultCloseOutDialog: { name: 'VaultCloseOutDialog', props: ['isOpen', 'vaultId', 'mode'], template: '<div data-test="close-out-dialog" />' },
      },
      config: { globalProperties: mockGlobalProperties({ $t }) },
    },
  });
  return { wrapper, update };
}

describe('the vault Settings tab', () => {
  it('says where each name came from', () => {
    const { wrapper } = mountTab();
    const sources = record.participants.map(p => wrapper.get(`[data-test="vault-settings-owner-${p.credential}"] [data-test="vault-settings-source"]`).text());
    expect(sources).toEqual(['gerovault.settings.names.source.you', 'gerovault.settings.names.source.setup', 'gerovault.settings.names.source.here']);
  });

  it('saves only the names that changed, on this device', async () => {
    const { wrapper, update } = mountTab();
    expect(wrapper.get('[data-test="vault-settings-save-names"]').attributes('disabled')).toBeDefined();
    await wrapper.get('[data-test="vault-settings-name"] input').setValue('  Guild treasury ');
    await wrapper.get(`[data-test="vault-settings-label-${record.participants[1].credential}"] input`).setValue('Robert');
    await wrapper.get('[data-test="vault-settings-save-names"]').trigger('click');
    await flushPromises();
    expect(update).toHaveBeenCalledWith(7, record.vaultId, { name: 'Guild treasury', labels: { [record.participants[1].credential]: 'Robert' } });
    expect(wrapper.emitted('saved')).toHaveLength(1);
    expect(wrapper.find('[data-test="vault-settings-names-saved"]').exists()).toBe(true);
  });

  it('removes a name cleared here', async () => {
    const { wrapper, update } = mountTab();
    await wrapper.get(`[data-test="vault-settings-label-${record.participants[2].credential}"] input`).setValue('');
    await wrapper.get('[data-test="vault-settings-save-names"]').trigger('click');
    await flushPromises();
    expect(update).toHaveBeenCalledWith(7, record.vaultId, { labels: { [record.participants[2].credential]: null } });
  });

  it('shows each event\\u2019s switch, and saves one change at a time', async () => {
    const { wrapper, update } = mountTab();
    const switchOf = (group: string) => {
      const found = wrapper.findAllComponents({ name: 'VSwitch' }).find(c => c.attributes('data-test') === `vault-settings-notify-${group}`);
      if (!found) throw new Error(`no switch for ${group}`);
      return found;
    };
    expect(switchOf('governance').props('modelValue')).toBe(false);
    expect(switchOf('signed').props('modelValue')).toBe(true);
    switchOf('signed').vm.$emit('update:modelValue', false);
    await flushPromises();
    expect(update).toHaveBeenCalledWith(7, record.vaultId, { notifications: { signed: false } });
  });

  it('shows when a payment counts, as information, and the recovery package', () => {
    const { wrapper } = mountTab();
    expect(wrapper.get('[data-test="vault-settings-settle"]').text()).toContain('gerovault.settings.settle.receivedValue');
    expect(wrapper.find('[data-test="recovery-panel"]').exists()).toBe(true);
  });

  it('opens Remove from this wallet from the Leave or wind down card (GV-90)', async () => {
    const { wrapper } = mountTab();
    expect(wrapper.get('[data-test="remove-dialog"]').attributes('data-open')).toBe('false');
    await wrapper.get('[data-test="vault-settings-remove"]').trigger('click');
    expect(wrapper.get('[data-test="remove-dialog"]').attributes('data-open')).toBe('true');
  });

  it('opens Close out from Remove when the vault still holds something (GV-90)', async () => {
    const { wrapper } = mountTab();
    await wrapper.get('[data-test="vault-settings-remove"]').trigger('click');
    expect(wrapper.find('[data-test="close-out-dialog"]').exists()).toBe(false);
    wrapper.getComponent({ name: 'VaultRemoveDialog' }).vm.$emit('closeOut');
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-test="remove-dialog"]').attributes('data-open')).toBe('false');
    expect(wrapper.find('[data-test="close-out-dialog"]').exists()).toBe(true);
  });

  it('shows the vault\u2019s look in small, and opens Customize from there', async () => {
    const { wrapper } = mountTab({ ...record, look: { banner: { preset: 'ember' }, description: 'House fund' } });
    const card = wrapper.get('[data-test="vault-settings-look"]');
    expect(card.get('[data-test="vault-banner"]').attributes('data-banner')).toBe('ember');
    expect(card.get('[data-test="vault-avatar"]').attributes('data-avatar')).toBe('initials');
    expect(card.get('[data-test="vault-settings-look-description"]').text()).toContain('House fund');
    expect(wrapper.find('[data-test="look-dialog"]').exists()).toBe(false);
    await card.get('[data-test="vault-settings-customize"]').trigger('click');
    const dialog = wrapper.getComponent({ name: 'VaultLookDialog' });
    expect(dialog.props('record')).toMatchObject({ vaultId: record.vaultId });
    // A saved look goes up like any other change of this tab.
    const next = { ...record, look: { banner: { preset: 'lagoon' } } };
    dialog.vm.$emit('saved', next);
    expect(wrapper.emitted('saved')?.[0]).toEqual([next]);
  });

  it('shows the default look when none was given, and no Look card on a candidate', () => {
    const plain = mountTab().wrapper.get('[data-test="vault-settings-look"]');
    expect(plain.get('[data-test="vault-banner"]').attributes('data-banner')).toBe('graphite');
    expect(plain.get('[data-test="vault-avatar"]').attributes('data-avatar')).toBe('shield');
    expect(plain.get('[data-test="vault-settings-look-description"]').text()).toBe('gerovault.look.settings.none');
    const candidate = mountTab({ ...record, status: 'candidate', acceptedAt: null }).wrapper;
    expect(candidate.find('[data-test="vault-settings-look"]').exists()).toBe(false);
  });
});
