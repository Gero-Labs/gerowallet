/**
 * Has the logged hardware wallet sign a PSBT the worker prepared: Ledger and Trezor here, Keystone
 * through the QR dialog the caller hosts (bind `keystone` to KeystoneSignDialog).
 */
import { reactive } from 'vue';
import type { UR } from '@keystonehq/keystone-sdk';
import { WalletType } from '@/models/types';
import hardwareLoading from '@/plugins/hardwareLoading';
import { assertApprovedPsbt } from '@/chains/bitcoin/psbtApproval';
import type { BitcoinHardwareAccount } from '@/chains/bitcoin/bitcoinKeyManager';
import { resolveAccountIndex } from '@/shared/utils/walletAccount';
import { useTranslation } from '@/shared/composables/useTranslation';

type DeviceWallet = Parameters<typeof resolveAccountIndex>[0] & { publicKey: string; network: string; addressType?: string };

/** The user closed the Keystone dialog: nothing failed, so there is nothing to report. */
export class DeviceSignCancelled extends Error {}

export function useBitcoinDeviceSign() {
  const { t } = useTranslation();
  const keystone = reactive({ open: false, type: '', cbor: '' });
  let answer: { resolve: (psbt: string) => void; reject: (error: Error) => void } | null = null;

  async function onDevice<T>(name: 'Ledger' | 'Trezor', prompt: string, run: () => Promise<T>): Promise<T> {
    hardwareLoading.begin(name, prompt);
    try {
      return await run();
    } finally {
      hardwareLoading.end();
    }
  }

  async function askKeystone(psbtHex: string): Promise<string> {
    const { generateBitcoinPSBTQR } = await import('@/shared/utils/keystone');
    const { URDecoder } = await import('@ngraveio/bc-ur');
    const decoder = new URDecoder();
    decoder.receivePart(String(generateBitcoinPSBTQR(psbtHex).data));
    const ur = decoder.resultUR();
    Object.assign(keystone, { open: true, type: ur.type, cbor: ur.cbor.toString('hex') });
    return new Promise<string>((resolve, reject) => { answer = { resolve, reject }; });
  }

  /** The device-signed PSBT, checked to be the one given with signatures added and nothing else. */
  async function sign(wallet: DeviceWallet, psbtHex: string, bluetooth: boolean): Promise<string> {
    const account: BitcoinHardwareAccount = {
      xpub: wallet.publicKey, network: wallet.network, addressType: wallet.addressType, accountIndex: resolveAccountIndex(wallet),
    };
    let signed: string;
    if (wallet.type === WalletType.Ledger) {
      signed = await onDevice('Ledger', t('wallet.ledgerPleaseConfirmDevice') as string, async () => {
        const { default: ledger } = await import('@/shared/utils/ledger');
        return ledger.signBitcoinTransaction(psbtHex, account, !bluetooth);
      });
    } else if (wallet.type === WalletType.Trezor) {
      signed = await onDevice('Trezor', t('wallet.confirmOnTrezor') as string, async () => {
        const { default: trezor } = await import('@/shared/utils/trezor');
        return trezor.signBitcoinTransaction(psbtHex, account);
      });
    } else {
      signed = await askKeystone(psbtHex);
    }
    assertApprovedPsbt(psbtHex, signed);
    return signed;
  }

  function settle(use: (pending: NonNullable<typeof answer>) => void) {
    keystone.open = false;
    const pending = answer;
    answer = null;
    if (pending) use(pending);
  }

  async function onKeystoneScan(ur: UR) {
    try {
      const { parseBitcoinSignature } = await import('@/shared/utils/keystone');
      const signed = parseBitcoinSignature(ur);
      settle(({ resolve }) => resolve(signed));
    } catch {
      settle(({ reject }) => reject(new Error(t('wallet.keystoneQRScanError') as string)));
    }
  }

  const onKeystoneError = (message: string) =>
    settle(({ reject }) => reject(new Error(message || (t('wallet.keystoneScanError') as string))));

  const cancelKeystone = () => settle(({ reject }) => reject(new DeviceSignCancelled()));

  return { sign, keystone, onKeystoneScan, onKeystoneError, cancelKeystone };
}
