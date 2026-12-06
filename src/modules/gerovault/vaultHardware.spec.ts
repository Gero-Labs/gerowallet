// Which hardware wallets may hold vault keys (GV-105 review): a reviewed list, a device listed only
// once signing works on it, so a vault no screen can sign for is never created or funded.
import { describe, expect, it } from 'vitest';
import { VAULT_KEY_HARDWARE_WALLET_TYPES, isVaultKeyHardware, mayAddVaultKey } from './vaultHardware';

describe('the vault-key hardware list', () => {
  it('lists the Ledger (GV-106), the Keystone (GV-108) and the Trezor (GV-107), whose vault signing is in, and no other device', () => {
    expect(VAULT_KEY_HARDWARE_WALLET_TYPES).toEqual(['Ledger', 'Keystone', 'Trezor']);
    expect(isVaultKeyHardware('Ledger')).toBe(true);
    expect(isVaultKeyHardware('Keystone')).toBe(true);
    expect(isVaultKeyHardware('Trezor')).toBe(true);
  });

  it('takes no new Keystone key until its flag is exactly on (after its device run, #1904)', () => {
    expect(mayAddVaultKey('Keystone', {})).toBe(false);
    expect(mayAddVaultKey('Keystone', { isVaultsKeystoneEnabled: 'true' })).toBe(false);
    expect(mayAddVaultKey('Keystone', { isVaultsKeystoneEnabled: true })).toBe(true);
    // Another device's flag opens nothing for the Keystone.
    expect(mayAddVaultKey('Keystone', { isVaultsLedgerEnabled: true })).toBe(false);
  });

  it('takes only listed hardware types, never a software type or junk', () => {
    expect(isVaultKeyHardware('Ledger', ['Ledger'])).toBe(true);
    expect(isVaultKeyHardware('Trezor', ['Ledger'])).toBe(false);
    expect(isVaultKeyHardware('Normal', ['Normal'])).toBe(false);
    expect(isVaultKeyHardware(undefined, ['Ledger'])).toBe(false);
    expect(isVaultKeyHardware(null, ['Ledger'])).toBe(false);
  });
});
