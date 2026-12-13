import { describe, it, expect, vi, beforeEach } from 'vitest';

const read = vi.fn();
vi.mock('@/shared/utils/featureFlagMirror', () => ({ readFeatureFlagMirror: () => read() }));

import { DAPP_BROWSER_PROVING_FLAG, dappBrowserProvingOffered } from './midnightProvingFlags';

describe('dappBrowserProvingOffered', () => {
  beforeEach(() => read.mockReset());

  it('names the flag', () => {
    expect(DAPP_BROWSER_PROVING_FLAG).toBe('isMidnightDappBrowserProvingEnabled');
  });

  it('is on only for an exact true in the mirror', async () => {
    read.mockResolvedValue({ isMidnightDappBrowserProvingEnabled: true });
    expect(await dappBrowserProvingOffered()).toBe(true);
    for (const v of [false, 'true', 1, undefined]) {
      read.mockResolvedValue({ isMidnightDappBrowserProvingEnabled: v });
      expect(await dappBrowserProvingOffered()).toBe(false);
    }
    read.mockResolvedValue({});
    expect(await dappBrowserProvingOffered()).toBe(false);
  });
});
