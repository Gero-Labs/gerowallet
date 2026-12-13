/**
 * Signing a vault transaction with this wallet's own vault key, in software, in the background
 * worker only (`signBundleFlow.ts`, `GEROVAULT_SIGN_VAULT_BUNDLE`): no page opens the root key.
 *
 * The key is the CIP-1854 payment key at `m/1854'/1815'/0'/0/i`, `i` being this wallet's own
 * index in the vault, derived from the wallet's root key. It must hash to the payment key the vault
 * record holds for this wallet; otherwise nothing is signed. Only the transaction id is signed.
 * For a stake or DUST operation the stake key at `m/1854'/1815'/0'/2/i` signs too, under the same
 * rule against the record's stake key; and when the operation's collateral is this wallet's own,
 * the CIP-1852 payment key of its first address (`m/1852'/1815'/a'/0/0`), which must hash both to
 * the collateral the body names and to the key the wallet's account public key gives there.
 * A PassKey (PRF) wallet's root key is opened by its PassKey in a page (a service worker cannot run
 * WebAuthn) and handed to the background for the one signature, as for an ordinary send. A Ledger
 * signs on the device through its own entry (`ledgerSignFlow.ts`, GV-106), and so do a Keystone
 * through QR codes (GV-108) and a Trezor through Trezor Suite (GV-107); Google wallets do not sign
 * for a vault yet (`signerSupport`).
 *
 * Kept free of page-only imports: the background imports this file.
 */
import { Cardano } from '@cardano-sdk/core';
import { Bip32PrivateKey, Bip32PublicKey, Hash28ByteBase16, ready } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { bech32, bech32m } from 'bech32';
import { CARDANO_COIN_TYPE, CIP146_ACCOUNT, CIP1854_PURPOSE, DREP_ROLE, ROLE, type VaultNetwork } from '@/shared/gerovault';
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

/** Derives `path` from the root, checks the key hashes to `expected`, signs `txId`, overwrites every key. */
function signAtPath(root: Bip32PrivateKey, path: readonly number[], expected: string, txId: string, mismatch: string): VaultVkeyWitness {
  return withDerivedKey(root, path, bip32 => {
    const key = bip32.toRawKey();
    try {
      const publicKey = key.toPublic();
      if (publicKey.hash().hex() !== expected) spendError('KEY_MISMATCH', mismatch);
      return Object.freeze({ vkey: publicKey.hex(), signature: key.sign(HexBlob(txId)).hex() });
    } finally {
      key.bytes().fill(0);
    }
  });
}

/**
 * Signs `txId` with the vault key of `role` at `m/1854'/1815'/0'/role/ownIndex` of
 * `rootKeyBytes`, after checking that key hashes to `expectedKeyHash` (the record's payment
 * credential or stake key hash for this wallet). Throws `KEY_MISMATCH` otherwise. Every private key
 * derived on the way, and the signing key, are overwritten before this returns; the caller owns
 * `rootKeyBytes` and overwrites them.
 */
export async function signWithRootKey(
  rootKeyBytes: Uint8Array,
  ownIndex: number,
  expectedKeyHash: string,
  txId: string,
  /**
   * `ROLE.PAYMENT` (`0/i`); `ROLE.STAKE` (`2/i`) for a transaction acting on the vault's stake
   * credential; `DREP_ROLE` (`3/i`) for one acting as the vault's DRep (GV-93).
   */
  role: typeof ROLE.PAYMENT | typeof ROLE.STAKE | typeof DREP_ROLE = ROLE.PAYMENT,
): Promise<VaultVkeyWitness> {
  if (!TX_ID.test(txId)) spendError('KEY_MISMATCH', 'A transaction id is 32 bytes of lowercase hex');
  if (!Number.isInteger(ownIndex) || ownIndex < 0 || ownIndex >= HARDENED) spendError('KEY_MISMATCH', 'Not a vault index');
  if (role !== ROLE.PAYMENT && role !== ROLE.STAKE && role !== DREP_ROLE) spendError('KEY_MISMATCH', 'Not a vault role');
  await ready();
  const root = Bip32PrivateKey.fromBytes(rootKeyBytes);
  const path = [HARDENED + CIP1854_PURPOSE, HARDENED + CARDANO_COIN_TYPE, HARDENED + CIP146_ACCOUNT, role, ownIndex];
  return signAtPath(root, path, expectedKeyHash, txId, 'This wallet\'s key at its vault index is not the vault\'s');
}

const CIP1852_PURPOSE = 1852;
const MAX_ACCOUNT_INDEX = 0x7fffffff;

/**
 * The key hash of the CIP-1852 payment key of a wallet's first address (`.../0/0`), from its
 * account public key (bech32, as the wallet record stores it). Public derivation only: the address
 * a proposer offers collateral from. Undefined for anything that is not an account public key.
 */
export async function accountCollateralKeyHash(accountPublicKey: unknown): Promise<string | undefined> {
  if (typeof accountPublicKey !== 'string' || accountPublicKey.length === 0) return undefined;
  try {
    let words: number[];
    try {
      words = bech32.decode(accountPublicKey, 1023).words;
    } catch {
      words = bech32m.decode(accountPublicKey, 1023).words;
    }
    await ready();
    return Bip32PublicKey.fromBytes(Uint8Array.from(bech32.fromWords(words))).derive([0, 0]).toRawKey().hash().hex();
  } catch {
    return undefined;
  }
}

/**
 * A wallet's first address (payment key `0/0`, stake key `2/0`) from its CIP-1852 account public
 * key, bech32 and raw hex: the one address its collateral may come from, and the one its
 * background signs collateral for. Undefined for anything that is not an account public key.
 */
export async function accountFirstAddress(accountPublicKey: unknown, network: VaultNetwork): Promise<{ bech32: string; hex: string } | undefined> {
  if (typeof accountPublicKey !== 'string' || accountPublicKey.length === 0) return undefined;
  try {
    let words: number[];
    try {
      words = bech32.decode(accountPublicKey, 1023).words;
    } catch {
      words = bech32m.decode(accountPublicKey, 1023).words;
    }
    await ready();
    const account = Bip32PublicKey.fromBytes(Uint8Array.from(bech32.fromWords(words)));
    const credential = (role: number): Cardano.Credential => ({
      type: Cardano.CredentialType.KeyHash,
      hash: Hash28ByteBase16(account.derive([role, 0]).toRawKey().hash().hex()),
    });
    const id = network === 'mainnet' ? Cardano.NetworkId.Mainnet : Cardano.NetworkId.Testnet;
    const address = Cardano.BaseAddress.fromCredentials(id, credential(0), credential(2)).toAddress();
    return { bech32: address.toBech32(), hex: address.toBytes() };
  } catch {
    return undefined;
  }
}

/**
 * Signs `txId` with the CIP-1852 payment key of the wallet's first address, at
 * `m/1852'/1815'/accountIndex'/0/0`, for the collateral of a DUST operation. The key must hash to
 * `collateralKeyHash` (the body's collateral) and to the key `accountPublicKey` gives at `0/0`, so
 * it is this wallet's own first address and nothing else. Every key is overwritten as above.
 */
export async function signCollateralWithRootKey(
  rootKeyBytes: Uint8Array,
  accountIndex: number,
  accountPublicKey: string,
  collateralKeyHash: string,
  txId: string,
): Promise<VaultVkeyWitness> {
  if (!TX_ID.test(txId)) spendError('KEY_MISMATCH', 'A transaction id is 32 bytes of lowercase hex');
  if (!Number.isInteger(accountIndex) || accountIndex < 0 || accountIndex > MAX_ACCOUNT_INDEX) spendError('KEY_MISMATCH', 'Not an account index');
  if ((await accountCollateralKeyHash(accountPublicKey)) !== collateralKeyHash) spendError('KEY_MISMATCH', 'The collateral is not this wallet\'s first address');
  const root = Bip32PrivateKey.fromBytes(rootKeyBytes);
  const path = [HARDENED + CIP1852_PURPOSE, HARDENED + CARDANO_COIN_TYPE, HARDENED + accountIndex, 0, 0];
  return signAtPath(root, path, collateralKeyHash, txId, 'This wallet\'s first address key is not the collateral\'s');
}
