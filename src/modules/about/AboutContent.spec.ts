import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { i18nPlugin } from '@/plugins/i18n';
import { CHROME_WEB_STORE_ABOUT_URL } from '@/config/storeLinks';
import assets from '@/utils/assets';
import AboutContent from './AboutContent.vue';
import { ADLABS_LINKEDIN_URL, ADLABS_WEBSITE_URL, COMMUNITY_LINKS } from './aboutLinks';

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
    for (const link of COMMUNITY_LINKS) {
      expect(wrapper.find(`[data-test="about-community-${link.name}"]`).attributes('href')).toBe(link.href);
    }
    expect(wrapper.find('[data-test="about-rate"]').attributes('href')).toBe(CHROME_WEB_STORE_ABOUT_URL);
    expect(CHROME_WEB_STORE_ABOUT_URL).toContain('utm_source=ext_about');
  });

  it('resolves every bundled brand mark, as a mask that takes the link colour on hover', () => {
    const marks = COMMUNITY_LINKS.filter((link) => !link.icon.startsWith('mdi-'));
    expect(marks.length).toBeGreaterThan(0);
    for (const link of marks) {
      expect((assets as unknown as Record<string, string>)[link.icon], link.icon).toBeTruthy();
    }
    const wrapper = show();
    // An <img> keeps its own colour, so its icon would not light up on hover with the others.
    expect(wrapper.findAll('.about-social img')).toHaveLength(0);
    const drawn = wrapper.findAll<HTMLElement>('.about-social__mark');
    expect(drawn).toHaveLength(marks.length);
    for (const mark of drawn) {
      expect(mark.element.style.maskImage).toMatch(/^url\(.+\)$/);
    }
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
    expect(text).not.toMatch(/\b(the )?first (Cardano|debit|card|wallet)/i);
  });

  it('shows no untranslated key', () => {
    expect(show().text()).not.toMatch(/\babout\.[a-zA-Z.]+/);
  });
});
