import { walletStore } from '@/stores/walletStore';
import { Blockchain, Network } from '@/models/types';
import { resolvePaymentKeyHash } from '@/shared/utils/resolver';

/**
 * The logged wallet's payment key hash, read exactly as the swap widget does for its order
 * history (GeroSwapEmbed resolveOwnerPkh): from the wallet's base address. Only for a Cardano
 * mainnet wallet, the one network the order index covers; null otherwise or when the address
 * does not resolve. Never throws, never logged. Shared by the token drawer's Orders tab and the
 * card's Orders view.
 */
export function ownerPaymentKeyHash(): string | null {
  const wallet = walletStore.loggedWallet;
  if (!wallet || wallet.chain !== Blockchain.CARDANO || wallet.network !== Network.MAINNET) return null;
  const address = wallet.baseAddress;
  if (!address) return null;
  try {
    return resolvePaymentKeyHash(address).toString();
  } catch {
    return null;
  }
}
