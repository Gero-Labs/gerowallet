import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { createTestVuetify } from '@test/helpers/vuetify';
import i18n, { i18nPlugin, loadLanguage } from '@/plugins/i18n';
import TermsAgreementLabel from './TermsAgreementLabel.vue';

describe('the onboarding terms checkbox', () => {
  it.each([
    ['us', 'I have read and agree to the Terms of Service.', 'Terms of Service'],
    ['jp', '利用規約を読み、同意します。', '利用規約'],
  ])('lets a reader open the terms without accepting them in %s', async (locale, sentence, title) => {
    const saved = i18n.locale;
    await loadLanguage(locale);
    i18n.locale = locale;
    const wrapper = mount({
      components: { TermsAgreementLabel },
      template: '<v-checkbox><template #label><TermsAgreementLabel /></template></v-checkbox>',
    }, { global: { plugins: [createTestVuetify(), i18nPlugin] } });
    try {
      expect(wrapper.get('label').text()).toBe(sentence);
      const link = wrapper.get('a');
      expect(link.text()).toBe(title);
      expect(link.attributes()).toMatchObject({ href: 'https://gerowallet.io/legal/terms/', target: '_blank', rel: 'noopener' });
      // Keep navigation local to the test while checking that the label never receives the click.
      let bubbled = false;
      wrapper.get('label').element.addEventListener('click', () => { bubbled = true; });
      link.element.addEventListener('click', (event) => event.preventDefault(), { once: true });
      await link.trigger('click');
      expect(bubbled).toBe(false);
      expect(wrapper.get('input').element.checked).toBe(false);
    } finally {
      wrapper.unmount();
      i18n.locale = saved;
    }
  });
});
