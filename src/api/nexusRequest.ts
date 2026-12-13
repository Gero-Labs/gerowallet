import type { AxiosRequestConfig } from 'axios';

/** The bearer token a refused request sent, so re-authentication never hands that one back. */
export function sentBearerToken(config: AxiosRequestConfig): string | undefined {
  const header: unknown = config.headers?.Authorization;
  return typeof header === 'string' && header.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined;
}
