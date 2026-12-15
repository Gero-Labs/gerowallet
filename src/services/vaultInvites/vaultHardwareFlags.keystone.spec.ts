// The Keystone in the worker, with the shipped device list (not mocked): its code is in the build,
// so a new Keystone vault key waits on its own flag, exactly true, from the private-store mirror.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mirror = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('@/shared/utils/featureFlagMirror', () => ({
  readFeatureFlagMirror: vi.fn(async () => mirror.value),
}));

import { VAULT_KEY_HARDWARE_WALLET_TYPES } from '@/modules/gerovault/vaultHardware';
import { newVaultKeyOpenInWorker } from './vaultHardwareFlags';

describe('a new Keystone vault key in the worker (GV-108, until #1904 passes)', () => {
  beforeEach(() => {
    mirror.value = {};
  });

  it('is closed until isVaultsKeystoneEnabled is exactly true', async () => {
    expect(VAULT_KEY_HARDWARE_WALLET_TYPES).toContain('Keystone');
    expect(await newVaultKeyOpenInWorker('Keystone')).toBe(false);
    mirror.value = { isVaultsKeystoneEnabled: 'true' };
    expect(await newVaultKeyOpenInWorker('Keystone')).toBe(false);
    mirror.value = { isVaultsKeystoneEnabled: true };
    expect(await newVaultKeyOpenInWorker('Keystone')).toBe(true);
  });

  it('opens nothing for the Keystone with another device\'s flag', async () => {
    mirror.value = { isVaultsLedgerEnabled: true, isVaultsTrezorEnabled: true };
    expect(await newVaultKeyOpenInWorker('Keystone')).toBe(false);
  });
});
