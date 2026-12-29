import { mockGlobalProperties } from '@test/helpers/globalProperties';
import * as Vue from 'vue';
import { nextTick } from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const appearance = vi.hoisted(() => ({ state: { mode: 'dark', theme: 'dark' } }));
vi.mock('@/shared/appearance/useAppearance', async () => {
  const { computed, reactive } = await import('vue');
  const state = (appearance.state = reactive(appearance.state));
  return { appearanceMode: computed(() => state.mode), resolvedTheme: computed(() => state.theme) };
});
vi.mock('@/stores/geroStore', () => ({
  geroStore: Vue.reactive({ config: { locale: 'us' }, wallets: {} }),
  default: { setConfig: vi.fn(), setWalletName: vi.fn(), setAppearance: vi.fn(async () => undefined) },
}));
vi.mock('@/stores/walletStore', async () => {
  const { geroStore } = await import('@/stores/geroStore');
  return {
    walletStore: Vue.reactive({ config: { currency: 'usd' }, loggedWallet: { id: 1, name: 'Test', icon: 'https://example.com/avatar.png' } }),
    default: { setLocale: vi.fn(async (locale: string) => { geroStore.config.locale = locale; }) },
  };
});
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({ useCurrencyConverter: () => ({ resetRateLoaded: vi.fn() }) }));
vi.mock('@/shared/composables/useFeatureNotifications', () => ({ isFeatureNew: () => false, markFeatureAsSeen: vi.fn() }));
vi.mock('@/db/wallet-db', () => ({ setWalletConfiguration: vi.fn() }));
vi.mock('@/utils/assets', () => ({ default: { resolveIcon: () => '' } }));
vi.mock('@/utils/rules', () => ({ default: { required: () => true, minCharacters: () => true, maxCharacters: () => true } }));
vi.mock('./EditableTextField.vue', () => ({ default: { name: 'EditableTextField', props: ['modelValue'], emits: ['onSave', 'update:modelValue'], render: () => Vue.h('div') } }));
vi.mock('@/plugins/snackbar', () => ({ default: { fireSuccess: vi.fn(), setError: vi.fn() } }));
vi.mock('@/modules/dashboard/dialogs/ProfilePictureDialog.vue', () => ({ default: { render: () => Vue.h('div') } }));

import ProfileTabSfc from './ProfileTab.vue';
import { geroStore } from '@/stores/geroStore';
import { walletStore } from '@/stores/walletStore';
import { setWalletConfiguration } from '@/db/wallet-db';
import WalletStore from '@/stores/walletStore';
import GeroStore from '@/stores/geroStore';
import snackbar from '@/plugins/snackbar';

enableAutoUnmount(afterEach);

const ProfileTab = ProfileTabSfc as unknown as Parameters<typeof mount>[0];
function mountProfile() {
  return mount(ProfileTab, { attachTo: document.body, global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) }, stubs: { 'v-window-item': { template: '<div><slot /></div>' }, flag: true, NotificationDot: { template: '<div><slot /></div>' } } } });
}
function languageSelect(wrapper: ReturnType<typeof mount>) {
  return wrapper.findAllComponents({ name: 'VSelect' }).find(select => select.props('itemValue') === 'iso')!;
}
async function chooseLanguage(select: ReturnType<typeof languageSelect>, iso: string) {
  const item = (select.props('items') as { name: string; iso: string }[]).find(language => language.iso === iso)!;
  // Drive the real menu: item-to-value conversion and custom item slot click binding both matter.
  await select.find('input').trigger('keydown', { key: 'ArrowDown' });
  await flushPromises();
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(entry => entry.textContent?.includes(item.name));
  expect(option, 'language option is rendered by the real VSelect menu').toBeDefined();
  option!.click();
  await flushPromises();
}

describe('wallet name', () => {
  const save = async (name: string) => {
    const field = mountProfile().getComponent({ name: 'EditableTextField' });
    field.vm.$emit('update:modelValue', name);
    field.vm.$emit('onSave', name);
    await flushPromises();
    return field;
  };
  beforeEach(() => { vi.clearAllMocks(); walletStore.loggedWallet.name = 'Test'; });
  afterEach(() => { walletStore.loggedWallet.name = 'Test'; });

  it('stores the name, names the open wallet and then says so', async () => {
    await save('Renamed');
    expect(GeroStore.setWalletName).toHaveBeenCalledWith(1, 'Renamed');
    expect(walletStore.loggedWallet.name).toBe('Renamed');
    expect(snackbar.fireSuccess).toHaveBeenCalledWith('settings.walletNameUpdated');
  });

  it('shows the old name and an error when the name cannot be stored', async () => {
    vi.mocked(GeroStore.setWalletName).mockRejectedValueOnce(new Error('no database'));
    const field = await save('Renamed');
    expect(field.props('modelValue')).toBe('Test');
    expect(walletStore.loggedWallet.name).toBe('Test');
    expect(snackbar.fireSuccess).not.toHaveBeenCalled();
    expect(snackbar.setError).toHaveBeenCalledWith('common.somethingWentWrong');
  });
});

describe('wallet settings currency', () => {
  const currencySelect = (wrapper: ReturnType<typeof mount>) => wrapper.findAllComponents({ name: 'VSelect' })
    .find(select => (select.props('items') as { value?: string }[]).some(item => item.value === 'usd'))!;
  const labels = (wrapper: ReturnType<typeof mount>) => (currencySelect(wrapper).props('items') as { text: string }[]).map(item => item.text);
  const onChain = (chain: string) => { (walletStore.loggedWallet as unknown as { chain: string }).chain = chain; };

  it('offers yen, the two dollars and plain ADA on a Cardano wallet', () => {
    onChain('Cardano');

    expect(labels(mountProfile())).toEqual(['USD ($)', 'EUR (€)', 'JPY (¥)', 'CAD (C$)', 'AUD (A$)', 'ADA (₳)']);
  });

  it.each(['Bitcoin', 'Midnight', 'Solana'])('offers no ADA on a %s wallet', (chain) => {
    onChain(chain);

    expect(labels(mountProfile())).toEqual(['USD ($)', 'EUR (€)', 'JPY (¥)', 'CAD (C$)', 'AUD (A$)']);
  });

  it('saves the chosen currency for the wallet', async () => {
    onChain('Cardano');
    const wrapper = mountProfile();
    currencySelect(wrapper).vm.$emit('update:modelValue', 'jpy');
    await flushPromises();

    expect(walletStore.config.currency).toBe('jpy');
    expect(setWalletConfiguration).toHaveBeenCalledWith(1, 'currency', 'jpy');
    walletStore.config.currency = 'usd';
  });
});

describe('wallet settings language selection', () => {
  beforeEach(() => {
    geroStore.config.locale = 'us';
    vi.mocked(WalletStore.setLocale).mockClear();
  });

  it('offers Spanish and saves its locale code when selected', async () => {
    const wrapper = mountProfile();
    const select = languageSelect(wrapper);
    expect(select.props('items')).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Español', iso: 'es' })]));
    expect(select.props('itemValue')).toBe('iso');
    await chooseLanguage(select, 'es');
    await nextTick();
    expect(WalletStore.setLocale).toHaveBeenCalledWith('es');
    expect(select.props('modelValue')).toBe('es');
    expect(select.text()).toContain('Español');
  });

  it('shows saved Spanish after reopening and follows changes from the welcome screen', async () => {
    geroStore.config.locale = 'es';
    const wrapper = mountProfile();
    const select = languageSelect(wrapper);
    expect(select.props('modelValue')).toBe('es');
    expect(select.text()).toContain('Español');
    geroStore.config.locale = 'de';
    await nextTick();
    expect(select.props('modelValue')).toBe('de');
    expect(select.text()).toContain('Deutsch');
    expect(WalletStore.setLocale).not.toHaveBeenCalled();
  });

  it('ignores unsupported locales and reselecting the current language', async () => {
    const wrapper = mountProfile();
    const select = languageSelect(wrapper);
    select.vm.$emit('update:modelValue', 'us');
    select.vm.$emit('update:modelValue', 'fr');
    await nextTick();
    expect(WalletStore.setLocale).not.toHaveBeenCalled();
    expect(select.props('modelValue')).toBe('us');
  });

  it('follows the saved language if the store rolls back a failed change', async () => {
    vi.mocked(WalletStore.setLocale).mockImplementationOnce(async (locale: string) => {
      geroStore.config.locale = locale;
      await nextTick();
      // GeroStore.setLocale restores the previous preference on a DB failure.
      geroStore.config.locale = 'us';
    });
    const wrapper = mountProfile();
    const select = languageSelect(wrapper);
    await chooseLanguage(select, 'es');
    await nextTick();
    await nextTick();
    expect(select.props('modelValue')).toBe('us');
    expect(select.text()).toContain('English (US)');
  });
});

describe('wallet settings appearance', () => {
  const option = (wrapper: ReturnType<typeof mount>, mode: 'dark' | 'light' | 'system') => wrapper.find(`[data-test="appearance-${mode}"]`);

  beforeEach(() => {
    appearance.state.mode = 'dark';
    appearance.state.theme = 'dark';
    vi.mocked(GeroStore.setAppearance).mockReset();
    vi.mocked(GeroStore.setAppearance).mockResolvedValue(undefined);
  });

  it('offers Dark, Light and Match system as a labelled radio group', () => {
    const wrapper = mountProfile();
    const group = wrapper.find('[data-test="appearance-options"]');
    expect(group.attributes('role')).toBe('radiogroup');
    expect(group.attributes('aria-label')).toBe('settings.appearance');
    const radios = group.findAll('[role="radio"]');
    expect(radios.map(r => r.attributes('aria-label'))).toEqual(['settings.appearanceDark', 'settings.appearanceLight', 'settings.appearanceSystem']);
    expect(option(wrapper, 'dark').attributes('aria-checked')).toBe('true');
  });

  it('saves Light when it is clicked', async () => {
    const wrapper = mountProfile();
    await option(wrapper, 'light').trigger('click');
    await flushPromises();
    expect(GeroStore.setAppearance).toHaveBeenCalledWith('light');
  });

  it('moves the choice with the arrow keys and wraps around', async () => {
    const wrapper = mountProfile();
    await option(wrapper, 'dark').trigger('keydown', { key: 'ArrowRight' });
    await flushPromises();
    expect(GeroStore.setAppearance).toHaveBeenLastCalledWith('light');
    await option(wrapper, 'dark').trigger('keydown', { key: 'ArrowLeft' });
    await flushPromises();
    expect(GeroStore.setAppearance).toHaveBeenLastCalledWith('system');
  });

  it('checks Match system when the mode follows the system', () => {
    appearance.state.mode = 'system';
    appearance.state.theme = 'light';
    const wrapper = mountProfile();
    expect(option(wrapper, 'system').attributes('aria-checked')).toBe('true');
    expect(option(wrapper, 'light').attributes('aria-checked')).toBe('false');
  });

  it('says the choice was not saved and keeps the previous option checked', async () => {
    vi.mocked(GeroStore.setAppearance).mockRejectedValueOnce(new Error('db'));
    const wrapper = mountProfile();
    expect(wrapper.find('[data-test="appearance-error"]').exists()).toBe(false);
    await option(wrapper, 'light').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="appearance-error"]').text()).toBe('settings.appearanceSaveFailed');
    expect(option(wrapper, 'dark').attributes('aria-checked')).toBe('true');
    expect(option(wrapper, 'light').attributes('aria-checked')).toBe('false');
  });

  it('clears the failure once a later choice is saved', async () => {
    vi.mocked(GeroStore.setAppearance).mockRejectedValueOnce(new Error('db'));
    const wrapper = mountProfile();
    await option(wrapper, 'light').trigger('click');
    await flushPromises();
    await option(wrapper, 'system').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="appearance-error"]').exists()).toBe(false);
  });
});
