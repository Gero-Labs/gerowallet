/**
 * The logged-in wallet's own CIP-1854 role keys, as the recovery screens ask for them. Kept apart
 * from `context.ts` so the recovery flows load nothing of the wallet's stores.
 */
import { deriveRoleKeys, type MultisigAccountPublicKey, type RoleKeys } from '@/shared/gerovault';
import { WalletType, type Wallet } from '@/models/types';
import { isVaultKeyHardware } from '@/modules/gerovault/vaultHardware';

/** Why the wallet's own role keys could not be read. */
export type RoleKeysErrorCode = 'UNAVAILABLE' | 'WRONG_PASSWORD' | 'LOCKED' | 'NOT_SUPPORTED';

export class RoleKeysError extends Error {
  readonly code: RoleKeysErrorCode;

  constructor(code: RoleKeysErrorCode, message: string) {
    super(message);
    this.name = 'RoleKeysError';
    this.code = code;
  }
}

/**
 * The logged-in wallet's own CIP-1854 role keys (`m/1854'/1815'/0'/0` and `.../2`): public keys,
 * but they derive every vault key the wallet will ever hold, so they stay on this device. The
 * recovery package needs them to check that the exporting or restoring seed is the participant's.
 */
export interface VaultRoleKeysSource {
  /** Whether `roleKeys` needs the spending password. */
  readonly needsSpendingPassword: boolean;
  /** Throws `RoleKeysError`. */
  roleKeys(request: { readonly walletId: number; readonly spendingPassword?: string }): Promise<RoleKeys>;
}

/** What a role key source reads of the logged-in wallet. */
export type RoleKeysWallet = Pick<Wallet, 'id' | 'publicKey' | 'encryptionMethod' | 'webAuthnCredentialId' | 'webAuthnTransports' | 'prfEncryptedPrivateKey'>
  & { readonly type?: Wallet['type'] }
  & { readonly secretsWalletId?: number }
  /** A Keystone wallet's master fingerprint: the device's answer must carry it. */
  & { readonly xfp?: string };

export interface WalletRoleKeysDeps {
  /** The background's `GEROVAULT_DERIVE_ACCOUNT_KEY` (create/ownAccountKey.ts). */
  readonly request: (walletId: number, password?: string) => Promise<MultisigAccountPublicKey>;
  /** A PassKey wallet's account key, decrypted where WebAuthn runs and wiped at once. */
  readonly passKey: (wallet: RoleKeysWallet) => Promise<MultisigAccountPublicKey>;
  /** A Ledger wallet's account key, exported from the device in this page (GV-105). */
  readonly ledger?: (wallet: RoleKeysWallet) => Promise<MultisigAccountPublicKey>;
  /** A Keystone wallet's account key, exported from the device by QR code in this page (GV-108). */
  readonly keystone?: (wallet: RoleKeysWallet) => Promise<MultisigAccountPublicKey>;
  /** A Trezor wallet's account key, exported from the device through Trezor Suite in this page (GV-107). */
  readonly trezor?: (wallet: RoleKeysWallet) => Promise<MultisigAccountPublicKey>;
}

const defaultWalletDeps: WalletRoleKeysDeps = {
  request: async (walletId, password) => (await import('@/modules/gerovault/create/ownAccountKey')).requestMultisigAccountKey(walletId, password),
  passKey: async wallet => (await import('@/modules/gerovault/create/ownAccountKey')).passKeyMultisigAccountKey(wallet),
  ledger: async wallet => (await import('@/modules/gerovault/ledger/ledgerAttester')).ledgerMultisigAccountKey(wallet),
  keystone: async wallet => (await import('@/modules/gerovault/keystone/keystoneAttester')).keystoneMultisigAccountKey(wallet),
  trezor: async wallet => (await import('@/modules/gerovault/trezor/trezorAttester')).trezorMultisigAccountKey(wallet),
};

const isLedger = (wallet: RoleKeysWallet): boolean => wallet.type === WalletType.Ledger;
const isKeystone = (wallet: RoleKeysWallet): boolean => wallet.type === WalletType.Keystone;
const isTrezor = (wallet: RoleKeysWallet): boolean => wallet.type === WalletType.Trezor;

const isPassKey = (wallet: RoleKeysWallet): boolean =>
  wallet.encryptionMethod === 'prf' || (!!wallet.prfEncryptedPrivateKey && !!wallet.webAuthnCredentialId);

/** Maps the account key flow's codes (`ownAccountKeyFlow.ts`) to this file's. */
function roleKeysFailure(error: unknown): RoleKeysError {
  if (error instanceof RoleKeysError) return error;
  const code = (error as { code?: unknown })?.code;
  // The device could not be read (a Ledger not connected, its app closed or too old, refused; a
  // Keystone's QR closed; a Trezor the same as a Ledger, or Trezor Suite closed).
  if (typeof code === 'string' && code.startsWith('LEDGER_')) return new RoleKeysError('UNAVAILABLE', 'The Ledger did not give the vault keys');
  if (typeof code === 'string' && code.startsWith('KEYSTONE_')) return new RoleKeysError('UNAVAILABLE', 'The Keystone did not give the vault keys');
  if (typeof code === 'string' && code.startsWith('TREZOR_')) return new RoleKeysError('UNAVAILABLE', 'The Trezor did not give the vault keys');
  if (code === 'wrong-password') return new RoleKeysError('WRONG_PASSWORD', 'The spending password was refused');
  if (code === 'locked') return new RoleKeysError('LOCKED', 'The wallet\'s session is locked');
  if (code === 'unavailable') return new RoleKeysError('UNAVAILABLE', 'This build cannot read the wallet\'s vault keys');
  return new RoleKeysError('NOT_SUPPORTED', 'This wallet cannot read its vault keys here');
}

/**
 * The logged-in wallet's role keys, from its CIP-1854 account public key: the background derives
 * that key behind the spending password (or a Google wallet's unlocked session), and a PassKey
 * wallet decrypts in the page, as the create flow does. The role keys then come from the public key
 * alone (`deriveRoleKeys`). No root key reaches this page from the background.
 */
export function walletRoleKeysSource(currentWallet: () => RoleKeysWallet | null | undefined, deps: WalletRoleKeysDeps = defaultWalletDeps): VaultRoleKeysSource {
  return Object.freeze({
    get needsSpendingPassword(): boolean {
      const wallet = currentWallet();
      return !!wallet && wallet.encryptionMethod !== 'mpc' && !isPassKey(wallet) && !isLedger(wallet) && !isKeystone(wallet) && !isTrezor(wallet);
    },
    async roleKeys({ walletId, spendingPassword }: { readonly walletId: number; readonly spendingPassword?: string }): Promise<RoleKeys> {
      const wallet = currentWallet();
      if (!wallet || wallet.id !== walletId) throw new RoleKeysError('NOT_SUPPORTED', 'Not the logged-in wallet');
      let account: MultisigAccountPublicKey;
      try {
        if (isLedger(wallet)) {
          // Only a reviewed vault-key device (vaultHardware.ts): a recovered vault is a vault it can fund.
          if (!deps.ledger || !isVaultKeyHardware(wallet.type)) throw new RoleKeysError('NOT_SUPPORTED', 'This wallet cannot read its vault keys here');
          account = await deps.ledger(wallet);
        } else if (isKeystone(wallet)) {
          // The same list: not before its device run (#1904).
          if (!deps.keystone || !isVaultKeyHardware(wallet.type)) throw new RoleKeysError('NOT_SUPPORTED', 'This wallet cannot read its vault keys here');
          account = await deps.keystone(wallet);
        } else if (isTrezor(wallet)) {
          // The same list for a Trezor (GV-107).
          if (!deps.trezor || !isVaultKeyHardware(wallet.type)) throw new RoleKeysError('NOT_SUPPORTED', 'This wallet cannot read its vault keys here');
          account = await deps.trezor(wallet);
        } else {
          account = isPassKey(wallet) ? await deps.passKey(wallet) : await deps.request(walletId, spendingPassword);
        }
      } catch (error) {
        throw roleKeysFailure(error);
      }
      return deriveRoleKeys(account);
    },
  });
}

/** For a host with no wallet: the recovery screens say so instead of guessing. */
export const unavailableRoleKeysSource: VaultRoleKeysSource = Object.freeze({
  needsSpendingPassword: false,
  roleKeys: async () => {
    throw new RoleKeysError('UNAVAILABLE', 'This build cannot read the wallet\'s vault keys');
  },
});
