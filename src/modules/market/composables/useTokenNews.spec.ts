import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import type { TokenNewsFeed, TokenNewsItem } from '@/api/token-news-api';

const mocks = vi.hoisted(() => ({
  news: { getTokenNews: vi.fn() },
  wallet: { loggedWallet: { chain: 'Cardano', network: 'Mainnet' } as { chain: string; network: string } | null },
}));
vi.mock('@/api/token-news-api', () => ({ default: mocks.news }));
vi.mock('@/stores/walletStore', () => ({ walletStore: mocks.wallet }));

import {
  NEWS_MAX_ITEMS,
  NEWS_POST_MAX_CHARS,
  NEWS_TITLE_MAX_CHARS,
  parseNewsTime,
  resetTokenNewsState,
  useTokenNews,
  validNewsItem,
  validNewsItems,
} from './useTokenNews';

const NOW = Date.UTC(2026, 11, 10, 12);
const SNEK = '279c909f348e533da5808898f87f9a14bb2c3dfbbacccd631d927a3f534e454b';

function item(overrides: Partial<Record<keyof TokenNewsItem, unknown>> = {}): TokenNewsItem {
  return {
    title: 'Snek lands on a new exchange', url: 'https://www.snek.com/news/1', source: 'www.snek.com',
    publishedAt: '2026-12-09T10:00:00Z', ...overrides,
  } as TokenNewsItem;
}

function feed(items: unknown[]): TokenNewsFeed {
  return { unit: SNEK, items: items as TokenNewsItem[], updatedAt: '2026-12-10T08:00:00Z' };
}

describe('parseNewsTime', () => {
  it('reads ISO-8601 UTC, with or without seconds and fractions', () => {
    expect(parseNewsTime('2026-12-09T10:00:00Z', NOW)).toBe(Date.UTC(2026, 11, 9, 10));
    expect(parseNewsTime('2026-12-09T10:00Z', NOW)).toBe(Date.UTC(2026, 11, 9, 10));
    expect(parseNewsTime('2026-12-09T10:00:00.123456789Z', NOW)).toBe(Date.UTC(2026, 11, 9, 10, 0, 0, 123));
    expect(parseNewsTime('2026-12-09T10:00:00+00:00', NOW)).toBe(Date.UTC(2026, 11, 9, 10));
  });

  it('refuses a malformed, zone-less, non-UTC or future date', () => {
    expect(parseNewsTime('yesterday', NOW)).toBeNull();
    expect(parseNewsTime('2026-12-09T10:00:00', NOW)).toBeNull();
    expect(parseNewsTime('2026-12-09T10:00:00+02:00', NOW)).toBeNull();
    expect(parseNewsTime('2026-13-45T10:00:00Z', NOW)).toBeNull();
    expect(parseNewsTime('2027-01-01T00:00:00Z', NOW)).toBeNull();
    expect(parseNewsTime(1796000000000, NOW)).toBeNull();
  });

  it('reads a date a few minutes ahead (clock skew) as now', () => {
    expect(parseNewsTime('2026-12-10T12:02:00Z', NOW)).toBe(NOW);
  });
});

describe('validNewsItem', () => {
  it('keeps a good item as plain text, its link and host, and its date', () => {
    expect(validNewsItem(item(), NOW)).toEqual({
      title: 'Snek lands on a new exchange', href: 'https://www.snek.com/news/1', host: 'www.snek.com',
      publishedAt: Date.UTC(2026, 11, 9, 10), author: null,
    });
  });

  it('ignores an author on an article: never shown, the article kept as before', () => {
    expect(validNewsItem(item({ author: '@snekcoin' }), NOW)).toMatchObject({ host: 'www.snek.com', author: null });
    expect(validNewsItem(item({ author: '<b>Gero</b>' }), NOW)).toMatchObject({ author: null });
  });

  it('cleans the title like a description, on one line, and caps it', () => {
    expect(validNewsItem(item({ title: '  <b>Big</b>\n news\u202e here\u200b ' }), NOW)?.title).toBe('<b>Big</b> news here');
    const long = validNewsItem(item({ title: 'x'.repeat(500) }), NOW)!.title;
    expect(long).toHaveLength(NEWS_TITLE_MAX_CHARS);
    expect(long.endsWith('…')).toBe(true);
  });

  it('keeps an item whose date is bad or in the future, without the date', () => {
    expect(validNewsItem(item({ publishedAt: 'not a date' }), NOW)).toMatchObject({ publishedAt: null });
    expect(validNewsItem(item({ publishedAt: '2030-01-01T00:00:00Z' }), NOW)).toMatchObject({ publishedAt: null });
    expect(validNewsItem(item({ publishedAt: undefined }), NOW)).toMatchObject({ publishedAt: null });
  });

  it('accepts the source in another case or with spaces', () => {
    expect(validNewsItem(item({ source: ' WWW.Snek.com ' }), NOW)?.host).toBe('www.snek.com');
  });

  const dropped: Array<[string, Partial<Record<keyof TokenNewsItem, unknown>>]> = [
    ['plain http', { url: 'http://www.snek.com/news/1' }],
    ['javascript:', { url: 'javascript:alert(1)' }],
    ['credentials', { url: 'https://www.snek.com@evil.example/' }],
    ['host differs from source', { url: 'https://evil.example/news', source: 'www.snek.com' }],
    ['subdomain of the source', { url: 'https://news.www.snek.com/1' }],
    ['parent of the source', { url: 'https://snek.com/1' }],
    ['look-alike host shown as source', { url: 'https://snеk.com/1', source: 'snеk.com' }],
    ['no source', { source: undefined }],
    ['source not a string', { source: 42 }],
    ['blank title', { title: ' \u200b ' }],
    ['title not a string', { title: { html: '<b>' } }],
    ['url not a string', { url: null }],
  ];
  it.each(dropped)('drops an item with %s', (_name, overrides) => {
    expect(validNewsItem(item(overrides), NOW)).toBeNull();
  });

  it('drops anything that is not an object', () => {
    expect(validNewsItem(null, NOW)).toBeNull();
    expect(validNewsItem('https://www.snek.com/', NOW)).toBeNull();
  });
});

describe('validNewsItem: X posts', () => {
  function post(overrides: Partial<Record<keyof TokenNewsItem, unknown>> = {}): TokenNewsItem {
    return {
      title: 'Snek is live on a new DEX today', url: 'https://x.com/snekcoin/status/1866123456789012345',
      source: 'x.com', publishedAt: '2026-12-10T09:00:00Z', author: '@snekcoin', ...overrides,
    } as TokenNewsItem;
  }

  it('keeps a good post with its author', () => {
    expect(validNewsItem(post(), NOW)).toEqual({
      title: 'Snek is live on a new DEX today', href: 'https://x.com/snekcoin/status/1866123456789012345', host: 'x.com',
      publishedAt: Date.UTC(2026, 11, 10, 9), author: '@snekcoin',
    });
  });

  it('matches the username to the author case-insensitively, and keeps the author as sent', () => {
    expect(validNewsItem(post({ url: 'https://x.com/SnekCoin/status/1' }), NOW)?.author).toBe('@snekcoin');
    expect(validNewsItem(post({ author: '@SNEKCOIN' }), NOW)?.author).toBe('@SNEKCOIN');
    expect(validNewsItem(post({ author: '@a', url: 'https://x.com/a/status/9' }), NOW)?.author).toBe('@a');
    expect(validNewsItem(post({ author: '@abc_def_123_456', url: 'https://x.com/abc_def_123_456/status/9' }), NOW)).not.toBeNull();
    expect(validNewsItem(post({ source: ' X.COM ', url: 'https://X.com/snekcoin/status/1' }), NOW)?.host).toBe('x.com');
  });

  const dropped: Array<[string, Partial<Record<keyof TokenNewsItem, unknown>>]> = [
    ['host twitter.com', { url: 'https://twitter.com/snekcoin/status/1' }],
    ['host mobile.x.com', { url: 'https://mobile.x.com/snekcoin/status/1' }],
    ['host x.com.evil.io', { url: 'https://x.com.evil.io/snekcoin/status/1' }],
    ['host twitter.com named as source x.com', { url: 'https://twitter.com/snekcoin/status/1', source: 'x.com' }],
    ['plain http', { url: 'http://x.com/snekcoin/status/1' }],
    ['credentials', { url: 'https://snekcoin@x.com/snekcoin/status/1' }],
    ['a username other than the author', { url: 'https://x.com/snekc0in/status/1' }],
    ['an author other than the username', { author: '@evil' }],
    ['an extra path segment after the id', { url: 'https://x.com/snekcoin/status/1/photo/1' }],
    ['an extra path segment before', { url: 'https://x.com/i/snekcoin/status/1' }],
    ['a trailing slash', { url: 'https://x.com/snekcoin/status/1/' }],
    ['a non-digit post id', { url: 'https://x.com/snekcoin/status/12a' }],
    ['no post id', { url: 'https://x.com/snekcoin/status/' }],
    ['a profile link', { url: 'https://x.com/snekcoin' }],
    ['the i/web/status form', { url: 'https://x.com/i/web/status/1', author: '@i' }],
    ['a query string', { url: 'https://x.com/snekcoin/status/1?s=20' }],
    ['an empty query string', { url: 'https://x.com/snekcoin/status/1?' }],
    ['a fragment', { url: 'https://x.com/snekcoin/status/1#m' }],
    ['an empty fragment', { url: 'https://x.com/snekcoin/status/1#' }],
    ['no author', { author: undefined }],
    ['author without @', { author: 'snekcoin' }],
    ['author with spaces', { author: ' @snekcoin' }],
    ['author longer than 15', { author: '@abcdefghijklmnop', url: 'https://x.com/abcdefghijklmnop/status/1' }],
    ['author with other characters', { author: '@snek-coin', url: 'https://x.com/snek-coin/status/1' }],
    ['author only @', { author: '@' }],
    ['author not a string', { author: ['@snekcoin'] }],
  ];
  it.each(dropped)('drops a post with %s', (_name, overrides) => {
    expect(validNewsItem(post(overrides), NOW)).toBeNull();
  });

  it('caps a post at 280 characters and an article at 160, cleaned the same way', () => {
    const postText = validNewsItem(post({ title: `${'y'.repeat(279)}​\n` }), NOW)!.title;
    expect(postText).toBe('y'.repeat(279));
    const longPost = validNewsItem(post({ title: 'y'.repeat(400) }), NOW)!.title;
    expect(longPost).toHaveLength(NEWS_POST_MAX_CHARS);
    expect(longPost.endsWith('…')).toBe(true);
    expect(validNewsItem(post({ title: 'y'.repeat(NEWS_POST_MAX_CHARS) }), NOW)!.title).toBe('y'.repeat(NEWS_POST_MAX_CHARS));
    expect(validNewsItem(item({ title: 'y'.repeat(200) }), NOW)!.title).toHaveLength(NEWS_TITLE_MAX_CHARS);
    expect(validNewsItem(item({ title: 'y'.repeat(200), author: '@snekcoin' }), NOW)!.title).toHaveLength(NEWS_TITLE_MAX_CHARS);
  });
});

describe('validNewsItems', () => {
  it('keeps the server order of a mixed list, drops a bad post, and stops at the cap', () => {
    const mixed = [
      item({ url: 'https://x.com/snekcoin/status/7', source: 'x.com', author: '@snekcoin', title: 'post 1' }),
      item({ url: 'https://www.snek.com/a', title: 'article 1' }),
      item({ url: 'https://x.com/snekcoin/status/8?s=20', source: 'x.com', author: '@snekcoin', title: 'bad post' }),
      item({ url: 'https://x.com/snekcoin/status/9', source: 'x.com', author: '@snekcoin', title: 'post 2' }),
      item({ url: 'https://www.snek.com/b', title: 'article 2', author: '@snekcoin' }),
      item({ url: 'https://x.com/snekcoin/status/10', source: 'x.com', author: '@snekcoin', title: 'post 3' }),
      item({ url: 'https://www.snek.com/c', title: 'article 3' }),
    ];
    const shown = validNewsItems(feed(mixed), NOW);
    expect(shown.map(entry => [entry.title, entry.author])).toEqual([
      ['post 1', '@snekcoin'], ['article 1', null], ['post 2', '@snekcoin'], ['article 2', null], ['post 3', '@snekcoin'],
    ]);
  });

  it('keeps the order, drops bad and duplicate items and stops at the cap', () => {
    const items = [
      item({ url: 'https://www.snek.com/1', title: 'one' }),
      item({ url: 'http://www.snek.com/2', title: 'bad' }),
      item({ url: 'https://www.snek.com/1', title: 'duplicate' }),
      ...Array.from({ length: 8 }, (_, i) => item({ url: `https://www.snek.com/${i + 3}`, title: `n${i + 3}` })),
    ];
    const shown = validNewsItems(feed(items), NOW);
    expect(shown).toHaveLength(NEWS_MAX_ITEMS);
    expect(shown.map(entry => entry.title)).toEqual(['one', 'n3', 'n4', 'n5', 'n6']);
  });

  it('is empty for an empty or malformed feed', () => {
    expect(validNewsItems(feed([]), NOW)).toEqual([]);
    expect(validNewsItems({ unit: SNEK, items: 'nope' } as unknown as TokenNewsFeed, NOW)).toEqual([]);
    expect(validNewsItems(null, NOW)).toEqual([]);
  });
});

describe('useTokenNews', () => {
  function host(unit: string) {
    const unitRef = ref(unit);
    let api!: ReturnType<typeof useTokenNews>;
    mount(defineComponent({ setup() { api = useTokenNews(unitRef); return () => h('div'); } }));
    return { unitRef, api: () => api };
  }

  beforeEach(() => {
    resetTokenNewsState();
    mocks.wallet.loggedWallet = { chain: 'Cardano', network: 'Mainnet' };
    mocks.news.getTokenNews.mockReset().mockResolvedValue({ state: 'ready', data: feed([item()]) });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('asks for the token\'s five newest headlines and shows the valid ones', async () => {
    const { api } = host(SNEK);
    await flushPromises();
    expect(mocks.news.getTokenNews).toHaveBeenCalledWith(SNEK, 5);
    expect(api().hasNews.value).toBe(true);
    expect(api().items.value.map(entry => entry.host)).toEqual(['www.snek.com']);
  });

  it('shows nothing while the request is in flight', async () => {
    let release!: (value: unknown) => void;
    mocks.news.getTokenNews.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const { api } = host(SNEK);
    await flushPromises();
    expect(api().hasNews.value).toBe(false);
    release({ state: 'ready', data: feed([item()]) });
    await flushPromises();
    expect(api().hasNews.value).toBe(true);
  });

  it('has no news for an empty feed or one with only invalid items', async () => {
    mocks.news.getTokenNews.mockResolvedValueOnce({ state: 'ready', data: feed([]) });
    const empty = host(SNEK);
    await flushPromises();
    expect(empty.api().hasNews.value).toBe(false);
    mocks.news.getTokenNews.mockResolvedValueOnce({ state: 'ready', data: feed([item({ url: 'https://evil.example/' })]) });
    const invalid = host('b'.repeat(56) + '01');
    await flushPromises();
    expect(invalid.api().hasNews.value).toBe(false);
  });

  it('reads a 404 as "no feed for this token" and asks again for the next token', async () => {
    mocks.news.getTokenNews.mockResolvedValue({ state: 'unavailable', status: 404 });
    const { api, unitRef } = host(SNEK);
    await flushPromises();
    expect(api().hasNews.value).toBe(false);
    unitRef.value = 'b'.repeat(56) + '01';
    await flushPromises();
    expect(mocks.news.getTokenNews).toHaveBeenCalledTimes(2);
  });

  it.each([403, 405, 501])('stops asking for every token after a %i', async (status) => {
    mocks.news.getTokenNews.mockResolvedValue({ state: 'unavailable', status });
    const { unitRef } = host(SNEK);
    await flushPromises();
    unitRef.value = 'b'.repeat(56) + '01';
    await flushPromises();
    expect(mocks.news.getTokenNews).toHaveBeenCalledTimes(1);
  });

  it('asks nothing for ADA, an invalid unit, a testnet wallet, or a Bitcoin or Midnight wallet', async () => {
    host('lovelace');
    host('');
    host(`${SNEK}/../x`);
    for (const wallet of [
      { chain: 'Cardano', network: 'Preprod' }, { chain: 'Cardano', network: 'Preview' },
      { chain: 'Bitcoin', network: 'Mainnet' }, { chain: 'Midnight', network: 'Mainnet' },
    ]) {
      mocks.wallet.loggedWallet = wallet;
      const other = host(SNEK);
      await flushPromises();
      expect(other.api().hasNews.value).toBe(false);
    }
    mocks.wallet.loggedWallet = null;
    host(SNEK);
    await flushPromises();
    expect(mocks.news.getTokenNews).not.toHaveBeenCalled();
  });

  it('hides quietly on a real failure, logging nothing', async () => {
    const warn = vi.spyOn(console, 'warn');
    const error = vi.spyOn(console, 'error');
    const log = vi.spyOn(console, 'log');
    mocks.news.getTokenNews.mockRejectedValue(new Error('Network Error https://www.snek.com/news/1'));
    const { api } = host(SNEK);
    await flushPromises();
    expect(api().hasNews.value).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('reuses a read feed for the same token in this page', async () => {
    host(SNEK);
    await flushPromises();
    const again = host(SNEK);
    await flushPromises();
    expect(again.api().hasNews.value).toBe(true);
    expect(mocks.news.getTokenNews).toHaveBeenCalledTimes(1);
  });

  it('keeps an older token\'s late answer out of the newer token\'s news', async () => {
    let release!: (value: unknown) => void;
    mocks.news.getTokenNews.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const { api, unitRef } = host(SNEK);
    unitRef.value = 'b'.repeat(56) + '01';
    mocks.news.getTokenNews.mockResolvedValue({ state: 'unavailable', status: 404 });
    await flushPromises();
    release({ state: 'ready', data: feed([item()]) });
    await flushPromises();
    expect(api().hasNews.value).toBe(false);
  });

  describe('only when wanted', () => {
    const OTHER = 'b'.repeat(56) + '01';
    function hostWanting(unit: string, wantedAtFirst: boolean) {
      const unitRef = ref(unit);
      const wanted = ref(wantedAtFirst);
      let api!: ReturnType<typeof useTokenNews>;
      mount(defineComponent({ setup() { api = useTokenNews(unitRef, wanted); return () => h('div'); } }));
      return { unitRef, wanted, api: () => api };
    }

    it('asks nothing until the headlines are wanted, then asks once', async () => {
      const { api, wanted } = hostWanting(SNEK, false);
      await flushPromises();
      expect(mocks.news.getTokenNews).not.toHaveBeenCalled();
      expect(api().hasNews.value).toBe(false);
      wanted.value = true;
      await flushPromises();
      expect(mocks.news.getTokenNews).toHaveBeenCalledTimes(1);
      expect(mocks.news.getTokenNews).toHaveBeenCalledWith(SNEK, 5);
      expect(api().hasNews.value).toBe(true);
    });

    it('keeps the headlines when they are no longer wanted, and asks nothing more for them', async () => {
      const { api, wanted } = hostWanting(SNEK, true);
      await flushPromises();
      wanted.value = false;
      await flushPromises();
      expect(api().hasNews.value).toBe(true);
      wanted.value = true;
      await flushPromises();
      expect(api().hasNews.value).toBe(true);
      expect(mocks.news.getTokenNews).toHaveBeenCalledTimes(1);
    });

    it('drops the previous token\'s headlines at once and asks for the next token only when wanted', async () => {
      const { api, wanted, unitRef } = hostWanting(SNEK, true);
      await flushPromises();
      wanted.value = false;
      unitRef.value = OTHER;
      await flushPromises();
      expect(api().hasNews.value).toBe(false);
      expect(mocks.news.getTokenNews).toHaveBeenCalledTimes(1);
      wanted.value = true;
      await flushPromises();
      expect(mocks.news.getTokenNews).toHaveBeenCalledTimes(2);
      expect(mocks.news.getTokenNews).toHaveBeenLastCalledWith(OTHER, 5);
      expect(api().hasNews.value).toBe(true);
    });

    it('keeps showing the headlines while a newer answer for the same token is on its way', async () => {
      const { api, wanted } = hostWanting(SNEK, true);
      await flushPromises();
      wanted.value = false;
      await flushPromises();
      // Later than the page's reuse time: wanting them again asks again.
      const later = Date.now() + 11 * 60 * 1000;
      vi.spyOn(Date, 'now').mockReturnValue(later);
      let release!: (value: unknown) => void;
      mocks.news.getTokenNews.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
      wanted.value = true;
      await flushPromises();
      expect(mocks.news.getTokenNews).toHaveBeenCalledTimes(2);
      expect(api().hasNews.value).toBe(true);
      release({ state: 'ready', data: feed([item({ title: 'Newer headline' })]) });
      await flushPromises();
      expect(api().items.value.map(entry => entry.title)).toEqual(['Newer headline']);
    });

    it('asks by default: a caller that says nothing about wanting gets the headlines', async () => {
      const { api } = host(SNEK);
      await flushPromises();
      expect(api().hasNews.value).toBe(true);
    });
  });
});
