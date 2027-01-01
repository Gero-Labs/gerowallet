import { Blockchain } from '@/models/types';
import assets from '@/utils/assets';

/**
 * The Gero mark in the middle of a QR and above the sign-in wallet list, tinted for the chain as the navigation drawer is,
 * or undefined for Cardano and an unknown chain (callers keep their own default).
 */
export function chainQrLogo(chain: string | undefined): string | undefined {
  switch (chain) {
    case Blockchain.BITCOIN:
      return assets.geroNoTextBitcoin;
    case Blockchain.MIDNIGHT:
      return assets.geroNoTextMidnight;
    case Blockchain.SOLANA:
      return assets.geroNoTextSolana;
    default:
      return undefined;
  }
}
