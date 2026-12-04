// The committed list of hardware wallets that may hold a vault key (GV-107 review): a Ledger only,
// until the Trezor and Keystone device tests pass. Every reader holds an unlisted device back: Create
// and join (`canHoldVaultKeys`, `vaultKeyEligibility`), the sign screens (`signerSupport`), the
// worker's key material (`openVaultKey`) and the worker's device entry (`ledgerSignFlow.ts`).
import { describe, expect, it } from 'vitest';
import { Blockchain, Network, WalletType, type Wallet } from '@/models/types';
import { canHoldVaultKeys } from '@/modules/gerovault/create/ownAccountKeyFlow';
import { vaultKeyEligibility } from '@/modules/gerovault/create/eligibility';
import { beginLedgerVaultSign, createLedgerVaultAllowances, finishLedgerVaultSign, prepareLedgerVaultSign, type LedgerVaultSignDeps } from '@/modules/gerovault/spend/ledgerSignFlow';
import { signerSupport, signsVaultHere } from '@/modules/gerovault/spend/signer';
import { walletRoleKeysSource, type RoleKeysWallet } from '@/modules/gerovault/detail/roleKeys';
import { openVaultKey } from '@/services/vaultInvites/inviteKeys';
import { VAULT_KEY_HARDWARE_WALLET_TYPES, isVaultKeyHardware } from './vaultHardware';

const wallet = (type: Wallet['type']): Wallet => ({ id: 4, name: 'Device', chain: Blockchain.CARDANO, network: Network.PREPROD, type, publicKey: 'xpub' } as Wallet);

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

describe('the vault hardware list', () => {
  it('lists the Ledger only: Trezor and Keystone wait for their device tests', () => {
    expect(VAULT_KEY_HARDWARE_WALLET_TYPES).toEqual([WalletType.Ledger]);
    expect(isVaultKeyHardware(WalletType.Ledger)).toBe(true);
    expect(isVaultKeyHardware(WalletType.Trezor)).toBe(false);
    expect(isVaultKeyHardware(WalletType.Keystone)).toBe(false);
    // Never a software wallet, and nothing else.
    expect(isVaultKeyHardware(WalletType.Normal)).toBe(false);
    expect(isVaultKeyHardware('ledger')).toBe(false);
    expect(isVaultKeyHardware(undefined)).toBe(false);
  });

  it('holds an unlisted Trezor back from creating, joining and linking', () => {
    expect(canHoldVaultKeys(wallet(WalletType.Trezor))).toBe(false);
    expect(vaultKeyEligibility(wallet(WalletType.Trezor))).toEqual({ ok: false, reason: 'WALLET_NOT_SUPPORTED' });
    expect(canHoldVaultKeys(wallet(WalletType.Ledger))).toBe(true);
  });

  it('reads no role keys from an unlisted Trezor, and never asks the device', async () => {
    const trezor = async () => { throw new Error('the device must not be asked'); };
    const source = walletRoleKeysSource(() => ({ id: 4, type: WalletType.Trezor }) as RoleKeysWallet, { request: async () => { throw new Error('no'); }, passKey: async () => { throw new Error('no'); }, trezor });
    expect(await codeOf(source.roleKeys({ walletId: 4 }))).toBe('NOT_SUPPORTED');
  });

  it('tells an unlisted Trezor that vault signing is not available yet', () => {
    expect(signerSupport({ type: WalletType.Trezor })).toBe('hardware');
    expect(signsVaultHere(signerSupport({ type: WalletType.Trezor }))).toBe(false);
    expect(signerSupport({ type: WalletType.Ledger })).toBe('ledger');
  });

  it('opens no vault key for an unlisted Trezor in the worker, and grants it no signing allowance', async () => {
    const record = wallet(WalletType.Trezor);
    const auth = { trezor: { cardanoAccountKey: 'a'.repeat(128), multisigAccountKey: 'b'.repeat(128), attesterId: 'c'.repeat(32) } };
    expect(await codeOf(openVaultKey(4, auth, 0, {
      getWallets: async () => ({ 4: record }),
      sessionRootKey: () => undefined,
      decryptRootKey: () => { throw new Error('no root key'); },
      ledgerAttester: () => null,
    }))).toBe('not-supported');

    const deps: LedgerVaultSignDeps = {
      wallet: () => ({ ...record, accountIndex: 0 }) as never,
      getVault: async () => { throw new Error('never read for an unlisted device'); },
      acceptedVaults: async () => [],
      currentSlot: () => 0,
      allowances: createLedgerVaultAllowances(),
      walletType: WalletType.Trezor,
    };
    const ids = { walletId: 4, vaultId: 'ab'.repeat(32) };
    // Each of the three steps refuses on its own, so no refactor can open one of them alone.
    expect(await codeOf(prepareLedgerVaultSign({ ...ids, bundle: {} }, deps))).toBe('not-supported');
    expect(await codeOf(Promise.resolve().then(() => beginLedgerVaultSign({ ...ids, txId: 'cd'.repeat(32) }, deps)))).toBe('not-supported');
    expect(await codeOf(finishLedgerVaultSign({ ...ids, txId: 'cd'.repeat(32), witnesses: [] }, deps))).toBe('not-supported');
  });
});
