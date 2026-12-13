// The vault's shared address book on the Owners & policy tab (GV-33): names only, said so; add,
// rename and remove for every owner; refusals said where they happen; never called a policy.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { GEROVAULT_PROPOSAL_CLIENT, ProposalClientError, type AddressBookView, type ProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import VaultAddressBookCard from './VaultAddressBookCard.vue';
import { sheetBook } from './useVaultAddressBook';

enableAutoUnmount(afterEach);

const strip = (text: string) => text.replace(/[⁦-⁩]/g, '');
const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const ADAM = '11'.repeat(28);
const DANA = '22'.repeat(28);
const ACME = `addr_test1vz${'a'.repeat(50)}`;
const participants = [{ credential: ADAM, label: 'Adam', self: true }, { credential: DANA, label: 'Dana' }];
const view = (over: Partial<AddressBookView> = {}): AddressBookView => ({ available: true, canEdit: true, entries: [{ address: ACME, label: 'Acme', author: DANA, at: 1 }], ...over });

function render(client: Partial<ProposalClient>) {
  return mount(VaultAddressBookCard, {
    props: { walletId: 1, vaultId: 'ab'.repeat(32), participants },
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) }, provide: { [GEROVAULT_PROPOSAL_CLIENT as symbol]: client } },
  });
}

describe('VaultAddressBookCard', () => {
  it('reads the book from the room, lists who added each entry, and says it is names only', async () => {
    const addressBook = vi.fn(async () => view());
    const w = render({ addressBook });
    await flushPromises();
    expect(addressBook).toHaveBeenCalledWith(1, 'ab'.repeat(32), true);
    expect(w.get('[data-test="address-book-advisory"]').text()).toBe('gerovault.addressBook.advisory');
    expect(strip(w.get('[data-test="address-book-label"]').text())).toBe('Acme');
    // Words the script works out are the real English (useTranslation), the template's are keys.
    expect(strip(w.get('[data-test="address-book-by"]').text())).toBe('Added by Dana');
  });

  it('adds an entry for every owner and clears the form; a refused name is said under the form', async () => {
    const setAddressBookEntry = vi.fn()
      .mockRejectedValueOnce(new ProposalClientError('INVALID_INPUT', { field: 'label' }))
      .mockResolvedValueOnce(view({ entries: [] }));
    const w = render({ addressBook: async () => view({ entries: [] }), setAddressBookEntry });
    await flushPromises();
    expect(w.find('[data-test="address-book-empty"]').exists()).toBe(true);
    await w.get('[data-test="address-book-new-address"] input').setValue(` ${ACME} `);
    await w.get('[data-test="address-book-new-label"] input').setValue('Acme');
    await w.get('[data-test="address-book-add"]').trigger('submit');
    await flushPromises();
    expect(setAddressBookEntry).toHaveBeenLastCalledWith(1, 'ab'.repeat(32), ACME, 'Acme');
    expect(w.get('[data-test="address-book-add-error"]').text()).toBe('Enter a shorter name, without special characters.');
    await w.get('[data-test="address-book-add"]').trigger('submit');
    await flushPromises();
    expect(w.find('[data-test="address-book-add-error"]').exists()).toBe(false);
    expect((w.get('[data-test="address-book-new-address"] input').element as HTMLInputElement).value).toBe('');
  });

  it('renames in the form (no row changes height) and removes in place, asking before a removal for every owner', async () => {
    const setAddressBookEntry = vi.fn(async () => view({ entries: [{ address: ACME, label: 'Acme Ltd', author: ADAM, at: 2 }] }));
    const removeAddressBookEntry = vi.fn(async () => view({ entries: [] }));
    const w = render({ addressBook: async () => view(), setAddressBookEntry, removeAddressBookEntry });
    await flushPromises();
    await w.get('[data-test="address-book-rename"]').trigger('click');
    expect((w.get('[data-test="address-book-new-address"] input').element as HTMLInputElement).value).toBe(ACME);
    expect(w.get('[data-test="address-book-new-address"] input').attributes('readonly')).toBeDefined();
    await w.get('[data-test="address-book-new-label"] input').setValue('Acme Ltd');
    await w.get('[data-test="address-book-add"]').trigger('submit');
    await flushPromises();
    expect(setAddressBookEntry).toHaveBeenCalledWith(1, 'ab'.repeat(32), ACME, 'Acme Ltd');
    expect(w.get('[data-test="address-book-by"]').text()).toBe('Added by you');

    await w.get('[data-test="address-book-remove"]').trigger('click');
    expect(removeAddressBookEntry).not.toHaveBeenCalled();
    await w.get('[data-test="address-book-confirm-remove"]').trigger('click');
    await flushPromises();
    expect(removeAddressBookEntry).toHaveBeenCalledWith(1, 'ab'.repeat(32), ACME);
    expect(w.find('[data-test="address-book-empty"]').exists()).toBe(true);
  });

  it('offers no change where the vault has no room here, or this device signs for another owner', async () => {
    const none = render({ addressBook: async () => view({ available: false, reason: 'no_manifest', canEdit: false, entries: [] }) });
    await flushPromises();
    expect(none.find('[data-test="address-book-unavailable"]').exists()).toBe(true);
    expect(none.find('[data-test="address-book-add"]').exists()).toBe(false);
    const other = render({ addressBook: async () => view({ canEdit: false }) });
    await flushPromises();
    expect(other.find('[data-test="address-book-read-only"]').exists()).toBe(true);
    expect(other.find('[data-test="address-book-rename"]').exists()).toBe(false);
  });
});

describe('the card while it reads', () => {
  it('says it is reading, and offers Retry when the read failed', async () => {
    let fail = true;
    const addressBook = vi.fn(async () => { if (fail) throw new ProposalClientError('UNAVAILABLE'); return view(); });
    const w = render({ addressBook });
    expect(w.find('[data-test="address-book-loading"]').exists()).toBe(true);
    await flushPromises();
    expect(w.find('[data-test="address-book-load-error"]').exists()).toBe(true);
    fail = false;
    await w.get('[data-test="address-book-retry"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-test="address-book-load-error"]').exists()).toBe(false);
    expect(w.findAll('[data-test="address-book-entry"]')).toHaveLength(1);
  });
});

describe('the address book copy (criterion: never called a policy or a rule)', () => {
  it('has no such word in English, German or Spanish', async () => {
    const [{ default: us }, { default: de }, { default: es }] = await Promise.all([import('@/plugins/i18n/us'), import('@/plugins/i18n/de'), import('@/plugins/i18n/es')]);
    const ours = (catalog: Record<string, string>) => Object.entries(catalog).filter(([k]) => k.startsWith('gerovault.addressBook.') || k.startsWith('gerovault.spend.sheet.book') || k === 'gerovault.spend.sheet.alsoContact');
    const words: Array<[Record<string, string>, RegExp]> = [
      [us as Record<string, string>, /\b(polic|rule|enforc|whitelist|allowlist)/i],
      [de as Record<string, string>, /(richtlinie|regel|erzwing|whitelist|positivliste)/i],
      [es as Record<string, string>, /(pol[ií]tica|regla|imponer|lista blanca)/i],
    ];
    for (const [catalog, forbidden] of words) {
      const entries = ours(catalog);
      expect(entries.length).toBeGreaterThan(20);
      expect(entries.filter(([, text]) => forbidden.test(text))).toEqual([]);
    }
  });
});

describe('sheetBook', () => {
  const context = { participants: [{ credential: ADAM, label: 'Adam' }, { credential: DANA }], self: { credential: ADAM } } as never;
  it('names each author from this device\'s view, and is null where the vault has no shared book here', () => {
    const NOW = 1_800_000_000_000;
    const old = NOW - 10 * 24 * 60 * 60 * 1000;
    expect(sheetBook(view({ entries: [{ address: ACME, label: 'Acme', author: ADAM, at: NOW }, { address: 'x', label: 'X', author: DANA, at: old }] }), context, undefined, NOW)).toEqual([
      { address: ACME, label: 'Acme', by: 'Adam', byYou: true, at: NOW, caution: false },
      { address: 'x', label: 'X', by: '', byYou: false, at: old, caution: false },
    ]);
    // Dana proposed the payment: her name for an address is worth checking; so is any recent one.
    expect(sheetBook(view({ entries: [{ address: 'x', label: 'X', author: DANA, at: old }] }), context, DANA, NOW)?.[0].caution).toBe(true);
    expect(sheetBook(view({ entries: [{ address: 'x', label: 'X', author: DANA, at: NOW - 60_000 }] }), context, undefined, NOW)?.[0].caution).toBe(true);
    expect(sheetBook(view({ available: false, entries: [] }), context)).toBeNull();
    expect(sheetBook(null, context)).toBeNull();
    // Entries held from before the room went away still name destinations.
    expect(sheetBook(view({ available: false }), context)).toHaveLength(1);
  });
});
