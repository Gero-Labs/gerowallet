// Which hardware wallets may hold vault keys (GV-105 review): a reviewed list, a device listed only
// once signing works on it, so a vault no screen can sign for is never created or funded.
import { describe, expect, it } from 'vitest';
import { VAULT_KEY_HARDWARE_WALLET_TYPES, isVaultKeyHardware } from './vaultHardware';

describe('the vault-key hardware list', () => {
  it('lists the Ledger (GV-106) and the Trezor (GV-107), and no other device yet', () => {
    expect(VAULT_KEY_HARDWARE_WALLET_TYPES).toEqual(['Ledger', 'Trezor']);
    expect(isVaultKeyHardware('Ledger')).toBe(true);
    expect(isVaultKeyHardware('Trezor')).toBe(true);
    expect(isVaultKeyHardware('Keystone')).toBe(false);
  });

  it('takes only listed hardware types, never a software type or junk', () => {
    expect(isVaultKeyHardware('Ledger', ['Ledger'])).toBe(true);
    expect(isVaultKeyHardware('Trezor', ['Ledger'])).toBe(false);
    expect(isVaultKeyHardware('Normal', ['Normal'])).toBe(false);
    expect(isVaultKeyHardware(undefined, ['Ledger'])).toBe(false);
    expect(isVaultKeyHardware(null, ['Ledger'])).toBe(false);
  });
});
