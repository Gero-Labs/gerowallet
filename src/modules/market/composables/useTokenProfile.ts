import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import terminalApi, { type MarketReadResult, type TokenMetadataProfile } from '@/api/market-terminal-api';
import type { TokenPriceResponse } from '@/api/market-api';
import { walletStore } from '@/stores/walletStore';
import { Blockchain } from '@/models/types';

// The token drawer's About tab: what the market engine knows about a token beyond its price.
//
// TRUST. Everything textual here is written by the token's issuer, never by Gero:
//   description, url      Cardano token registry (CIP-26): whoever holds the policy key submits it;
//                         the registry checks the signature and the format, not the words or links.
//   project, categories,  Minswap token list (minswap-tokens): proposed by the issuer, merged by
//   socialLinks           Minswap after review. Not Gero's curation either.
//   label                 Gero's own curated category (cardano-market-data token_metadata.label).
// So no link here is checked by Gero. Every link must pass safeProfileLink() (https only, no
// credentials or port, an ASCII hostname that is shown next to it), and is shown under a caution
// line. A token that is not verified (no registry entry with a ticker, or a launchpad graduate)
// gets none of the issuer-written fields at all: no description, project, categories or links.
// Nothing here is ever logged: neither the metadata nor a URL.

/** Kind of link: decides the label shown and, for the social kinds, the hosts it may point at. */
export type ProfileLinkKind = 'website' | 'x' | 'discord' | 'telegram' | 'coinGecko' | 'coinMarketCap';

/** Where a field came from, for the source line. */
export type ProfileSource = 'registry' | 'tokenList';

export interface ProfileLink {
  kind: ProfileLinkKind;
  /** Normalized href, checked by safeProfileLink: safe to bind. */
  href: string;
  /** The real ASCII hostname (punycode for an internationalized name): shown beside the label. */
  host: string;
  source: ProfileSource;
}

export interface TokenProfile {
  /** Gero's curated category, e.g. 'Meme', 'DeFi', 'Stable'. */
  label: string | null;
  /** Minswap token list categories, the label left out. */
  categories: string[];
  /** Project name from the Minswap token list. */
  project: string | null;
  /** Plain text, cleaned by cleanProfileText; render with text interpolation only. */
  description: string | null;
  links: ProfileLink[];
  /** The Minswap token list marks the token verified. */
  tokenListVerified: boolean;
  /** Display units. */
  totalSupply: number | null;
  circulatingSupply: number | null;
  /** Fully diluted value, USD. */
  fdvUsd: number | null;
  holders: number | null;
  /** When Gero's market data first saw a pool of the token, epoch ms. Not a listing date. */
  trackedSince: number | null;
}

/** The longest description kept, even when expanded. */
export const DESCRIPTION_MAX_CHARS = 2000;
/** Above this a description is collapsed behind "Show more". */
export const DESCRIPTION_PREVIEW_CHARS = 280;
const SHORT_TEXT_MAX_CHARS = 48;
const MAX_CATEGORIES = 5;
const MAX_URL_CHARS = 2048;

/** Hosts each social kind may point at: the domain itself or a subdomain of it. */
const KIND_HOSTS: Partial<Record<ProfileLinkKind, readonly string[]>> = {
  x: ['x.com', 'twitter.com'],
  discord: ['discord.gg', 'discord.com'],
  telegram: ['t.me', 'telegram.me'],
  coinGecko: ['coingecko.com'],
  coinMarketCap: ['coinmarketcap.com'],
};

/** Dotted DNS name of ASCII labels whose last label starts with a letter (so never an IPv4 address). */
const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * A link from token metadata, or null when it must not be shown. Accepts only a well-formed
 * https: URL with no user name or password, no explicit port, no whitespace, control characters or
 * backslashes, and a dotted DNS hostname (an IP address or a one-label name is refused). The URL
 * parser turns an internationalized hostname into its ASCII (punycode) form, and that form is what
 * is returned as `host`, so a look-alike name shows as the xn-- name it really is. A social kind
 * must point at that service's own domain.
 */
export function safeProfileLink(raw: unknown, kind: ProfileLinkKind): Omit<ProfileLink, 'source'> | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  // eslint-disable-next-line no-control-regex
  if (!value || value.length > MAX_URL_CHARS || /[\s\u0000-\u001f\u007f-\u009f\\]/.test(value)) return null;
  if (!/^https:\/\//i.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (!HOSTNAME.test(host)) return null;
  const allowed = KIND_HOSTS[kind];
  if (allowed && !allowed.some(domain => hostMatches(host, domain))) return null;
  return { kind, href: url.href, host };
}

/**
 * Issuer-written text made safe to show as PLAIN text: control characters, bidirectional overrides
 * and zero-width characters removed (they can reorder or hide what is read), runs of blank lines
 * collapsed, cut to `max` characters. Null when nothing is left. `singleLine` also folds newlines.
 */
export function cleanProfileText(raw: unknown, max: number, singleLine = false): string | null {
  if (typeof raw !== 'string') return null;
  let text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/[؜​-‏‪-‮⁠-⁩﻿]/g, '');
  text = singleLine ? text.replace(/\s+/g, ' ') : text.replace(/[ ]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n');
  text = text.trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** The first `max` characters of a description, cut at a word boundary where one is near. */
export function descriptionPreview(text: string, max = DESCRIPTION_PREVIEW_CHARS): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function positive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** The engine's zone-less UTC date-time as epoch ms; null when malformed or not in the past. */
export function parseEngineTime(raw: unknown, nowMs: number): number | null {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?$/.test(raw)) return null;
  const ms = Date.parse(`${raw.slice(0, 23)}Z`);
  // Cardano's first native tokens are from 2021; anything earlier or in the future is not a real date.
  return Number.isFinite(ms) && ms >= Date.UTC(2021, 0, 1) && ms <= nowMs ? ms : null;
}

const SOCIAL_KINDS: ReadonlyArray<readonly [keyof NonNullable<TokenMetadataProfile['socialLinks']>, ProfileLinkKind]> = [
  ['website', 'website'],
  ['twitter', 'x'],
  ['discord', 'discord'],
  ['telegram', 'telegram'],
  ['coinGecko', 'coinGecko'],
  ['coinMarketCap', 'coinMarketCap'],
];

function sameTarget(a: string, b: string): boolean {
  return a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
}

function profileLinks(meta: TokenMetadataProfile | null): ProfileLink[] {
  if (!meta) return [];
  const links: ProfileLink[] = [];
  const add = (raw: unknown, kind: ProfileLinkKind, source: ProfileSource) => {
    const link = safeProfileLink(raw, kind);
    if (link && !links.some(known => sameTarget(known.href, link.href))) links.push({ ...link, source });
  };
  add(meta.url, 'website', 'registry');
  const social = meta.socialLinks && typeof meta.socialLinks === 'object' ? meta.socialLinks : {};
  for (const [key, kind] of SOCIAL_KINDS) add(social[key], kind, 'tokenList');
  return links;
}

function profileCategories(raw: unknown, label: string | null): string[] {
  if (typeof raw !== 'string') return [];
  const seen = new Set(label ? [label.toLowerCase()] : []);
  const categories: string[] = [];
  for (const part of raw.split(',')) {
    const name = cleanProfileText(part, SHORT_TEXT_MAX_CHARS, true);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    categories.push(name);
    if (categories.length === MAX_CATEGORIES) break;
  }
  return categories;
}

/** Profile from the metadata and price-row answers (either may be missing). */
export function buildTokenProfile(
  meta: TokenMetadataProfile | null,
  price: TokenPriceResponse | null,
  nowMs: number,
): TokenProfile {
  const label = cleanProfileText(price?.label, SHORT_TEXT_MAX_CHARS, true);
  return {
    label,
    categories: profileCategories(meta?.categories, label),
    project: cleanProfileText(meta?.project, SHORT_TEXT_MAX_CHARS * 2, true),
    description: cleanProfileText(meta?.description, DESCRIPTION_MAX_CHARS),
    links: profileLinks(meta),
    tokenListVerified: meta?.verified === true,
    totalSupply: positive(price?.totalSupply),
    circulatingSupply: positive(price?.circulatingSupply),
    fdvUsd: positive(price?.fdv),
    holders: positive(price?.holders),
    trackedSince: parseEngineTime(price?.firstSeen, nowMs),
  };
}

/** Whether a profile carries issuer-written fields (withheld from an unverified token). */
export function hasIssuerContent(profile: TokenProfile): boolean {
  return !!profile.description || !!profile.project || profile.categories.length > 0 || profile.links.length > 0;
}

/**
 * The profile as shown for a token of this verification status: an unverified token keeps only
 * Gero's own label and the engine's figures.
 */
export function visibleProfile(profile: TokenProfile, tokenVerified: boolean): TokenProfile {
  if (tokenVerified) return profile;
  return { ...profile, description: null, project: null, categories: [], links: [], tokenListVerified: false };
}

/** Whether a (visible) profile has anything to show: the tab hides otherwise. */
export function profileHasContent(profile: TokenProfile | null): boolean {
  if (!profile) return false;
  return hasIssuerContent(profile) || !!profile.label || profile.totalSupply !== null
    || profile.circulatingSupply !== null || profile.fdvUsd !== null || profile.holders !== null
    || profile.trackedSince !== null;
}

/** A Cardano native-token unit: 56 hex policy id plus up to 32 bytes of asset name. */
export function isTokenUnit(unit: string): boolean {
  return /^[0-9a-f]{56}(?:[0-9a-f]{2}){0,32}$/i.test(unit);
}

// Routes that answered "not served here" (403/405/501) are not asked again in this page (the
// market-terminal-api contract). A 404 is about one token only: the engine has nothing for it.
const routeOff = { metadata: false, price: false };
const cache = new Map<string, TokenProfile>();
const CACHE_MAX = 50;

/** Tests only. */
export function resetTokenProfileState(): void {
  routeOff.metadata = false;
  routeOff.price = false;
  cache.clear();
}

async function readRoute<T>(route: keyof typeof routeOff, read: () => Promise<MarketReadResult<T>>): Promise<T | null> {
  if (routeOff[route]) return null;
  try {
    const result = await read();
    if (result.state === 'ready') return result.data && typeof result.data === 'object' ? result.data : null;
    if (result.status !== 404) routeOff[route] = true;
    return null;
  } catch {
    // A real failure (network, 5xx): no profile this time, quietly. Nothing is logged, so no
    // metadata or URL ends up in a console.
    return null;
  }
}

/**
 * The About tab's data for one token: `profile` is what may be shown for the token's verification
 * status, `withheld` says issuer-written fields were left out because the token is not verified.
 * Fetched only for a Cardano token unit on a Cardano wallet.
 */
export function useTokenProfile(unit: Ref<string>, tokenVerified: Ref<boolean>) {
  const raw = ref<TokenProfile | null>(null);
  const loading = ref(false);
  // The unit whose profile is known, whatever the answer was: `settled` compares it with the unit
  // shown, so it is never true for a token that is still being read.
  const settledFor = ref<string | null>(null);
  let generation = 0;

  async function load() {
    const gen = ++generation;
    raw.value = null;
    const asset = unit.value;
    if (!isTokenUnit(asset) || walletStore.loggedWallet?.chain !== Blockchain.CARDANO) {
      loading.value = false;
      settledFor.value = asset;
      return;
    }
    const cached = cache.get(asset);
    if (cached) {
      raw.value = cached;
      loading.value = false;
      settledFor.value = asset;
      return;
    }
    loading.value = true;
    const [meta, price] = await Promise.all([
      readRoute('metadata', () => terminalApi.getTokenMetadata(asset)),
      readRoute('price', () => terminalApi.getTokenPriceRow(asset)),
    ]);
    if (gen !== generation) return;
    loading.value = false;
    settledFor.value = asset;
    if (!meta && !price) return;
    const profile = buildTokenProfile(meta, price, Date.now());
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(asset, profile);
    raw.value = profile;
  }

  const profile = computed(() => (raw.value ? visibleProfile(raw.value, tokenVerified.value) : null));
  const withheld = computed(() => !!raw.value && !tokenVerified.value && hasIssuerContent(raw.value));
  const tabVisible = computed(() => profileHasContent(profile.value));
  /** The read for the token now shown has finished (with a profile or without). */
  const settled = computed(() => settledFor.value === unit.value);

  watch(unit, () => { void load(); });
  onMounted(() => { void load(); });
  onBeforeUnmount(() => { generation++; });

  return { profile, withheld, tabVisible, loading, settled };
}
