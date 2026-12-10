import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import TokenAboutTab from './TokenAboutTab.vue';
import { buildTokenProfile, type TokenProfile } from '@/modules/market/composables/useTokenProfile';
import type { TokenMetadataProfile } from '@/api/market-terminal-api';

vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key) }),
}));

enableAutoUnmount(afterEach);

const NOW = Date.UTC(2026, 11, 10);

function meta(overrides: Partial<TokenMetadataProfile>): TokenMetadataProfile {
  return {
    assetId: 'a'.repeat(58), policyId: 'a'.repeat(56), assetName: 'aa', fingerprint: null, name: 'Fixture',
    ticker: 'FIX', decimals: 0, description: null, url: null, imageUrl: null, project: null, categories: null,
    verified: null, ...overrides,
  };
}

function render(profile: TokenProfile, withheld = false) {
  return mount(TokenAboutTab, {
    props: { profile, withheld, formatUsd: (usd: number) => `$${usd}` },
    global: { plugins: [createTestVuetify()], mocks: { $t: (key: string) => key } },
  });
}

describe('TokenAboutTab', () => {
  it('renders a hostile description as plain text: no markup, no auto-linked URL', () => {
    const description = '<img src=x onerror="alert(1)"><b>Claim</b> your airdrop at https://evil.example/claim <script>alert(2)</script>';
    const wrapper = render(buildTokenProfile(meta({ description }), null, NOW));
    const text = wrapper.get('[data-test="token-about-description-text"]');
    expect(text.text()).toBe(description);
    expect(text.element.children).toHaveLength(0);
    expect(wrapper.find('img').exists()).toBe(false);
    expect(wrapper.find('b').exists()).toBe(false);
    expect(wrapper.find('script').exists()).toBe(false);
    expect(wrapper.findAll('a')).toHaveLength(0);
  });

  it('collapses a long description behind Show more and expands it', async () => {
    const description = 'word '.repeat(120).trim();
    const wrapper = render(buildTokenProfile(meta({ description }), null, NOW));
    const text = () => wrapper.get('[data-test="token-about-description-text"]').text();
    expect(text().length).toBeLessThan(description.length);
    const more = wrapper.get('[data-test="token-about-more"]');
    expect(more.text()).toBe('tokenInsights.aboutShowMore');
    expect(more.attributes('aria-expanded')).toBe('false');
    await more.trigger('click');
    expect(text()).toBe(description);
    expect(wrapper.get('[data-test="token-about-more"]').text()).toBe('tokenInsights.aboutShowLess');
  });

  it('shows no Show more for a short description', () => {
    const wrapper = render(buildTokenProfile(meta({ description: 'Short.' }), null, NOW));
    expect(wrapper.find('[data-test="token-about-more"]').exists()).toBe(false);
  });

  it('shows each checked link with its real hostname, opened outside the extension, under the caution line', () => {
    const wrapper = render(buildTokenProfile(meta({
      url: 'https://www.snek.com/',
      socialLinks: { twitter: 'https://x.com/snekcoinada', discord: 'javascript:alert(1)', telegram: 'http://t.me/snek' },
    }), null, NOW));
    const links = wrapper.findAll('[data-test="token-about-link"]');
    expect(links.map(link => link.attributes('href'))).toEqual(['https://www.snek.com/', 'https://x.com/snekcoinada']);
    expect(wrapper.findAll('[data-test="token-about-link-host"]').map(host => host.text())).toEqual(['www.snek.com', 'x.com']);
    for (const link of links) {
      expect(link.attributes('target')).toBe('_blank');
      expect(link.attributes('rel')).toBe('noopener noreferrer');
      expect(link.attributes('referrerpolicy')).toBe('no-referrer');
    }
    expect(links[0].text()).toContain('tokenInsights.aboutWebsite');
    expect(links[1].text()).toContain('X');
    expect(wrapper.get('[data-test="token-about-caution"]').text()).toBe('tokenInsights.aboutLinksCaution');
    expect(wrapper.html()).not.toContain('javascript:');
  });

  it('names the sources of the issuer-written fields', () => {
    const wrapper = render(buildTokenProfile(meta({
      description: 'About.', project: 'Snek', verified: true, socialLinks: { twitter: 'https://x.com/snek' },
    }), null, NOW));
    expect(wrapper.get('[data-test="token-about-sources"]').text()).toBe(
      'tokenInsights.aboutSources:{"sources":"tokenInsights.aboutSourceRegistry, tokenInsights.aboutSourceTokenListVerified"}',
    );
  });

  it('shows the label, the figures and the withheld note, and no link section or caution without links', () => {
    const profile: TokenProfile = {
      label: 'Meme', categories: [], project: null, description: null, links: [], tokenListVerified: false,
      totalSupply: 76715880000, circulatingSupply: 74698464757, fdvUsd: 27764909.61, holders: 40816,
      trackedSince: Date.UTC(2025, 0, 1, 0, 34, 54),
    };
    const wrapper = render(profile, true);
    expect(wrapper.get('[data-test="token-about-label"]').text()).toBe('Meme');
    const facts = wrapper.get('[data-test="token-about-facts"]').text();
    expect(facts).toContain('76.72B');
    expect(facts).toContain('74.70B');
    expect(facts).toContain('$27764909.61');
    expect(facts).toContain('40,816');
    expect(facts).toContain('2025-01-01');
    expect(wrapper.get('[data-test="token-about-withheld"]').text()).toBe('tokenInsights.aboutUnverifiedWithheld');
    expect(wrapper.find('[data-test="token-about-links"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="token-about-caution"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="token-about-sources"]').exists()).toBe(false);
  });
});
