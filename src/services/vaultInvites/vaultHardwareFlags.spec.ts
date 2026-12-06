// The worker reads the vault hardware flags from the private-store mirror, never chrome.storage,
// and a software wallet reads nothing at all.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mirror = vi.hoisted(() => ({ value: {} as Record<string, unknown>, reads: 0 }));
vi.mock('@/shared/utils/featureFlagMirror', () => ({
  readFeatureFlagMirror: vi.fn(async () => { mirror.reads++; return mirror.value; }),
}));
vi.mock('@/modules/gerovault/vaultHardware', async importOriginal => {
  const actual = await importOriginal<typeof import('@/modules/gerovault/vaultHardware')>();
  // Ledger's and Trezor's code in the build, so each is refused by its own flag.
  return { ...actual, mayAddVaultKey: (type: string | null | undefined, flags: Record<string, unknown>, allowed: readonly string[] = ['Ledger', 'Trezor']) => actual.mayAddVaultKey(type, flags, allowed) };
});

import { newVaultKeyOpenInWorker } from './vaultHardwareFlags';

describe('the vault hardware flags in the worker', () => {
  beforeEach(() => {
    mirror.value = {};
    mirror.reads = 0;
  });

  it('opens a hardware wallet only when the mirror says true, exactly', async () => {
    expect(await newVaultKeyOpenInWorker('Ledger')).toBe(false);
    mirror.value = { isVaultsLedgerEnabled: 'true' };
    expect(await newVaultKeyOpenInWorker('Ledger')).toBe(false);
    mirror.value = { isVaultsLedgerEnabled: true };
    expect(await newVaultKeyOpenInWorker('Ledger')).toBe(true);
    // Trezor is in the build too: Ledger's flag opens nothing for it.
    expect(await newVaultKeyOpenInWorker('Trezor')).toBe(false);
  });

  it('reads nothing for a software wallet', async () => {
    expect(await newVaultKeyOpenInWorker('Normal')).toBe(true);
    expect(mirror.reads).toBe(0);
  });
});
