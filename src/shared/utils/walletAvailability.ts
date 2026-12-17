import { Blockchain, Network } from '@/models/types';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import type { NetworkInfo } from '@/utils/networks';

// Release flags apply to all entry points. The testnet display preference
// only filters the picker and must not hide existing wallets in a backup.
export function chainAvailable(chain: string) {
  if (chain === Blockchain.SOLANA) return featureFlagsStore.isSolanaEnabled();
  if (chain === Blockchain.BITCOIN) return featureFlagsStore.isBitcoinEnabled();
  return true;
}

export function networkAvailable(net?: NetworkInfo): boolean {
  if (!net || !chainAvailable(net.blockchain)) return false;
  if (net.blockchain === Blockchain.BITCOIN && net.network === Network.MAINNET) {
    return featureFlagsStore.isBitcoinMainnetEnabled();
  }
  if (net.blockchain === Blockchain.SOLANA && net.network === Network.MAINNET) {
    return featureFlagsStore.isSolanaMainnetEnabled();
  }
  return !net.comingSoon;
}
