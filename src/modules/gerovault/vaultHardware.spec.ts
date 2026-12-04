// The reviewed list of hardware wallets that may hold vault keys: a device is listed only after its
// preprod run passed. The Keystone (GV-108, #1904) and Trezor (GV-107) are not listed yet.
import { describe, expect, it } from 'vitest';
import { WalletType } from '@/models/types';
import { VAULT_KEY_HARDWARE_WALLET_TYPES, isVaultKeyHardware } from './vaultHardware';

describe('hardware wallets that hold vault keys', () => {
  it('lists the Ledger only', () => {
    expect(VAULT_KEY_HARDWARE_WALLET_TYPES).toEqual([WalletType.Ledger]);
    expect(isVaultKeyHardware(WalletType.Ledger)).toBe(true);
    expect(isVaultKeyHardware(WalletType.Keystone)).toBe(false);
    expect(isVaultKeyHardware(WalletType.Trezor)).toBe(false);
  });

  it('is never true for a software type or a stray value, whatever the list says', () => {
    const everything = [WalletType.Ledger, WalletType.Keystone, WalletType.Trezor, WalletType.Normal, WalletType.Google, 'x'];
    expect(isVaultKeyHardware(WalletType.Keystone, everything)).toBe(true);
    for (const type of [WalletType.Normal, WalletType.Google, WalletType.Watch, 'x', '', null, undefined]) {
      expect(isVaultKeyHardware(type, everything)).toBe(false);
    }
  });
});
