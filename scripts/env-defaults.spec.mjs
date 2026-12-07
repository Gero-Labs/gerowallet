import { describe, expect, it } from 'vitest';
import { derivedEnv, envDefaults } from './env-defaults.mjs';

describe('ownership defaults', () => {
  it('applies the wallet defaults per build and respects explicit overrides', () => {
    const resolve = envDefaults().configResolved.handler;
    const standard = { env: {} };
    resolve(standard);
    expect(standard.env).toMatchObject({
      VITE_OWNERSHIP_ENABLED: 'true', VITE_OWNERSHIP_NATIVE: 'true', VITE_OWNERSHIP_PARALLEL: '0',
    });
    const browser = { env: { VITE_OWNERSHIP_NATIVE: 'false' } };
    resolve(browser);
    expect(browser.env).toMatchObject({ VITE_OWNERSHIP_ENABLED: 'true', VITE_OWNERSHIP_NATIVE: 'false' });
    const disabled = { env: { VITE_OWNERSHIP_ENABLED: '' } };
    resolve(disabled);
    expect(disabled.env.VITE_OWNERSHIP_ENABLED).toBe('');
  });
});

describe('derivedEnv', () => {
  it('derives Nexus from the backend and the flag service from Gero Sync', () => {
    expect(derivedEnv({ VITE_BACKEND_URL: 'https://api.gerowallet.io/', VITE_SYNC_WS_URL: 'wss://sync.gerowallet.io' })).toEqual({
      VITE_NEXUS_URL: 'https://api.gerowallet.io/api/nexus',
      VITE_FLAGS_BASE_URL: 'https://sync.gerowallet.io',
    });
  });

  it('maps ws to http for a local Gero Sync', () => {
    expect(derivedEnv({ VITE_SYNC_WS_URL: 'ws://localhost:8090' })).toEqual({ VITE_FLAGS_BASE_URL: 'http://localhost:8090' });
  });

  it('never overrides a value set explicitly', () => {
    expect(derivedEnv({
      VITE_BACKEND_URL: 'https://a', VITE_NEXUS_URL: 'https://nexus',
      VITE_SYNC_WS_URL: 'wss://s', VITE_FLAGS_BASE_URL: 'https://flags',
    })).toEqual({});
  });

  it('derives nothing from nothing', () => {
    expect(derivedEnv({})).toEqual({});
    expect(derivedEnv({ VITE_SYNC_WS_URL: 'https://not-a-socket' })).toEqual({});
  });
});
