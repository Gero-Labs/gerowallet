/**
 * Page side of `GEROVAULT_SIGN_VAULT_BUNDLE` (`signBundleFlow.ts`): this wallet's own signature on
 * a vault spend, made in the background worker. The page sends the bundle, the vault id and the
 * spending password (a PassKey wallet: the root key bytes its PassKey just opened here, which the
 * caller wipes), and gets back a witness file, never a key. The answer is read again as any
 * witness file is, and the screen verifies it against the vault before it counts.
 *
 * Never log `password`.
 */
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { WalletType } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { isVaultKeyHardware } from '@/modules/gerovault/vaultHardware';
import type { UnsignedTxBundle, VaultWitnessFile } from '@/modules/gerovault/contracts';
import { signingFileText } from './bundle';
import { VaultSpendError, type VaultSpendErrorCode } from './errors';
import { parseWitnessFile } from './witnesses';
import { trackUsage } from '@/services/usageCounters/trackUsage';

export type SendToBackground = (request: { method: string; data: unknown }) => Promise<unknown>;

interface SignReply {
  data?: { success?: unknown; witnessFile?: unknown; error?: unknown; detail?: unknown; retryAfterMs?: unknown };
}

const CODES: Readonly<Record<string, VaultSpendErrorCode>> = {
  'wrong-password': 'WRONG_PASSWORD',
  throttled: 'WRONG_PASSWORD',
  'not-found': 'UNSUPPORTED_WALLET',
  'not-supported': 'UNSUPPORTED_WALLET',
  'not-accepted': 'VAULT_NOT_ACCEPTED',
  'network-closed': 'NETWORK_CLOSED',
  'vault-invalid': 'VAULT_INVALID',
  'not-owner': 'NOT_AN_OWNER',
  'bundle-invalid': 'BUNDLE_INVALID',
  'bundle-refused': 'BUNDLE_INVALID',
  'key-mismatch': 'KEY_MISMATCH',
};

const defaultSend: SendToBackground = request => Messaging.sendToBackgroundFromOptions(request);

/**
 * The logged wallet, when it is a device listed for vault keys (`vaultHardware.ts`): its signature
 * is made on the Ledger (GV-106), the Keystone (GV-108) or the Trezor (GV-107). Null for any other
 * wallet, an unlisted device included: the worker's own signer then refuses it.
 */
export type LedgerSigner = (input: { readonly walletId: number; readonly vaultId: string; readonly bundle: UnsignedTxBundle }) => Promise<VaultWitnessFile> | null;

const defaultLedger: LedgerSigner = (input) => {
  const wallet = walletStore.loggedWallet as { id?: unknown; type?: unknown; publicKey?: string; xfp?: string } | null;
  if (wallet?.id !== input.walletId || !isVaultKeyHardware(typeof wallet.type === 'string' ? wallet.type : null)) return null;
  if (wallet.type === WalletType.Ledger) {
    return import('@/modules/gerovault/ledger/ledgerVaultSign').then(m => m.signVaultBundleOnLedger({ ...input, wallet: { publicKey: wallet.publicKey } }));
  }
  if (wallet.type === WalletType.Keystone) {
    return import('@/modules/gerovault/keystone/keystoneVaultSign').then(m => m.signVaultBundleOnKeystone({ ...input, wallet: { xfp: wallet.xfp } }));
  }
  if (wallet.type === WalletType.Trezor) {
    return import('@/modules/gerovault/trezor/trezorVaultSign').then(m => m.signVaultBundleOnTrezor(input));
  }
  return null;
};

/** A witness file this wallet made counts as a vault signature (anonymously: no vault, no amount). */
function countedSignature(file: VaultWitnessFile): VaultWitnessFile {
  trackUsage({ type: 'feature_done', subject: 'vault_sign' });
  return file;
}

/**
 * Throws `VaultSpendError`: `WRONG_PASSWORD` (detail `throttled` during a wait), `KEY_MISMATCH`, and
 * the rest of `CODES`. For a Ledger, Keystone or Trezor wallet, the device signs instead
 * (`signVaultBundleOnLedger`, `signVaultBundleOnKeystone`, `signVaultBundleOnTrezor`) and no
 * password is sent: every screen that
 * signs for a vault goes through here.
 */
export async function requestVaultWitnessFile(
  input: { readonly walletId: number; readonly vaultId: string; readonly bundle: UnsignedTxBundle; readonly password?: string; readonly privateKeyBytes?: number[] },
  send: SendToBackground = defaultSend,
  ledger: LedgerSigner = defaultLedger,
): Promise<VaultWitnessFile> {
  const onLedger = ledger({ walletId: input.walletId, vaultId: input.vaultId, bundle: input.bundle });
  if (onLedger) {
    const file = await onLedger;
    trackUsage({ type: 'feature_done', subject: 'hardware_sign' });
    return countedSignature(file);
  }
  const reply = await send({
    method: MessageTypes.GEROVAULT_SIGN_VAULT_BUNDLE,
    data: {
      walletId: input.walletId,
      vaultId: input.vaultId,
      bundle: input.bundle,
      ...(input.password ? { password: input.password } : {}),
      // A PassKey wallet: the root key its PassKey opened in this page, for this one request. The caller wipes it.
      ...(input.privateKeyBytes ? { privateKeyBytes: input.privateKeyBytes } : {}),
    },
  }).catch(() => undefined) as SignReply | null | undefined;
  const data = reply?.data;
  if (!data) throw new VaultSpendError('UNSUPPORTED_WALLET', 'The background did not answer', 'unavailable');
  if (data.success === true && data.witnessFile && typeof data.witnessFile === 'object') {
    return countedSignature(parseWitnessFile(signingFileText(data.witnessFile)));
  }
  const error = typeof data.error === 'string' ? data.error : '';
  const code = Object.prototype.hasOwnProperty.call(CODES, error) ? CODES[error] : 'UNSUPPORTED_WALLET';
  const detail = error === 'throttled' ? 'throttled' : error === 'bundle-refused' ? `refused:${typeof data.detail === 'string' ? data.detail : ''}` : typeof data.detail === 'string' ? data.detail : undefined;
  throw new VaultSpendError(code, 'The vault transaction was not signed', detail);
}
