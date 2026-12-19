/**
 * GoMining on a Ledger or Trezor: the device signs the link message (BIP-137) and the
 * order payments, from the page, since the worker cannot reach a device.
 *
 * The link signature is checked here before it is sent: it has to recover to the key
 * of the address being linked, so a device that signed at another path or for another
 * seed is told as such instead of as a refusal from the backend.
 */

import { WalletType } from '@/models/types';
import hardwareLoading from '@/plugins/hardwareLoading';
import i18n from '@/plugins/i18n';
import { resolveAccountIndex } from '@/shared/utils/walletAccount';
import type { BitcoinHardwareAccount } from '@/chains/bitcoin/bitcoinKeyManager';

/** The fields of the logged wallet this needs. */
export type GoMiningDeviceWallet = Parameters<typeof resolveAccountIndex>[0] & {
  publicKey: string;
  network: string;
  addressType?: string;
};

/** Why a device step failed: the user said no, the device signed with another key, or anything else. */
export type GoMiningDeviceFailure = 'rejected' | 'otherKey' | 'device';

export class GoMiningDeviceError extends Error {
  constructor(readonly kind: GoMiningDeviceFailure, message: string, readonly device: string) {
    super(message);
    this.name = 'GoMiningDeviceError';
  }
}

export function goMiningDeviceName(type: string | undefined): 'Ledger' | 'Trezor' {
  return type === WalletType.Trezor ? 'Trezor' : 'Ledger';
}

function account(wallet: GoMiningDeviceWallet): BitcoinHardwareAccount {
  return { xpub: wallet.publicKey, network: wallet.network, addressType: wallet.addressType, accountIndex: resolveAccountIndex(wallet) };
}

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(key, values) as string;

/** A device error as GoMining tells it: a rejection, or the device's own words. */
async function deviceError(error: unknown, wallet: GoMiningDeviceWallet): Promise<GoMiningDeviceError> {
  const device = goMiningDeviceName(wallet.type);
  const message = error instanceof Error ? error.message : String(error);
  const cause = error instanceof Error ? error.cause : undefined;
  if (wallet.type === WalletType.Trezor) {
    const code = (cause as { code?: string } | undefined)?.code;
    const rejected = code === 'Failure_ActionCancelled' || code === 'Method_Interrupted';
    return new GoMiningDeviceError(rejected ? 'rejected' : 'device', t('wallet.trezorDeviceError', { message }), device);
  }
  // ledger.ts already words the error; its cause is the device's answer.
  const { classifyBitcoinLedgerError } = await import('@/chains/bitcoin/ledgerBitcoinErrors');
  const rejected = classifyBitcoinLedgerError(cause ?? error, wallet.network).kind === 'rejected';
  return new GoMiningDeviceError(rejected ? 'rejected' : 'device', message, device);
}

/**
 * The device's BIP-137 signature of `message` by the key of `address`, the wallet's
 * first receiving address. Throws GoMiningDeviceError.
 */
export async function signGoMiningLinkOnDevice(
  wallet: GoMiningDeviceWallet,
  message: string,
  address: string,
  options: { bluetooth?: boolean } = {},
): Promise<string> {
  const device = goMiningDeviceName(wallet.type);
  let signature: string;
  hardwareLoading.begin(device, t('gomining.connectOnDevice', { device }));
  try {
    if (wallet.type === WalletType.Ledger) {
      const { default: ledger } = await import('@/shared/utils/ledger');
      signature = await ledger.signBitcoinMessage(message, account(wallet), !options.bluetooth);
    } else if (wallet.type === WalletType.Trezor) {
      const { default: trezor } = await import('@/shared/utils/trezor');
      signature = await trezor.signBitcoinMessage(message, account(wallet));
    } else {
      throw new GoMiningDeviceError('device', t('common.somethingWentWrong'), device);
    }
  } catch (error) {
    if (error instanceof GoMiningDeviceError) throw error;
    throw await deviceError(error, wallet);
  } finally {
    hardwareLoading.end();
  }
  const { bip137SignsP2wpkh } = await import('@/chains/bitcoin/bip137');
  if (!bip137SignsP2wpkh(message, signature, address, wallet.network)) {
    throw new GoMiningDeviceError('otherKey', t('gomining.errorDeviceKey', { device }), device);
  }
  return signature;
}

/** `psbtHex` signed by the device (not finalized). Throws GoMiningDeviceError. */
export async function signGoMiningPaymentOnDevice(
  wallet: GoMiningDeviceWallet,
  psbtHex: string,
  options: { bluetooth?: boolean } = {},
): Promise<string> {
  const device = goMiningDeviceName(wallet.type);
  hardwareLoading.begin(device, t('gomining.payOnDevice', { device }));
  try {
    if (wallet.type === WalletType.Ledger) {
      const { default: ledger } = await import('@/shared/utils/ledger');
      return await ledger.signBitcoinTransaction(psbtHex, account(wallet), !options.bluetooth);
    }
    if (wallet.type === WalletType.Trezor) {
      const { default: trezor } = await import('@/shared/utils/trezor');
      return await trezor.signBitcoinTransaction(psbtHex, account(wallet));
    }
    throw new GoMiningDeviceError('device', t('common.somethingWentWrong'), device);
  } catch (error) {
    if (error instanceof GoMiningDeviceError) throw error;
    throw await deviceError(error, wallet);
  } finally {
    hardwareLoading.end();
  }
}
