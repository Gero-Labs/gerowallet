import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import type { TokenMetadataProfile } from '@/api/market-terminal-api';
import type { TokenPriceResponse } from '@/api/market-api';

const mocks = vi.hoisted(() => ({
  terminal: { getTokenMetadata: vi.fn(), getTokenPriceRow: vi.fn() },
  wallet: { loggedWallet: { chain: 'Cardano', network: 'Mainnet' } as { chain: string; network: string } | null },
}));
vi.mock('@/api/market-terminal-api', () => ({ default: mocks.terminal }));
vi.mock('@/stores/walletStore', () => ({ walletStore: mocks.wallet }));

import {
  buildTokenProfile,
  cleanProfileText,
  descriptionPreview,
  DESCRIPTION_MAX_CHARS,
  isTokenUnit,
  parseEngineTime,
  profileHasContent,
  resetTokenProfileState,
  safeProfileLink,
  useTokenProfile,
  visibleProfile,
  type ProfileLinkKind,
} from './useTokenProfile';

const NOW = Date.UTC(2026, 11, 10);
const SNEK = '279c909f348e533da5808898f87f9a14bb2c3dfbbacccd631d927a3f534e454b';

// Shapes as the engine answered for SNEK on 2026-12-10 (logo trimmed), plus socialLinks as the
// controller writes them when the Minswap token list has them.
function metadata(overrides: Partial<TokenMetadataProfile> = {}): TokenMetadataProfile {
  return {
    assetId: SNEK, policyId: SNEK.slice(0, 56), assetName: '534e454b',
    fingerprint: 'asset108xu02ckwrfc8qs9d97mgyh4kn8gdu9w8f5sxk', name: 'Snek', ticker: 'SNEK', decimals: 0,
    description: 'A meme, and a memecoin', url: 'https://www.snek.com/', imageUrl: null,
    project: null, categories: null, verified: null,
    ...overrides,
  };
}

function priceRow(overrides: Partial<TokenPriceResponse> = {}): TokenPriceResponse {
  return {
    assetId: SNEK, dex: null, assetNameAscii: 'SNEK', priceAda: 0.0028, priceUsd: 0.00036, priceEur: 0.00033,
    priceChange1h: 0.79, priceChange24h: 2.23, priceChange7d: 3.15, priceChange30d: 0.96,
    tvl: 564931, volume24h: 19858, volume7d: 327831, organicVolume24h: 8262, txnCount24h: 146, makerCount24h: 28,
    totalSupply: 76715880000, circulatingSupply: 74698464757, fdv: 27764909.61, marketCapBasis: 'CIRCULATING',
    marketCap: 27034769, liquidity: 4415802, holders: 40816, name: 'Snek', ticker: 'SNEK', logo: null,
    fingerprint: null, decimals: 0, verified: true, isNew: false, updatedAt: '2026-12-10T15:08:07',
    firstSeen: '2025-01-01T00:34:54', label: 'Meme',
    ...overrides,
  };
}

describe('safeProfileLink', () => {
  const accepted: Array<[string, ProfileLinkKind, string]> = [
    ['https://www.snek.com/', 'website', 'www.snek.com'],
    ['  https://minswap.org  ', 'website', 'minswap.org'],
    ['HTTPS://Midnight.Network/path?q=1#x', 'website', 'midnight.network'],
    ['https://x.com/snekcoinada', 'x', 'x.com'],
    ['https://twitter.com/minswap', 'x', 'twitter.com'],
    ['https://discord.gg/abc', 'discord', 'discord.gg'],
    ['https://t.me/snek', 'telegram', 't.me'],
    ['https://www.coingecko.com/en/coins/snek', 'coinGecko', 'www.coingecko.com'],
    ['https://coinmarketcap.com/currencies/snek/', 'coinMarketCap', 'coinmarketcap.com'],
  ];
  it.each(accepted)('accepts %s as %s, showing host %s', (raw, kind, host) => {
    expect(safeProfileLink(raw, kind)).toMatchObject({ kind, host });
  });

  it('shows a look-alike (internationalized) hostname as its real ASCII form', () => {
    // 'snеk' with a Cyrillic е (U+0435): reads as snek.com, is not.
    const link = safeProfileLink('https://snеk.com/', 'website');
    expect(link?.host).toMatch(/^xn--[a-z0-9-]+\.com$/);
    expect(link?.host).not.toBe('snek.com');
  });

  const rejected: Array<[string, unknown, ProfileLinkKind]> = [
    ['javascript:', 'javascript:alert(1)', 'website'],
    ['javascript: with spaces', ' JaVaScRiPt:alert(document.cookie)', 'website'],
    ['data:', 'data:text/html,<script>alert(1)</script>', 'website'],
    ['plain http', 'http://www.snek.com/', 'website'],
    ['protocol-relative', '//evil.example/', 'website'],
    ['no scheme', 'www.snek.com', 'website'],
    ['ftp', 'ftp://files.example.com/', 'website'],
    ['credentials', 'https://user:pass@evil.example/', 'website'],
    ['user name only (snek.com@ trick)', 'https://www.snek.com@evil.example/', 'website'],
    ['explicit port', 'https://evil.example:8443/', 'website'],
    ['IPv4 host', 'https://192.168.1.1/', 'website'],
    ['IPv6 host', 'https://[::1]/', 'website'],
    ['one-label host', 'https://localhost/', 'website'],
    ['backslash host trick', 'https://evil.example\\@snek.com/', 'website'],
    ['embedded newline', 'https://snek.com/\nhttps://evil.example', 'website'],
    ['embedded tab', 'https://sn\tek.com/', 'website'],
    ['inner space', 'https://snek.com/ fake', 'website'],
    ['too long', 'https://example.com/' + 'a'.repeat(2100), 'website'],
    ['not a string', 42, 'website'],
    ['null', null, 'website'],
    ['empty', '   ', 'website'],
    ['X link to another site', 'https://evil.example/snek', 'x'],
    ['X look-alike suffix', 'https://x.com.evil.example/', 'x'],
    ['X look-alike prefix', 'https://notx.com/', 'x'],
    ['Discord link to another site', 'https://discord-gift.example/', 'discord'],
    ['Telegram link to another site', 'https://telegram.example/', 'telegram'],
    ['CoinGecko look-alike', 'https://coingecko.com.evil.example/', 'coinGecko'],
  ];
  it.each(rejected)('rejects %s', (_name, raw, kind) => {
    expect(safeProfileLink(raw, kind)).toBeNull();
  });
});

describe('cleanProfileText', () => {
  it('removes bidirectional overrides, zero-width and control characters', () => {
    expect(cleanProfileText('Safe‮txt.exe​ and\u0007 more', 100)).toBe('Safetxt.exe and more');
  });

  it('keeps single newlines, collapses runs of blank lines, and trims', () => {
    expect(cleanProfileText('  one\r\n\r\n\r\n\r\ntwo\nthree  ', 100)).toBe('one\n\ntwo\nthree');
  });

  it('folds everything to one line when asked', () => {
    expect(cleanProfileText('Meme\n  coin', 48, true)).toBe('Meme coin');
  });

  it('caps the length with an ellipsis', () => {
    const text = cleanProfileText('x'.repeat(DESCRIPTION_MAX_CHARS + 500), DESCRIPTION_MAX_CHARS)!;
    expect(text).toHaveLength(DESCRIPTION_MAX_CHARS);
    expect(text.endsWith('…')).toBe(true);
  });

  it('is null for a non-string or blank text', () => {
    expect(cleanProfileText(undefined, 10)).toBeNull();
    expect(cleanProfileText({ html: '<b>' }, 10)).toBeNull();
    expect(cleanProfileText(' ​\n ', 10)).toBeNull();
  });

  it('previews a long description at a word boundary', () => {
    const preview = descriptionPreview('word '.repeat(100), 50);
    expect(preview.length).toBeLessThanOrEqual(50);
    expect(preview.endsWith('word…')).toBe(true);
  });
});

describe('parseEngineTime', () => {
  it('reads the engine\'s zone-less UTC time', () => {
    expect(parseEngineTime('2025-12-09T11:25:32', NOW)).toBe(Date.UTC(2025, 11, 9, 11, 25, 32));
  });
  it('refuses malformed, too-early and future times', () => {
    expect(parseEngineTime('09/12/2025', NOW)).toBeNull();
    expect(parseEngineTime('2019-01-01T00:00:00', NOW)).toBeNull();
    expect(parseEngineTime('2027-01-01T00:00:00', NOW)).toBeNull();
    expect(parseEngineTime(1733740000, NOW)).toBeNull();
  });
});

describe('buildTokenProfile', () => {
  it('builds the profile from live-shaped metadata and price row', () => {
    const profile = buildTokenProfile(metadata(), priceRow(), NOW);
    expect(profile).toEqual({
      label: 'Meme',
      categories: [],
      project: null,
      description: 'A meme, and a memecoin',
      links: [{ kind: 'website', href: 'https://www.snek.com/', host: 'www.snek.com', source: 'registry' }],
      tokenListVerified: false,
      totalSupply: 76715880000,
      circulatingSupply: 74698464757,
      fdvUsd: 27764909.61,
      holders: 40816,
      trackedSince: Date.UTC(2025, 0, 1, 0, 34, 54),
    });
  });

  it('adds the token-list links, drops unsafe and duplicate ones, and keeps categories apart from the label', () => {
    const profile = buildTokenProfile(metadata({
      project: 'Snek',
      categories: 'Meme, Community,meme,  ',
      verified: true,
      socialLinks: {
        website: 'https://www.snek.com',
        twitter: 'https://x.com/snekcoinada',
        discord: 'javascript:alert(1)',
        telegram: 'https://evil.example/t',
        coinGecko: 'https://www.coingecko.com/en/coins/snek',
      },
    }), priceRow(), NOW);
    expect(profile.links.map(link => [link.kind, link.host, link.source])).toEqual([
      ['website', 'www.snek.com', 'registry'],
      ['x', 'x.com', 'tokenList'],
      ['coinGecko', 'www.coingecko.com', 'tokenList'],
    ]);
    expect(profile.categories).toEqual(['Community']);
    expect(profile.project).toBe('Snek');
    expect(profile.tokenListVerified).toBe(true);
  });

  it('keeps figures out when they are missing, zero or not numbers', () => {
    const profile = buildTokenProfile(null, priceRow({
      totalSupply: 0, circulatingSupply: null, fdv: Number.NaN, holders: null, firstSeen: null, label: null,
    }), NOW);
    expect(profileHasContent(profile)).toBe(false);
  });
});

describe('visibleProfile', () => {
  const full = buildTokenProfile(metadata({ project: 'Snek', categories: 'Community' }), priceRow(), NOW);

  it('shows everything for a verified token', () => {
    expect(visibleProfile(full, true)).toBe(full);
  });

  it('withholds every issuer-written field of an unverified token, keeping the label and figures', () => {
    const shown = visibleProfile(full, false);
    expect(shown.description).toBeNull();
    expect(shown.project).toBeNull();
    expect(shown.categories).toEqual([]);
    expect(shown.links).toEqual([]);
    expect(shown.label).toBe('Meme');
    expect(shown.holders).toBe(40816);
  });

  it('leaves nothing to show for an unverified token with only issuer-written fields', () => {
    const issuerOnly = buildTokenProfile(metadata(), null, NOW);
    expect(profileHasContent(issuerOnly)).toBe(true);
    expect(profileHasContent(visibleProfile(issuerOnly, false))).toBe(false);
  });
});

describe('isTokenUnit', () => {
  it('accepts a policy id with or without an asset name, refuses anything else', () => {
    expect(isTokenUnit(SNEK)).toBe(true);
    expect(isTokenUnit(SNEK.slice(0, 56))).toBe(true);
    expect(isTokenUnit('lovelace')).toBe(false);
    expect(isTokenUnit(`${SNEK}/../../admin`)).toBe(false);
    expect(isTokenUnit(SNEK.slice(0, 55))).toBe(false);
  });
});

describe('useTokenProfile', () => {
  function host(unit: string, verified = true) {
    const unitRef = ref(unit);
    const verifiedRef = ref(verified);
    let api!: ReturnType<typeof useTokenProfile>;
    const wrapper = mount(defineComponent({
      setup() { api = useTokenProfile(unitRef, verifiedRef); return () => h('div'); },
    }));
    return { wrapper, unitRef, verifiedRef, api: () => api };
  }

  beforeEach(() => {
    resetTokenProfileState();
    mocks.wallet.loggedWallet = { chain: 'Cardano', network: 'Mainnet' };
    mocks.terminal.getTokenMetadata.mockReset().mockResolvedValue({ state: 'ready', data: metadata() });
    mocks.terminal.getTokenPriceRow.mockReset().mockResolvedValue({ state: 'ready', data: priceRow() });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('loads the profile and shows the tab', async () => {
    const { api } = host(SNEK);
    await flushPromises();
    expect(api().tabVisible.value).toBe(true);
    expect(api().profile.value?.links).toHaveLength(1);
    expect(api().withheld.value).toBe(false);
  });

  it('withholds the description and links of an unverified token and says so', async () => {
    const { api } = host(SNEK, false);
    await flushPromises();
    expect(api().profile.value?.description).toBeNull();
    expect(api().profile.value?.links).toEqual([]);
    expect(api().withheld.value).toBe(true);
    expect(api().tabVisible.value).toBe(true);
  });

  it('asks nothing for ADA, a Bitcoin wallet or a Midnight wallet', async () => {
    const ada = host('lovelace');
    await flushPromises();
    expect(ada.api().tabVisible.value).toBe(false);
    for (const chain of ['Bitcoin', 'Midnight']) {
      mocks.wallet.loggedWallet = { chain, network: 'Mainnet' };
      const other = host(SNEK);
      await flushPromises();
      expect(other.api().tabVisible.value).toBe(false);
    }
    expect(mocks.terminal.getTokenMetadata).not.toHaveBeenCalled();
    expect(mocks.terminal.getTokenPriceRow).not.toHaveBeenCalled();
  });

  it('reads a 404 as "nothing for this token" and asks again for the next token', async () => {
    mocks.terminal.getTokenMetadata.mockResolvedValue({ state: 'unavailable', status: 404 });
    mocks.terminal.getTokenPriceRow.mockResolvedValue({ state: 'unavailable', status: 404 });
    const { api, unitRef } = host(SNEK);
    await flushPromises();
    expect(api().tabVisible.value).toBe(false);
    unitRef.value = 'b'.repeat(56) + '01';
    await flushPromises();
    expect(mocks.terminal.getTokenMetadata).toHaveBeenCalledTimes(2);
  });

  it('stops asking a route that is not served here (501), for every token', async () => {
    mocks.terminal.getTokenMetadata.mockResolvedValue({ state: 'unavailable', status: 501 });
    const { api, unitRef } = host(SNEK);
    await flushPromises();
    expect(api().profile.value?.description).toBeNull();
    expect(api().tabVisible.value).toBe(true); // the price row still answers
    unitRef.value = 'b'.repeat(56) + '01';
    await flushPromises();
    expect(mocks.terminal.getTokenMetadata).toHaveBeenCalledTimes(1);
    expect(mocks.terminal.getTokenPriceRow).toHaveBeenCalledTimes(2);
  });

  it('hides the tab quietly on a real failure, logging nothing', async () => {
    const warn = vi.spyOn(console, 'warn');
    const error = vi.spyOn(console, 'error');
    mocks.terminal.getTokenMetadata.mockRejectedValue(new Error('Network Error https://www.snek.com/'));
    mocks.terminal.getTokenPriceRow.mockRejectedValue(new Error('timeout'));
    const { api } = host(SNEK);
    await flushPromises();
    expect(api().tabVisible.value).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('keeps an older token\'s late answer out of the newer token\'s profile', async () => {
    let release!: (value: unknown) => void;
    mocks.terminal.getTokenMetadata.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const { api, unitRef } = host(SNEK);
    unitRef.value = 'b'.repeat(56) + '01';
    mocks.terminal.getTokenPriceRow.mockResolvedValue({ state: 'unavailable', status: 404 });
    await flushPromises();
    release({ state: 'ready', data: metadata({ description: 'stale' }) });
    await flushPromises();
    expect(api().profile.value?.description).toBe('A meme, and a memecoin');
  });

  it('says when the read for the shown token has finished, with a profile or without', async () => {
    let release!: (value: unknown) => void;
    mocks.terminal.getTokenMetadata.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const { api, unitRef } = host(SNEK);
    await flushPromises();
    expect(api().settled.value).toBe(false);
    release({ state: 'ready', data: metadata() });
    await flushPromises();
    expect(api().settled.value).toBe(true);

    // Another token: not settled again until ITS read has finished, even with nothing to show.
    let releaseNext!: (value: unknown) => void;
    mocks.terminal.getTokenMetadata.mockImplementationOnce(() => new Promise(resolve => { releaseNext = resolve; }));
    mocks.terminal.getTokenPriceRow.mockResolvedValue({ state: 'unavailable', status: 404 });
    unitRef.value = 'b'.repeat(56) + '01';
    await flushPromises();
    expect(api().settled.value).toBe(false);
    releaseNext({ state: 'unavailable', status: 404 });
    await flushPromises();
    expect(api().settled.value).toBe(true);
    expect(api().tabVisible.value).toBe(false);
  });

  it('is settled at once for a token nothing is read for, and for one read before in this page', async () => {
    const ada = host('lovelace');
    await flushPromises();
    expect(ada.api().settled.value).toBe(true);
    host(SNEK);
    await flushPromises();
    const again = host(SNEK);
    await flushPromises();
    expect(again.api().settled.value).toBe(true);
    expect(mocks.terminal.getTokenMetadata).toHaveBeenCalledTimes(1);
  });
});
