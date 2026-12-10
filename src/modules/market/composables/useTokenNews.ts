import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import tokenNewsApi, { type TokenNewsFeed, type TokenNewsItem } from '@/api/token-news-api';
import { walletStore } from '@/stores/walletStore';
import { Blockchain, Network } from '@/models/types';
import { cleanProfileText, isTokenUnit, safeProfileLink } from './useTokenProfile';

// The About tab's News section: headlines from a token project's OWN channels. Which feeds are
// read is Gero's choice (curated per token in gero-backend), so the section shows for verified and
// unverified tokens alike; what the headlines SAY is the project's, never written or checked by
// Gero. gero-backend fetches and cleans the feeds, and the wallet still treats every item as
// untrusted: a title is plain text cleaned like a description, a link must pass safeProfileLink AND
// point at the hostname the item names as its source, and anything failing a check is dropped
// silently. Nothing here is ever logged: neither a title nor a URL.

export interface TokenNewsEntry {
  /** Plain text, cleaned by cleanProfileText; render with text interpolation only. */
  title: string;
  /** Normalized https href, checked by safeProfileLink: safe to bind. */
  href: string;
  /** The real ASCII hostname, equal to the item's `source`: shown beside the title. */
  host: string;
  /** Epoch ms; null when the date is malformed or in the future (the headline still shows). */
  publishedAt: number | null;
}

/** Headlines shown, and asked for. */
export const NEWS_MAX_ITEMS = 5;
/** The longest title kept. */
export const NEWS_TITLE_MAX_CHARS = 160;
/** A date at most this far ahead of the device clock is read as now (clock skew), anything later is dropped. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;
/** A read feed is reused for this long in this page. */
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 50;

/** ISO-8601 UTC date-time ('Z' or a zero offset): epoch ms; null when malformed or in the future. */
export function parseNewsTime(raw: unknown, nowMs: number): number | null {
  if (typeof raw !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)(\.\d{1,9})?(?:Z|[+-]00:?00)$/i.exec(raw.trim());
  if (!match) return null;
  const ms = Date.parse(`${match[1]}${(match[2] ?? '').slice(0, 4)}Z`);
  if (!Number.isFinite(ms) || ms > nowMs + CLOCK_SKEW_MS) return null;
  return Math.min(ms, nowMs);
}

/** One backend item as shown, or null when any check fails. */
export function validNewsItem(raw: unknown, nowMs: number): TokenNewsEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Partial<Record<keyof TokenNewsItem, unknown>>;
  const title = cleanProfileText(item.title, NEWS_TITLE_MAX_CHARS, true);
  if (!title) return null;
  const link = safeProfileLink(item.url, 'website');
  if (!link) return null;
  const source = typeof item.source === 'string' ? item.source.trim().toLowerCase() : '';
  if (!source || link.host !== source) return null;
  return { title, href: link.href, host: link.host, publishedAt: parseNewsTime(item.publishedAt, nowMs) };
}

/** The shown headlines of a feed answer, newest first as sent, at most NEWS_MAX_ITEMS. */
export function validNewsItems(feed: TokenNewsFeed | null | undefined, nowMs: number): TokenNewsEntry[] {
  const items: unknown = feed && typeof feed === 'object' ? feed.items : null;
  if (!Array.isArray(items)) return [];
  const out: TokenNewsEntry[] = [];
  for (const raw of items) {
    const entry = validNewsItem(raw, nowMs);
    if (!entry || out.some(known => known.href === entry.href)) continue;
    out.push(entry);
    if (out.length === NEWS_MAX_ITEMS) break;
  }
  return out;
}

// A route that answered "not served here" (403/405/501) is not asked again in this page, as in
// useTokenProfile. A 404 is about one token only: no curated feed for it (or not deployed yet).
let routeOff = false;
const cache = new Map<string, { at: number; items: TokenNewsEntry[] }>();

/** Tests only. */
export function resetTokenNewsState(): void {
  routeOff = false;
  cache.clear();
}

async function readNews(unit: string): Promise<TokenNewsEntry[] | null> {
  if (routeOff) return null;
  try {
    const result = await tokenNewsApi.getTokenNews(unit, NEWS_MAX_ITEMS);
    if (result.state === 'ready') return validNewsItems(result.data, Date.now());
    if (result.status !== 404) routeOff = true;
    return null;
  } catch {
    // A real failure (network, 400, 5xx): no news this time, quietly, and nothing logged.
    return null;
  }
}

/** Whether news may be asked for: a Cardano token unit on a Cardano MAINNET wallet. */
function newsAllowed(unit: string): boolean {
  const wallet = walletStore.loggedWallet;
  return isTokenUnit(unit) && wallet?.chain === Blockchain.CARDANO && wallet?.network === Network.MAINNET;
}

/**
 * The About tab's headlines for one token. `items` stays empty until the request resolves ready
 * with at least one valid headline, so neither the section nor the tab flickers in on a miss.
 */
export function useTokenNews(unit: Ref<string>) {
  const items = ref<TokenNewsEntry[]>([]);
  let generation = 0;

  async function load() {
    const gen = ++generation;
    items.value = [];
    const asset = unit.value;
    if (!newsAllowed(asset)) return;
    const cached = cache.get(asset);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      items.value = cached.items;
      return;
    }
    const read = await readNews(asset);
    if (gen !== generation || !read) return;
    cache.delete(asset);
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(asset, { at: Date.now(), items: read });
    items.value = read;
  }

  const hasNews = computed(() => items.value.length > 0);

  watch(unit, () => { void load(); });
  onMounted(() => { void load(); });
  onBeforeUnmount(() => { generation++; });

  return { items, hasNews };
}
