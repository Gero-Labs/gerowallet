import { computed, reactive } from 'vue';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import SettingsDialog from './SettingsDialog.vue';
import { walletStore } from '@/stores/walletStore';

const { push, openBackup, tab } = vi.hoisted(() => ({
  push: vi.fn(async () => undefined),
  openBackup: vi.fn(),
  tab: () => ({ default: { template: '<v-window-item/>' } }),
}));
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/stores/walletStore', () => ({
  default: { hasBackup: () => false, getBackup: () => true },
  walletStore: reactive({ isLocked: false, loggedWallet: { id: 25 } }),
}));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const seen = vi.hoisted(() => vi.fn());
vi.mock('@/shared/composables/useFeatureNotifications', () => ({
  hasNewFeaturesInPath: () => false,
  markFeatureAsSeen: seen,
  IMPORT_WALLETS_FEATURE: 'settings.security.importWallets',
}));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: { template: '<section><slot /></section>' } }));
vi.mock('@/modules/dashboard/components/ContactsTab.vue', tab);
vi.mock('@/modules/dashboard/components/ProfileTab.vue', tab);
vi.mock('@/modules/dashboard/components/CollateralTab.vue', tab);
vi.mock('@/modules/dashboard/components/ConnectedDappsTab.vue', tab);
vi.mock('@/modules/dashboard/components/AdvancedSettingsTab.vue', tab);
vi.mock('@/modules/dashboard/components/NotificationsTab.vue', tab);
vi.mock('@/modules/dashboard/components/SecurityTab.vue', () => ({
  default: {
    props: ['active'],
    emits: ['import-wallets'],
    setup(props: { active: boolean }, { expose }: { expose: (obj: object) => void }) {
      const active = computed(() => props.active);
      expose({ openBackup: () => openBackup(active.value) });
    },
    template:
      '<v-window-item eager><button class="security-import" @click="$emit(\'import-wallets\')" /></v-window-item>',
  },
}));

function render() {
  return mount(SettingsDialog, { props: { isOpen: true }, global: { plugins: [createTestVuetify()] } });
}
beforeEach(() => {
  vi.clearAllMocks();
  walletStore.isLocked = false;
});
describe('wallet actions inside Settings', () => {
  it('brings users to the import chooser without signing them out or putting wallet details in the route', async () => {
    const wrapper = render();
    await flushPromises();
    await wrapper.get('.import-wallets').trigger('click');
    await flushPromises();
    expect(push).toHaveBeenCalledWith({ path: '/welcome', query: { addWallet: '1', importWallets: '1' } });
    // Opening the import chooser is what ends the row's new-feature dot.
    expect(seen).toHaveBeenCalledWith('settings.security.importWallets');
    expect(wrapper.emitted('close')).toHaveLength(1);
    expect(walletStore.loggedWallet?.id).toBe(25);
    wrapper.unmount();
  });
  it('activates Security and reuses its gated backup action', async () => {
    const wrapper = render();
    await wrapper.get('.back-up-wallets').trigger('click');
    await flushPromises();
    expect(openBackup).toHaveBeenCalledWith(true);
    expect(push).not.toHaveBeenCalled();
    await wrapper.get('.security-import').trigger('click');
    expect(push).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
  it('disables both shortcuts on lock', async () => {
    walletStore.isLocked = true;
    const wrapper = render();
    await flushPromises();
    for (const button of ['.import-wallets', '.back-up-wallets'])
      expect(wrapper.get(button).attributes('disabled')).toBeDefined();
    expect(push).not.toHaveBeenCalled();
    expect(openBackup).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});
