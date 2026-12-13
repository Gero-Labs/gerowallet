// Every screen that signs for a vault calls `requestVaultWitnessFile`: a Ledger (GV-106) or
// Keystone (GV-108) wallet's signature is made on its device and no password goes to the worker;
// any other wallet's is the worker's, as before.
import { describe, expect, it, vi } from 'vitest';
import type { UnsignedTxBundle, VaultWitnessFile } from '@/modules/gerovault/contracts';

vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
const hoisted = vi.hoisted(() => ({ store: { loggedWallet: null as unknown } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: hoisted.store }));
const keystoneSign = vi.hoisted(() => vi.fn());
vi.mock('@/modules/gerovault/keystone/keystoneVaultSign', () => ({ signVaultBundleOnKeystone: keystoneSign }));
const deviceSigner = vi.hoisted(() => vi.fn());
vi.mock('@/modules/gerovault/trezor/trezorVaultSign', () => ({ signVaultBundleOnTrezor: deviceSigner }));
vi.mock('@/modules/gerovault/vaultHardware', async original =>
  (await import('@/modules/gerovault/__fixtures__/vaultHardwareList')).listedVaultHardware(original));

import { walletStore } from '@/stores/walletStore';
import { vaultHardwareList } from '@/modules/gerovault/__fixtures__/vaultHardwareList';
import { requestVaultWitnessFile } from './signClient';

const bundle = { txId: 'ab'.repeat(32) } as UnsignedTxBundle;
const input = { walletId: 4, vaultId: 'cd'.repeat(32), bundle, password: 'secret' };

describe('requestVaultWitnessFile', () => {
  it('signs on the Ledger for a Ledger wallet, and sends the worker nothing', async () => {
    const file = { txId: bundle.txId } as VaultWitnessFile;
    const ledger = vi.fn(() => Promise.resolve(file));
    const send = vi.fn();
    expect(await requestVaultWitnessFile(input, send, ledger)).toBe(file);
    expect(ledger).toHaveBeenCalledWith({ walletId: 4, vaultId: input.vaultId, bundle });
    expect(send).not.toHaveBeenCalled();
  });

  it('routes a logged Keystone wallet to its device with the record fingerprint, never to the worker', async () => {
    const file = { txId: bundle.txId } as VaultWitnessFile;
    keystoneSign.mockResolvedValue(file);
    hoisted.store.loggedWallet = { id: 4, type: 'Keystone', publicKey: 'xpub', xfp: 'a1b2c3d4' };
    const send = vi.fn();
    expect(await requestVaultWitnessFile(input, send)).toBe(file);
    expect(keystoneSign).toHaveBeenCalledWith({ walletId: 4, vaultId: input.vaultId, bundle, wallet: { xfp: 'a1b2c3d4' } });
    expect(send).not.toHaveBeenCalled();
    // Another wallet than the one asked for: the worker answers, as for any wallet.
    hoisted.store.loggedWallet = { id: 5, type: 'Keystone', xfp: 'a1b2c3d4' };
    await expect(requestVaultWitnessFile(input, vi.fn(async () => ({ data: { success: false, error: 'not-found' } })))).rejects.toBeTruthy();
    expect(keystoneSign).toHaveBeenCalledTimes(1);
    hoisted.store.loggedWallet = null;
  });

  it('signs on the Trezor for a Trezor wallet, and sends the worker nothing (GV-107)', async () => {
    (walletStore as { loggedWallet: unknown }).loggedWallet = { id: 4, type: 'Trezor' };
    try {
      const file = { txId: bundle.txId } as VaultWitnessFile;
      deviceSigner.mockResolvedValueOnce(file);
      const send = vi.fn();
      expect(await requestVaultWitnessFile(input, send)).toBe(file);
      expect(deviceSigner).toHaveBeenCalledWith({ walletId: 4, vaultId: input.vaultId, bundle });
      expect(send).not.toHaveBeenCalled();
    } finally {
      (walletStore as { loggedWallet: unknown }).loggedWallet = null;
      deviceSigner.mockReset();
    }
  });

  it('never sends an unlisted device to its device signer: the worker answers, and refuses it', async () => {
    (walletStore as { loggedWallet: unknown }).loggedWallet = { id: 4, type: 'Trezor' };
    vaultHardwareList.types = ['Ledger'];
    try {
      const send = vi.fn(async () => ({ data: { success: false, error: 'not-supported' } }));
      await expect(requestVaultWitnessFile(input, send)).rejects.toMatchObject({ code: 'UNSUPPORTED_WALLET' });
      expect(send).toHaveBeenCalledTimes(1);
      expect(deviceSigner).not.toHaveBeenCalled();
    } finally {
      (walletStore as { loggedWallet: unknown }).loggedWallet = null;
      vaultHardwareList.types = null;
    }
  });

  it('asks the worker for any other wallet', async () => {
    const send = vi.fn(async () => ({ data: { success: false, error: 'wrong-password' } }));
    await expect(requestVaultWitnessFile(input, send, () => null)).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
