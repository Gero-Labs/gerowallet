import axios from 'axios';
import { installSignedResponses } from './signedResponses';
import { readMarket, type MarketReadResult } from './market-terminal-api';

// Token news: headlines from a token project's OWN channels (its blog or announcement feed, and
// its official X account), listed per token by Gero and fetched and cleaned by gero-backend. gero-backend's own route,
// not the Nexus proxy: base URL VITE_BACKEND_URL.
//
// Same availability contract as market-terminal-api.ts:
//   { state: 'ready', data }          the feed; `items: []` when the token has a feed with nothing in it
//   { state: 'unavailable', status }  404: no curated feed for THIS token (or the route is not
//                                     deployed yet); 403/405/501: the route is not served here
// Anything else (network, timeout, 400 for a malformed unit, 5xx) rejects with the axios error.
// The payload is still untrusted: useTokenNews validates every item before showing it.

/**
 * One headline as the backend sends it: a feed article, or a post from the project's official X
 * account (`source` "x.com", `author` "@username", `title` the post text with its URLs removed, up
 * to 280 characters). Every field is untrusted until checked.
 */
export interface TokenNewsItem {
  title: string;
  /** https URL of the article, or https://x.com/<username>/status/<postId> for a post. */
  url: string;
  /** The article's hostname; exactly "x.com" for a post. */
  source: string;
  /** ISO-8601 UTC. */
  publishedAt: string;
  /** X posts only: "@<username>". Ignored on any other source. */
  author?: string;
}

export interface TokenNewsFeed {
  unit: string;
  /** Newest first. */
  items: TokenNewsItem[];
  /** When gero-backend last read the feed, ISO-8601 UTC. */
  updatedAt: string;
}

/** The route's bounds for `limit`. */
export const TOKEN_NEWS_MAX_LIMIT = 10;

export const tokenNewsAxiosInstance = axios.create({
  baseURL: import.meta.env['VITE_BACKEND_URL'],
  timeout: 15000,
});
installSignedResponses(tokenNewsAxiosInstance, 'gero-backend');
const http = tokenNewsAxiosInstance;

export default {
  /** GET /api/token-news/{unit}?limit=N: a token's newest headlines (limit 1..10, default 5). */
  async getTokenNews(unit: string, limit?: number): Promise<MarketReadResult<TokenNewsFeed>> {
    const params = limit === undefined
      ? undefined
      : { limit: Math.min(TOKEN_NEWS_MAX_LIMIT, Math.max(1, Math.trunc(limit))) };
    return readMarket(() => http.get<TokenNewsFeed>(`/api/token-news/${encodeURIComponent(unit)}`, { params }));
  },
};
