import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { expect, it, vi } from 'vitest';
import i18n, { i18nPlugin, loadLanguage } from '@/plugins/i18n';
import OnboardingHero from './OnboardingHero.vue';

vi.mock('@/utils/assets', () => ({ geroDashboard: 'logo.svg' }));

it('introduces GERO with its Japanese reading and a single spoken name only in Japanese', async () => {
  const previous = i18n.locale;
  await loadLanguage('jp');
  i18n.locale = 'jp';
  const wrapper = mount(OnboardingHero, {
    global: {
      plugins: [i18nPlugin],
      stubs: { GButton: true, IsoMultichainScene: true, IsoFeatureScene: true, VIcon: true },
    },
  });
  try {
    expect(wrapper.get('h1 ruby').element.firstChild?.textContent).toBe('GERO');
    expect(wrapper.get('h1 rt').text()).toBe('ジェロ');
    expect(wrapper.get('h1').attributes('aria-label')).toBe('ジェロへようこそ！');
    expect(wrapper.get('img').attributes('alt')).toBe('');
    i18n.locale = 'us';
    await nextTick();
    expect(wrapper.find('ruby').exists()).toBe(false);
    expect(wrapper.get('h1').text()).toBe('Welcome!');
    expect(wrapper.get('img').attributes('alt')).toBe('Gero Wallet');
  } finally {
    wrapper.unmount();
    i18n.locale = previous;
  }
});
