// Light (Frost) appearance: the welcome page keeps its chain artwork and shows it
// inverted with the hues turned back (black sky becomes white). The class that
// carries that filter is absent in dark, so the dark artwork is unchanged.
import * as Vue from 'vue';
import { mount } from '@vue/test-utils';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  stubChild: (name: string) => ({ name, render: () => null }),
  theme: null as unknown as import('vue').Ref<'dark' | 'light'>,
}));

vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }) }));
vi.mock('@/plugins/vuetify', () => ({ updateVuetifyTheme: vi.fn() }));
vi.mock('@/shared/appearance/useAppearance', async () => {
  const { ref } = await import('vue');
  h.theme = ref<'dark' | 'light'>('dark');
  return { resolvedTheme: h.theme };
});
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return { walletStore: reactive({ loggedWallet: null as { chain: string } | null }) };
});
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isFestiveLookEnabled: () => false, isMultiAccountEnabled: () => false } }));
vi.mock('@/stores/geroStore', () => ({ geroStore: Vue.reactive({ wallets: {} }) }));
vi.mock('@/utils/networks', () => ({ default: { networks: [{ blockchain: 'Cardano' }], resolveNetwork: () => null } }));
vi.mock('@/utils/assets', () => ({ default: {} }));
vi.mock('@/shared/composables/useAvailableWallets', () => ({ useAvailableWallets: () => ({ hasWallets: Vue.computed(() => true), availableWallets: Vue.computed(() => []) }) }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key, tc: (key: string) => key }) }));
vi.mock('@/plugins/i18n', () => ({ default: { locale: 'us' } }));
vi.mock('@/modules/welcome/components/WalletOnboarding/WalletOnboarding.vue', () => ({ default: h.stubChild('WalletOnboarding') }));
vi.mock('@/modules/welcome/components/WalletCreation/WalletCreation.vue', () => ({ default: h.stubChild('WalletCreation') }));
vi.mock('@/modules/welcome/components/LegalFooter/LegalFooter.vue', () => ({ default: h.stubChild('LegalFooter') }));
vi.mock('@/modules/navigation/components/LanguageSelector.vue', () => ({ default: h.stubChild('LanguageSelector') }));
vi.mock('@/modules/welcome/components/onboarding/OnboardingHero.vue', () => ({ default: h.stubChild('OnboardingHero') }));
vi.mock('@/modules/welcome/components/WelcomeHelp/WelcomeHelpPanel.vue', () => ({ default: h.stubChild('WelcomeHelpPanel') }));
vi.mock('@/shared/components/GButton/GButton.vue', () => ({ default: h.stubChild('GButton') }));

import Welcome from './Welcome.vue';

function render() {
  return mount(Welcome, {
    global: { config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) }, stubs: { 'v-icon': true } },
  });
}

const art = (wrapper: ReturnType<typeof render>) => wrapper.find('.welcome-background').classes();

afterEach(() => {
  h.theme.value = 'dark';
});

describe('welcome background art per theme', () => {
  it('marks the artwork is-light in the light theme', () => {
    h.theme.value = 'light';
    const wrapper = render();
    expect(art(wrapper)).toContain('is-light');
    wrapper.unmount();
  });

  it('leaves the artwork without is-light in the dark theme', () => {
    const wrapper = render();
    expect(art(wrapper)).not.toContain('is-light');
    wrapper.unmount();
  });

  it('follows a live theme flip', async () => {
    const wrapper = render();
    h.theme.value = 'light';
    await Vue.nextTick();
    expect(art(wrapper)).toContain('is-light');
    h.theme.value = 'dark';
    await Vue.nextTick();
    expect(art(wrapper)).not.toContain('is-light');
    wrapper.unmount();
  });
});
