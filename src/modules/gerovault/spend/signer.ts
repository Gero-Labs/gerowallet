/**
 * Signing a vault transaction with this wallet's own vault key, in software, in the background
 * worker only (`signBundleFlow.ts`, `GEROVAULT_SIGN_VAULT_BUNDLE`): no page opens the root key.
 *
 * The key is the CIP-1854 payment key at `m/1854'/1815'/0'/0/i`, `i` being this wallet's own
 * index in the vault, derived from the wallet's root key. It must hash to the payment key the vault
 * record holds for this wallet; otherwise nothing is signed. Only the transaction id is signed.
 * A PassKey (PRF) wallet's root key is opened by its PassKey in a page (a service worker cannot run
 * WebAuthn) and handed to the background for the one signature, as for an ordinary send. A Ledger
 * signs on the device through its own entry (`ledgerSignFlow.ts`, GV-106), and so do a Keystone
 * through QR codes (GV-108) and a Trezor through Trezor Suite (GV-107); Google wallets do not sign
 * for a vault yet (`signerSupport`).
 *
 * Kept free of page-only imports: the background imports this file.
 */
import { Bip32PrivateKey, ready } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { CARDANO_COIN_TYPE, CIP146_ACCOUNT, CIP1854_PURPOSE, DREP_ROLE, ROLE } from '@/shared/gerovault';
import type { VaultVkeyWitness } from '@/modules/gerovault/contracts';
import { withDerivedKey } from '@/modules/gerovault/keyWipe';
import { isVaultKeyHardware } from '@/modules/gerovault/vaultHardware';
import { WalletType, type Wallet } from '@/models/types';
import { spendError } from './errors';

const HARDENED = 0x80000000;
const TX_ID = /^[0-9a-f]{64}$/;

/**
 * - `software`: a recovery-phrase wallet with a spending password: signs here.
 * - `ledger`: a Ledger listed in `vaultHardware.ts`: signs on the device, in multisig mode (GV-106).
 * - `keystone`: a Keystone listed there: signs on the device from a full sign request, through QR codes (GV-108).
 * - `trezor`: a Trezor listed there: signs on the device, in multisig mode, never as the vault's DRep (GV-107).
 * - `hardware`: a Ledger, Keystone or Trezor not listed: vault signing on it comes later.
 * - `passkey`: a PassKey (PRF) wallet: signs here too, with the root key bytes its PassKey opened in the page.
 * - `none`: Google and watch wallets, and no wallet.
 */
export type VaultSignerSupport = 'software' | 'ledger' | 'keystone' | 'trezor' | 'hardware' | 'passkey' | 'none';

/** Whether a wallet with this support signs a vault request on this screen (in the worker or on its device). */
export function signsVaultHere(support: VaultSignerSupport): boolean {
  return support === 'software' || support === 'passkey' || support === 'ledger' || support === 'keystone' || support === 'trezor';
}

export type SignerWallet = Pick<Wallet, 'type' | 'encryptionMethod' | 'prfEncryptedPrivateKey' | 'webAuthnCredentialId' | 'encryptedPrivateKey' | 'prfSpendingPassword'>;

export function signerSupport(wallet: SignerWallet | null | undefined): VaultSignerSupport {
  if (!wallet) return 'none';
  // A device signs for a vault only while it is listed (`vaultHardware.ts`); otherwise: not available yet.
  if (wallet.type === WalletType.Ledger) return isVaultKeyHardware(wallet.type) ? 'ledger' : 'hardware';
  if (wallet.type === WalletType.Keystone) return isVaultKeyHardware(wallet.type) ? 'keystone' : 'hardware';
  if (wallet.type === WalletType.Trezor) return isVaultKeyHardware(wallet.type) ? 'trezor' : 'hardware';
  if (wallet.type !== WalletType.Normal) return 'none';
  if (wallet.encryptionMethod === 'prf' || (!!wallet.prfEncryptedPrivateKey && !!wallet.webAuthnCredentialId)) return 'passkey';
  if (wallet.encryptionMethod === 'mpc') return 'none';
  return wallet.encryptedPrivateKey ? 'software' : 'none';
}

/**
 * Signs `txId` with the payment key at `m/1854'/1815'/0'/0/ownIndex` of `rootKeyBytes`, after
 * checking that key hashes to `expectedCredential`. Throws `KEY_MISMATCH` otherwise. Every private
 * key derived on the way, and the signing key, are overwritten before this returns; the caller owns
 * `rootKeyBytes` and overwrites them.
 */
export async function signWithRootKey(
  rootKeyBytes: Uint8Array,
  ownIndex: number,
  expectedCredential: string,
  txId: string,
  /**
   * `ROLE.PAYMENT` (`0/i`); `ROLE.STAKE` (`2/i`) for a transaction acting on the vault's stake
   * credential; `DREP_ROLE` (`3/i`) for one acting as the vault's DRep (GV-93).
   */
  role: typeof ROLE.PAYMENT | typeof ROLE.STAKE | typeof DREP_ROLE = ROLE.PAYMENT,
): Promise<VaultVkeyWitness> {
  if (!TX_ID.test(txId)) spendError('KEY_MISMATCH', 'A transaction id is 32 bytes of lowercase hex');
  if (!Number.isInteger(ownIndex) || ownIndex < 0 || ownIndex >= HARDENED) spendError('KEY_MISMATCH', 'Not a vault index');
  await ready();
  const root = Bip32PrivateKey.fromBytes(rootKeyBytes);
  const path = [HARDENED + CIP1854_PURPOSE, HARDENED + CARDANO_COIN_TYPE, HARDENED + CIP146_ACCOUNT, role, ownIndex];
  return withDerivedKey(root, path, bip32 => {
    const key = bip32.toRawKey();
    try {
      const publicKey = key.toPublic();
      if (publicKey.hash().hex() !== expectedCredential) spendError('KEY_MISMATCH', 'This wallet\'s key at its vault index is not the vault\'s');
      return Object.freeze({ vkey: publicKey.hex(), signature: key.sign(HexBlob(txId)).hex() });
    } finally {
      key.bytes().fill(0);
    }
  });
}
