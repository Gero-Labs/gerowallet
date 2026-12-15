/**
 * The axios client for Nexus's Cardano reads with the device token, shared by the vault chain
 * reader (pages) and the registration scan (pages and the background worker). Kept free of
 * page-only imports, so the worker can import it.
 */
import axios, { type AxiosAdapter, type AxiosError, type AxiosInstance, type AxiosRequestConfig } from 'axios';
import { sentBearerToken } from '@/api/nexusRequest';
import { getNexusAccessToken, reauthenticateNexus } from '@/services/nexusDevice.service';

/** The direct Nexus origin, as `midnightConfig.ts` and `nexusDevice.service.ts` read it. */
export const NEXUS_API_BASE: string = import.meta.env['VITE_NEXUS_API_URL'] || 'https://nexus.gerowallet.io';

export const NEXUS_READ_TIMEOUT_MS = 30_000;

/**
 * An axios client for Nexus's Cardano reads: the device token on every request, and on a 401 or a
 * 403 one fresh login and one retry (a cached token can predate a scope), as `MidnightApi` does.
 */
export function createNexusReadClient(options: { adapter?: AxiosAdapter } = {}): AxiosInstance {
  const client = axios.create({
    baseURL: NEXUS_API_BASE,
    timeout: NEXUS_READ_TIMEOUT_MS,
    headers: { Accept: 'application/json' },
    ...(options.adapter ? { adapter: options.adapter } : {}),
  });
  client.interceptors.request.use(async config => {
    config.headers.Authorization = `Bearer ${await getNexusAccessToken()}`;
    return config;
  });
  client.interceptors.response.use(undefined, async (error: AxiosError) => {
    const config = error.config as (AxiosRequestConfig & { _retried?: boolean }) | undefined;
    const status = error.response?.status;
    if ((status === 401 || status === 403) && config && !config._retried) {
      config._retried = true;
      // The request interceptor sets the header again, from the fresh token.
      try {
        await reauthenticateNexus(sentBearerToken(config));
      } catch {
        throw error;
      }
      return client.request(config);
    }
    throw error;
  });
  return client;
}
