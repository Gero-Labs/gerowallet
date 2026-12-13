import { afterEach, describe, expect, it, vi } from 'vitest';

describe('ownership proof release settings', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    [undefined, undefined, false],
    [undefined, 'true', false],
    ['false', 'true', false],
    ['1', 'true', false],
    ['true', undefined, true],
    ['true', 'false', true],
    ['true', '1', true],
    ['true', 'true', true],
  ] as const)('applies wallet=%s and ignores retired native=%s', async (wallet, native, enabled) => {
    vi.stubEnv('VITE_OWNERSHIP_ENABLED', wallet);
    vi.stubEnv('VITE_OWNERSHIP_NATIVE', native);
    const flags = await import('@/chains/cardano/ownership/buildFlags');
    expect(flags.OWNERSHIP_ENABLED).toBe(enabled);
    expect(flags).not.toHaveProperty('NATIVE_OWNERSHIP_ENABLED');
  });
});
