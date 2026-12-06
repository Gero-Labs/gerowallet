// An unlisted Trezor (GV-107 review), against the committed list in `vaultHardware.ts`: Trezor stays
// off it until its device run (issue 1902) passes. Every reader holds it back: Create, join and link
// (`canHoldVaultKeys`, `vaultKeyEligibility`), recovery's role keys, the sign screens
// (`signerSupport`), the worker's key material (`openVaultKey`) and the worker's three signing steps.
import { describe, expect, it } from 'vitest';
import { Blockchain, Network, WalletType, type Wallet } from '@/models/types';
import { canHoldVaultKeys } from '@/modules/gerovault/create/ownAccountKeyFlow';
import { createEligibility, linkEligibility, vaultKeyEligibility } from '@/modules/gerovault/create/eligibility';
import { beginLedgerVaultSign, createLedgerVaultAllowances, finishLedgerVaultSign, prepareLedgerVaultSign, type LedgerVaultSignDeps } from '@/modules/gerovault/spend/ledgerSignFlow';
import { signerSupport, signsVaultHere } from '@/modules/gerovault/spend/signer';
import { walletRoleKeysSource, type RoleKeysWallet } from '@/modules/gerovault/detail/roleKeys';
import { openVaultKey } from '@/services/vaultInvites/inviteKeys';
import { VAULT_HARDWARE_FLAGS, isVaultKeyHardware, mayAddVaultKey } from '@/modules/gerovault/vaultHardware';

const wallet = (type: Wallet['type']): Wallet => ({ id: 4, name: 'Device', chain: Blockchain.CARDANO, network: Network.PREPROD, type, publicKey: 'xpub' } as Wallet);

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

describe('an unlisted Trezor', () => {
  it('is not on the committed list', () => {
    expect(isVaultKeyHardware(WalletType.Trezor)).toBe(false);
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

describe('the Trezor flag (isVaultsTrezorEnabled), the second gate on a NEW vault key', () => {
  const on = { [VAULT_HARDWARE_FLAGS.Trezor]: true };
  const listed = ['Ledger', 'Trezor'];

  it('never opens an unlisted Trezor, whatever the flag says', () => {
    expect(VAULT_HARDWARE_FLAGS.Trezor).toBe('isVaultsTrezorEnabled');
    expect(mayAddVaultKey(WalletType.Trezor, on)).toBe(false);
    // Create, join and link stop at the list before the flag is asked.
    const open = () => true;
    expect(linkEligibility(wallet(WalletType.Trezor), open)).toEqual({ ok: false, reason: 'WALLET_NOT_SUPPORTED' });
    expect(createEligibility(wallet(WalletType.Trezor), open, open)).toEqual({ ok: false, reason: 'WALLET_NOT_SUPPORTED' });
  });

  it('once listed, holds a new Trezor key back until the flag is exactly true', () => {
    expect(mayAddVaultKey(WalletType.Trezor, {}, listed)).toBe(false);
    expect(mayAddVaultKey(WalletType.Trezor, { [VAULT_HARDWARE_FLAGS.Trezor]: false }, listed)).toBe(false);
    expect(mayAddVaultKey(WalletType.Trezor, { [VAULT_HARDWARE_FLAGS.Trezor]: 'true' }, listed)).toBe(false);
    // Another device's flag does not open it.
    expect(mayAddVaultKey(WalletType.Trezor, { [VAULT_HARDWARE_FLAGS.Ledger]: true }, listed)).toBe(false);
    expect(mayAddVaultKey(WalletType.Trezor, on, listed)).toBe(true);
    // Listed and signing (isVaultKeyHardware) needs no flag: a flag switched off strands no vault.
    expect(isVaultKeyHardware(WalletType.Trezor, listed)).toBe(true);
  });
});
