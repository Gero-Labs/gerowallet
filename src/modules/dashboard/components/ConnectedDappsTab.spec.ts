// Removing a connected dApp's access asks first, as an alert (ConfirmDialog), and removes only
// on the confirming answer.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { reactive } from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { i18nPlugin } from '@/plugins/i18n';

const h = vi.hoisted(() => ({
  disconnectDapp: vi.fn(),
  store: null as unknown as { loggedWallet: { id: number }; connectedDapps: { id: string; domain: string }[] },
}));

vi.mock('@/stores/walletStore', async () => {
  const { reactive: r } = await import('vue');
  h.store = r({ loggedWallet: { id: 7 }, connectedDapps: [{ id: 'd1', domain: 'https://app.example' }] });
  return { default: { disconnectDapp: h.disconnectDapp }, walletStore: h.store };
});
vi.mock('@/stores/walletConnectStore', () => ({ walletConnectState: reactive({ activeSessions: [] }) }));
vi.mock('@/stores/cip45Store', () => ({ cip45State: reactive({ session: null }) }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isWalletConnectEnabled: () => false, isCip45Enabled: () => false } }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
vi.mock('@/services/cip45/cip45.service', () => ({ cip45Service: { disconnect: vi.fn(), removePairing: vi.fn() } }));
vi.mock('@/modules/walletconnect/dialogs/WalletConnectPairDialog.vue', () => ({ default: { render: () => null } }));
vi.mock('@/modules/cip45/dialogs/Cip45PairDialog.vue', () => ({ default: { render: () => null } }));
vi.mock('@/utils/assets', () => ({ default: { walletConnectLogo: '' } }));

import ConnectedDappsTab from './ConnectedDappsTab.vue';

const mounted: VueWrapper[] = [];
afterEach(() => {
  mounted.splice(0).forEach(w => w.unmount());
  document.body.innerHTML = '';
  h.disconnectDapp.mockClear();
});

function mountTab() {
  const wrapper = mount(ConnectedDappsTab, {
    attachTo: document.body,
    global: {
      plugins: [createTestVuetify(), i18nPlugin],
      stubs: { 'v-window-item': { template: '<div><slot /></div>' }, 'v-img': true, transition: false },
    },
  });
  mounted.push(wrapper);
  return wrapper;
}

const confirmButton = (name: 'cancel' | 'confirm') => document.querySelector<HTMLButtonElement>(`[data-test="confirm-dialog-${name}"]`);

async function askToRemove(wrapper: VueWrapper) {
  await flushPromises();
  await wrapper.find('.v-data-table .v-btn').trigger('click');
  await vi.waitFor(() => expect(document.activeElement).toBe(confirmButton('cancel')));
}

describe('ConnectedDappsTab: removing a dApp\'s access', () => {
  it('asks with an alert that names the dApp, Cancel first and Remove as the destructive answer', async () => {
    const wrapper = mountTab();
    await askToRemove(wrapper);
    const dialog = document.querySelector<HTMLElement>('.v-dialog.v-overlay--active')!;
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(dialog.textContent).toContain('Remove Dapp Access');
    expect(document.querySelector('[data-test="confirm-dialog-message"]')?.textContent)
      .toBe('Are you sure you want to remove Dapp access for https://app.example? This action cannot be undone.');
    expect(confirmButton('cancel')!.textContent?.trim()).toBe('Cancel');
    expect(confirmButton('confirm')!.textContent?.trim()).toBe('Remove');
    expect(confirmButton('confirm')!.classList).toContain('g-btn--destructive');
    expect(h.disconnectDapp).not.toHaveBeenCalled();
  });

  it('removes the dApp on Remove', async () => {
    const wrapper = mountTab();
    await askToRemove(wrapper);
    confirmButton('confirm')!.click();
    await vi.waitFor(() => expect(h.disconnectDapp).toHaveBeenCalledWith(7, 'd1'));
  });

  it('keeps it on Cancel and on Escape', async () => {
    const wrapper = mountTab();
    await askToRemove(wrapper);
    confirmButton('cancel')!.click();
    await vi.waitFor(() => expect(document.querySelector('.v-dialog.v-overlay--active')).toBeNull());

    await askToRemove(wrapper);
    confirmButton('cancel')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector('.v-dialog.v-overlay--active')).toBeNull());
    await flushPromises();
    expect(h.disconnectDapp).not.toHaveBeenCalled();
  });
});
