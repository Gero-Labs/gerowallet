// Every screen that signs for a vault calls `requestVaultWitnessFile`: a Ledger wallet's signature
// is made on its device (GV-106) and no password goes to the worker; any other wallet's is the
// worker's, as before.
import { describe, expect, it, vi } from 'vitest';
import type { UnsignedTxBundle, VaultWitnessFile } from '@/modules/gerovault/contracts';

vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: null } }));
const deviceSigner = vi.hoisted(() => vi.fn());
vi.mock('@/modules/gerovault/trezor/trezorVaultSign', () => ({ signVaultBundleOnTrezor: deviceSigner }));

import { walletStore } from '@/stores/walletStore';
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

  it('never sends an unlisted Trezor to its device signer: the worker answers, and refuses it (GV-107)', async () => {
    (walletStore as { loggedWallet: unknown }).loggedWallet = { id: 4, type: 'Trezor' };
    try {
      const send = vi.fn(async () => ({ data: { success: false, error: 'not-supported' } }));
      await expect(requestVaultWitnessFile(input, send)).rejects.toMatchObject({ code: 'UNSUPPORTED_WALLET' });
      expect(send).toHaveBeenCalledTimes(1);
      expect(deviceSigner).not.toHaveBeenCalled();
    } finally {
      (walletStore as { loggedWallet: unknown }).loggedWallet = null;
    }
  });

  it('asks the worker for any other wallet', async () => {
    const send = vi.fn(async () => ({ data: { success: false, error: 'wrong-password' } }));
    await expect(requestVaultWitnessFile(input, send, () => null)).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
