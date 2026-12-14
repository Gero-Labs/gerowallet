import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { i18nPlugin } from '@/plugins/i18n';
import { CHROME_WEB_STORE_ABOUT_URL } from '@/config/storeLinks';
import AboutContent from './AboutContent.vue';
import { ADLABS_LINKEDIN_URL, ADLABS_WEBSITE_URL, COMMUNITY_LINKS, GERO_GITHUB_URL } from './aboutLinks';

enableAutoUnmount(afterEach);

let router: Router;
beforeEach(async () => {
  router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/about', component: { template: '<div />' } },
    { path: '/help', component: { template: '<div />' } },
  ] });
  await router.push('/about');
  await router.isReady();
});

function show() {
  return mount(AboutContent, { global: { plugins: [createTestVuetify(), i18nPlugin, router] } });
}

describe('About content', () => {
  it('shows the version of this build', () => {
    vi.stubGlobal('APP_VERSION', '9.8.7');
    try {
      expect(show().find('[data-test="about-version"]').text()).toBe('Version 9.8.7');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('opens every outside link in a new tab without an opener', () => {
    const wrapper = show();
    const outside = wrapper.findAll('a[target="_blank"]');
    expect(outside.length).toBeGreaterThan(0);
    for (const link of outside) {
      expect(link.attributes('href')).toMatch(/^https:\/\//);
      expect(link.attributes('rel')).toBe('noopener noreferrer');
    }
  });

  it('links the company, the code, the community and the store reviews', () => {
    const wrapper = show();
    expect(wrapper.find('[data-test="about-adlabs"]').attributes('href')).toBe(ADLABS_WEBSITE_URL);
    expect(wrapper.find('[data-test="about-linkedin"]').attributes('href')).toBe(ADLABS_LINKEDIN_URL);
    expect(wrapper.find('[data-test="about-proof-openSource"]').attributes('href')).toBe(GERO_GITHUB_URL);
    for (const link of COMMUNITY_LINKS) {
      expect(wrapper.find(`[data-test="about-community-${link.name}"]`).attributes('href')).toBe(link.href);
    }
    expect(wrapper.find('[data-test="about-rate"]').attributes('href')).toBe(CHROME_WEB_STORE_ABOUT_URL);
    expect(CHROME_WEB_STORE_ABOUT_URL).toContain('utm_source=ext_about');
  });

  it('keeps help inside the wallet, closing the dialog around it, and support on email', async () => {
    const wrapper = show();
    const help = wrapper.find('[data-test="about-help"]');
    expect(help.attributes('href')).toBe('/help');
    await help.trigger('click');
    expect(wrapper.emitted('navigate')).toHaveLength(1);
    expect(wrapper.find('[data-test="about-support"]').attributes('href')).toBe('mailto:support@gerowallet.io');
  });

  it('names no founder and makes no "first" claim', () => {
    const text = show().text();
    expect(text).toContain('A.D. Labs');
    expect(text).not.toMatch(/Adam|David|Edri|Cazes/);
    expect(text).not.toMatch(/\bfirst\b/i);
  });

  it('shows no untranslated key', () => {
    expect(show().text()).not.toMatch(/\babout\.[a-zA-Z.]+/);
  });
});
