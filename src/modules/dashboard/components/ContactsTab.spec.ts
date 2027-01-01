// Deleting a contact asks first, as an alert (ConfirmDialog), and deletes only on the
// confirming answer.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { i18nPlugin } from '@/plugins/i18n';

const ADDRESS = 'addr_test1qcontact';

const h = vi.hoisted(() => ({
  removeContact: vi.fn(async () => undefined),
  store: null as unknown as { loggedWallet: { id: number }; contacts: Record<string, { name: string; address: string }> },
}));

vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  h.store = reactive({ loggedWallet: { id: 3 }, contacts: {} });
  return { walletStore: h.store };
});
vi.mock('@/db/wallet-db', () => ({ addOrUpdateContact: vi.fn(), removeContact: h.removeContact }));
vi.mock('@/api/ada-handle.api', () => ({ default: { resolve: vi.fn() } }));
vi.mock('@/chrome/serialization', () => ({ isPaymentAddress: () => true }));
vi.mock('@/utils/assets', () => ({ default: { resolveIcon: (value: string) => value } }));

import ContactsTab from './ContactsTab.vue';

const mounted: VueWrapper[] = [];
afterEach(() => {
  mounted.splice(0).forEach(w => w.unmount());
  document.body.innerHTML = '';
  h.removeContact.mockClear();
});

function mountTab() {
  h.store.contacts = { [ADDRESS]: { name: 'Alice', address: ADDRESS } };
  const wrapper = mount(ContactsTab, {
    attachTo: document.body,
    global: {
      plugins: [createTestVuetify(), i18nPlugin],
      stubs: { 'v-window-item': { template: '<div><slot /></div>' }, CopyButton: true, transition: false },
    },
  });
  mounted.push(wrapper);
  return wrapper;
}

const confirmButton = (name: 'cancel' | 'confirm') => document.querySelector<HTMLButtonElement>(`[data-test="confirm-dialog-${name}"]`);

async function askToDelete(wrapper: VueWrapper) {
  await flushPromises();
  await wrapper.find('.mdi-delete').trigger('click');
  await vi.waitFor(() => expect(document.activeElement).toBe(confirmButton('cancel')));
}

describe('ContactsTab: deleting a contact', () => {
  it('asks with an alert, Cancel first and Delete as the destructive answer', async () => {
    const wrapper = mountTab();
    await askToDelete(wrapper);
    const dialog = document.querySelector<HTMLElement>('.v-dialog.v-overlay--active')!;
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(dialog.textContent).toContain('Delete Contact');
    expect(document.querySelector('[data-test="confirm-dialog-message"]')?.textContent).toBe('Are you sure you want to delete this item?');
    expect(confirmButton('cancel')!.textContent?.trim()).toBe('Cancel');
    expect(confirmButton('confirm')!.textContent?.trim()).toBe('Delete');
    expect(confirmButton('confirm')!.classList).toContain('g-btn--destructive');
    expect(h.removeContact).not.toHaveBeenCalled();
  });

  it('deletes the contact on Delete', async () => {
    const wrapper = mountTab();
    await askToDelete(wrapper);
    confirmButton('confirm')!.click();
    await vi.waitFor(() => expect(h.removeContact).toHaveBeenCalledWith(3, ADDRESS));
    expect(h.store.contacts[ADDRESS]).toBeUndefined();
  });

  it('keeps the contact on Cancel', async () => {
    const wrapper = mountTab();
    await askToDelete(wrapper);
    confirmButton('cancel')!.click();
    await vi.waitFor(() => expect(document.querySelector('.v-dialog.v-overlay--active')).toBeNull());
    await flushPromises();
    expect(h.removeContact).not.toHaveBeenCalled();
    expect(h.store.contacts[ADDRESS]).toBeDefined();
  });
});
