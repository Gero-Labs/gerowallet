// The vault hardware flags (isVaultsLedgerEnabled, isVaultsTrezorEnabled, isVaultsKeystoneEnabled)
// gate only a NEW key going into a vault: Create, Join, Link this device. A flag switched off (a kill
// switch) must strand nobody: signing with a key a vault already holds, proposals, close-out,
// migration, a backup claim and a recovery import read none of it. This spec fails if one starts to.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { WalletType } from '@/models/types';

const flags = vi.hoisted(() => ({ ledger: false, reads: 0 }));
vi.mock('@/stores/featureFlagsStore', () => ({
  featureFlagsStore: {
    isVaultsMainnetEnabled: () => false,
    vaultHardwareFlags: () => { flags.reads++; return { isVaultsLedgerEnabled: flags.ledger, isVaultsTrezorEnabled: false, isVaultsKeystoneEnabled: false }; },
  },
}));

import { createEligibility, linkEligibility, vaultKeyEligibility } from './create/eligibility';
import { newVaultKeyOpenNow } from './release/releaseGate';
import { VAULT_HARDWARE_FLAGS, isVaultKeyHardware, mayAddVaultKey } from './vaultHardware';

const wallet = (type: string) => ({ id: 7, chain: 'Cardano', network: 'preprod', type, encryptionMethod: 'password' }) as never;

describe('a new vault key on a hardware wallet', () => {
  it('opens only on the build list AND its flag, exactly true', () => {
    expect(mayAddVaultKey('Ledger', { isVaultsLedgerEnabled: true }, ['Ledger'])).toBe(true);
    expect(mayAddVaultKey('Ledger', { isVaultsLedgerEnabled: true }, [])).toBe(false);
    expect(mayAddVaultKey('Ledger', {}, ['Ledger'])).toBe(false);
    for (const value of [false, 'true', 1, null, undefined]) {
      expect(mayAddVaultKey('Ledger', { isVaultsLedgerEnabled: value }, ['Ledger'])).toBe(false);
    }
    // Each device reads its own flag only.
    expect(mayAddVaultKey('Trezor', { isVaultsLedgerEnabled: true }, ['Ledger', 'Trezor'])).toBe(false);
    expect(mayAddVaultKey('Trezor', { isVaultsTrezorEnabled: true }, ['Ledger', 'Trezor'])).toBe(true);
    expect(Object.keys(VAULT_HARDWARE_FLAGS)).toEqual(['Ledger', 'Trezor', 'Keystone']);
  });

  it('never asks a software wallet for a flag', () => {
    for (const type of ['Normal', 'Google', undefined, null]) expect(mayAddVaultKey(type, {}, [])).toBe(true);
  });

  it('holds back Create, Join and Link this device with its own reason, never the wallet\'s keys', () => {
    const closed = () => false;
    const open = () => true;
    const normal = wallet(WalletType.Normal);
    expect(createEligibility(normal, open, closed)).toEqual({ ok: false, reason: 'DEVICE_NOT_OPEN' });
    expect(linkEligibility(normal, closed)).toEqual({ ok: false, reason: 'DEVICE_NOT_OPEN' });
    expect(createEligibility(normal, open, open)).toMatchObject({ ok: true });
    // The vault's own keys (the Ledger script check, recovery) are the wallet's whatever the flags say.
    expect(vaultKeyEligibility(normal)).toMatchObject({ ok: true });
  });

  it('reads the pages\' flag store when no gate is handed in', () => {
    flags.ledger = false;
    flags.reads = 0;
    expect(newVaultKeyOpenNow('Normal')).toBe(true);
    expect(newVaultKeyOpenNow('Ledger')).toBe(false);
    expect(flags.reads).toBeGreaterThan(0);
    // With the flag on, the answer is the build list's: open exactly when this build lists Ledger.
    flags.ledger = true;
    expect(newVaultKeyOpenNow('Ledger')).toBe(isVaultKeyHardware('Ledger'));
    flags.ledger = false;
  });
});

describe('the way out reads no vault hardware flag', () => {
  // Spending and signing (the Ledger signer included), proposals, staking, governance, close-out,
  // migration, payouts, the backup claim, recovery, and the services behind them.
  const ROOTS = [
    'src/modules/gerovault/spend',
    'src/modules/gerovault/closeout',
    'src/modules/gerovault/backup',
    'src/modules/gerovault/proposals',
    'src/modules/gerovault/staking',
    'src/modules/gerovault/governance',
    'src/modules/gerovault/payouts',
    'src/modules/gerovault/history',
    'src/modules/gerovault/recovery',
    // The Ledger signer and its device calls (GV-106).
    'src/modules/gerovault/ledger',
    'src/services/vaultProposals',
    'src/shared/gerovault',
  ];
  const EXTRA = [
    'src/modules/gerovault/detail/roleKeys.ts',
    'src/modules/gerovault/views/GerovaultSpend.vue',
    'src/modules/gerovault/views/GerovaultImportSignatures.vue',
    'src/chrome/gerovaultHandlers.ts',
    'src/shared/utils/vaultSignGuard.ts',
  ];
  const FORBIDDEN = /mayAddVaultKey|newVaultKeyOpen|VAULT_HARDWARE_FLAGS|vaultHardwareFlags|isVaults(?:Ledger|Trezor|Keystone)Enabled|linkEligibility|deviceClosed|DEVICE_NOT_OPEN/;
  let files: string[] = [];

  beforeAll(() => {
    const walk = (dir: string): string[] => readdirSync(dir).flatMap(name => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === '__fixtures__' ? [] : walk(path);
      return /\.(ts|vue)$/.test(name) && !/\.spec\.ts$/.test(name) ? [path] : [];
    });
    files = [...ROOTS.flatMap(walk), ...EXTRA];
  });

  it('in every file of the spend, sign, close-out, migrate, claim and recovery paths', () => {
    expect(files.length).toBeGreaterThan(60);
    const offenders = files.filter(file => FORBIDDEN.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
