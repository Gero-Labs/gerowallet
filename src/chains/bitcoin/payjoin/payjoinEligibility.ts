import { WalletType } from '@/models/types';
import { isBitcoinHardwareType } from '../bitcoinHardwareSend';

/**
 * Which wallets may send with Payjoin: software wallets (password or PassKey) only.
 *
 * A Payjoin proposal adds the receiver's inputs to the transaction, and the sender signs it a
 * second time after the receiver answered. Ledger, Trezor and Keystone would each need that
 * second signature on the device, after a wait of up to a minute, over inputs the device shows as
 * foreign; none of that has been run on a device yet, so hardware wallets keep the plain send.
 * Watch wallets hold no key. The page (hint) and the worker (send) both read this.
 */
export function canPayjoinWallet(type: string | undefined): boolean {
  if (isBitcoinHardwareType(type)) return false;
  return type !== WalletType.Watch && type !== WalletType.Google;
}

/** Virtual size of one input of the wallet's address type, as the Payjoin checks count it. */
export function payjoinInputVsize(addressType: string | undefined): number {
  switch ((addressType ?? 'segwit').toLowerCase()) {
    case 'taproot': return 58;
    case 'legacy': return 148;
    default: return 68;
  }
}
