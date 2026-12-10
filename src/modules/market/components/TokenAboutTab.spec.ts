import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import TokenAboutTab from './TokenAboutTab.vue';
import { buildTokenProfile, type TokenProfile } from '@/modules/market/composables/useTokenProfile';
import type { TokenMetadataProfile } from '@/api/market-terminal-api';
import { validNewsItems, type TokenNewsEntry } from '@/modules/market/composables/useTokenNews';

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

function render(profile: TokenProfile | null, withheld = false, news?: TokenNewsEntry[]) {
  return mount(TokenAboutTab, {
    props: { profile, withheld, news, formatUsd: (usd: number) => `$${usd}` },
    global: { plugins: [createTestVuetify()], mocks: { $t: (key: string) => key } },
  });
}

const HEADLINE: TokenNewsEntry = {
  title: '<b>Claim</b> https://evil.example/claim', href: 'https://www.snek.com/news/1', host: 'www.snek.com',
  publishedAt: Date.now() - 3 * 3600 * 1000, author: null,
};

const POST: TokenNewsEntry = {
  title: '<b>Live</b> on a new DEX today', href: 'https://x.com/snekcoin/status/1866123456789012345', host: 'x.com',
  publishedAt: Date.now() - 2 * 3600 * 1000, author: '@snekcoin',
};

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

  describe('News', () => {
    it('shows each headline as a plain-text link with its host and date, opened like the other links, under the note', () => {
      const wrapper = render(null, false, [HEADLINE]);
      const section = wrapper.get('[data-test="token-about-news"]');
      expect(section.text()).toContain('announce.kind.news');
      expect(wrapper.get('[data-test="token-about-news-note"]').text()).toBe('tokenInsights.aboutNewsNote');
      const link = wrapper.get('[data-test="token-about-news-link"]');
      expect(link.attributes('href')).toBe('https://www.snek.com/news/1');
      expect(link.attributes('target')).toBe('_blank');
      expect(link.attributes('rel')).toBe('noopener noreferrer');
      expect(link.attributes('referrerpolicy')).toBe('no-referrer');
      const title = wrapper.get('[data-test="token-about-news-title"]');
      expect(title.text()).toBe(HEADLINE.title);
      expect(title.element.children).toHaveLength(0);
      expect(wrapper.find('b').exists()).toBe(false);
      expect(wrapper.findAll('a')).toHaveLength(1);
      expect(wrapper.get('[data-test="token-about-news-host"]').text()).toBe('www.snek.com');
      expect(wrapper.get('[data-test="token-about-news-date"]').text()).toBe('3h ago');
      expect(wrapper.get('[data-test="token-about-news-date"]').attributes('title')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(wrapper.find('[data-test="token-about-news-author"]').exists()).toBe(false);
      expect(wrapper.find('[data-test="token-about-news-venue"]').exists()).toBe(false);
      expect(title.classes()).not.toContain('about-news-title--post');
      expect(title.attributes('title')).toBeUndefined();
    });

    it('shows an X post with "X", its handle and date on the meta line, its text clamped and plain', () => {
      const wrapper = render(null, false, [POST]);
      const link = wrapper.get('[data-test="token-about-news-link"]');
      expect(link.attributes('href')).toBe(POST.href);
      expect(link.attributes('target')).toBe('_blank');
      expect(link.attributes('rel')).toBe('noopener noreferrer');
      expect(link.attributes('referrerpolicy')).toBe('no-referrer');
      const title = wrapper.get('[data-test="token-about-news-title"]');
      expect(title.text()).toBe(POST.title);
      expect(title.element.children).toHaveLength(0);
      expect(title.classes()).toContain('about-news-title--post');
      expect(title.attributes('title')).toBe(POST.title);
      expect(wrapper.find('b').exists()).toBe(false);
      const meta = wrapper.get('[data-test="token-about-news-meta"]');
      expect(wrapper.get('[data-test="token-about-news-venue"]').text()).toBe('X');
      expect(wrapper.get('[data-test="token-about-news-author"]').text()).toBe('@snekcoin');
      expect(wrapper.find('[data-test="token-about-news-host"]').exists()).toBe(false);
      expect(meta.text()).toMatch(/^X\s*@snekcoin\s*2h ago/);
      expect(wrapper.get('[data-test="token-about-news-note"]').text()).toBe('tokenInsights.aboutNewsNote');
    });

    it('lists posts and articles together in the order given, each with its own meta line', () => {
      const wrapper = render(null, false, [POST, HEADLINE]);
      const metas = wrapper.findAll('[data-test="token-about-news-meta"]');
      expect(metas).toHaveLength(2);
      expect(metas[0].find('[data-test="token-about-news-author"]').text()).toBe('@snekcoin');
      expect(metas[1].find('[data-test="token-about-news-host"]').text()).toBe('www.snek.com');
      expect(metas[1].find('[data-test="token-about-news-author"]').exists()).toBe(false);
    });

    it('leaves the date out for a headline without a usable one', () => {
      const wrapper = render(null, false, [{ ...HEADLINE, publishedAt: null }]);
      expect(wrapper.find('[data-test="token-about-news-link"]').exists()).toBe(true);
      expect(wrapper.find('[data-test="token-about-news-date"]').exists()).toBe(false);
    });

    it('renders only the items that passed the checks', () => {
      const news = validNewsItems({
        unit: 'a'.repeat(58), updatedAt: '2026-12-10T08:00:00Z',
        items: [
          { title: 'Good', url: 'https://www.snek.com/1', source: 'www.snek.com', publishedAt: '2026-12-09T10:00:00Z' },
          { title: 'Elsewhere', url: 'https://evil.example/1', source: 'www.snek.com', publishedAt: '2026-12-09T10:00:00Z' },
          { title: 'Script', url: 'javascript:alert(1)', source: 'www.snek.com', publishedAt: '2026-12-09T10:00:00Z' },
        ],
      }, NOW);
      const wrapper = render(null, false, news);
      expect(wrapper.findAll('[data-test="token-about-news-title"]').map(title => title.text())).toEqual(['Good']);
      expect(wrapper.html()).not.toContain('evil.example');
      expect(wrapper.html()).not.toContain('javascript:');
    });

    it('has no News section without headlines', () => {
      const profile = buildTokenProfile(meta({ description: 'About.' }), null, NOW);
      expect(render(profile).find('[data-test="token-about-news"]').exists()).toBe(false);
      expect(render(profile, false, []).find('[data-test="token-about-news"]').exists()).toBe(false);
    });

    it('shows news for an unverified token next to the withheld note', () => {
      const profile: TokenProfile = {
        label: 'Meme', categories: [], project: null, description: null, links: [], tokenListVerified: false,
        totalSupply: null, circulatingSupply: null, fdvUsd: null, holders: null, trackedSince: null,
      };
      const wrapper = render(profile, true, [HEADLINE]);
      expect(wrapper.find('[data-test="token-about-withheld"]').exists()).toBe(true);
      expect(wrapper.find('[data-test="token-about-news-link"]').exists()).toBe(true);
    });
  });
});
