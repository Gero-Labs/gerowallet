import { computed } from 'vue';
import { Blockchain } from '@/models/types';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { walletStore } from '@/stores/walletStore';

/**
 * A Bitcoin wallet is open while Bitcoin is under maintenance (`isBitcoinUnderMaintenance`).
 * Pauses only what spends: the balance, Receive, history and the recovery phrase stay open.
 */
export const useBitcoinMaintenance = () => computed(() =>
  walletStore.loggedWallet?.chain === Blockchain.BITCOIN && featureFlagsStore.isBitcoinUnderMaintenance());
