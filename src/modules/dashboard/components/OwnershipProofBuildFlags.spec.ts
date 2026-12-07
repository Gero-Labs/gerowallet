import { afterEach, describe, expect, it, vi } from 'vitest';

describe('ownership proof release settings', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    [undefined, undefined, false, false],
    [undefined, 'true', false, false],
    ['false', 'true', false, false],
    ['1', 'true', false, false],
    ['true', undefined, true, false],
    ['true', 'false', true, false],
    ['true', '1', true, false],
    ['true', 'true', true, true],
  ] as const)('applies wallet=%s and native=%s', async (wallet, native, enabled, allowNative) => {
    vi.stubEnv('VITE_OWNERSHIP_ENABLED', wallet);
    vi.stubEnv('VITE_OWNERSHIP_NATIVE', native);
    const flags = await import('@/chains/cardano/ownership/buildFlags');
    expect(flags.OWNERSHIP_ENABLED).toBe(enabled);
    expect(flags.NATIVE_OWNERSHIP_ENABLED).toBe(allowNative);
  });
});
