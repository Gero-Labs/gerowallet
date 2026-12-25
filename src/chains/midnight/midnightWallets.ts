/**
 * Whether this Gero holds a Midnight wallet, by its wallet list (`geroStore.wallets`, or any list
 * of wallet records). For what is about Midnight but drawn where another chain's wallet is open:
 * "Prove for your phone" lives in a Cardano wallet's Remote signing, and is of no use to someone
 * who has no Midnight wallet. A display question only, never a gate on what a wallet may do.
 */
import { Blockchain } from '@/models/types';

type Listed = { chain?: unknown } | null | undefined;

export function holdsMidnightWallet(wallets: Readonly<Record<string | number, Listed>> | readonly Listed[] | null | undefined): boolean {
  if (!wallets) return false;
  return Object.values(wallets).some(wallet => wallet?.chain === Blockchain.MIDNIGHT);
}
