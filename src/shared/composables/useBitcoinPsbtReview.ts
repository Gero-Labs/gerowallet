import { computed, shallowRef, watch, type ComputedRef, type ShallowRef } from 'vue';
import { coinDerivationDepth } from '@/chains/bitcoin/coinDerivationDepth';
import type { BitcoinAddressTypeName } from '@/chains/bitcoin/bitcoinKeyManager';
import type { PsbtReview } from '@/chains/bitcoin/psbtReview';

/** A Bitcoin approval view's PSBT request, with the logged wallet it is reviewed against. */
export interface BitcoinPsbtReviewSource {
  psbtHex?: string;
  /** The dApp's signing options: `{ toSignInputs, autoFinalized }`, or a bare list (WalletConnect). */
  options?: unknown;
  wallet: { publicKey?: string; addressType?: string; network?: string } | null | undefined;
  /** The wallet's synced UTxOs (`walletStore.utxos`). */
  utxos?: unknown;
  /** The wallet's history (`walletStore.transactions`): how deep its used addresses reach. */
  transactions?: unknown;
  /**
   * A hardware device signs every input of its own, whatever toSignInputs
   * lists, so its review shows exactly that.
   */
  ignoreToSignInputs?: boolean;
}

/**
 * The approval view's decode of a dApp PSBT: the same `reviewBitcoinPsbt` the
 * background signer runs, so the inputs listed as signed are the inputs that
 * get signed. `review` is null until decoded; `blocked` holds signing back
 * until then, and for good when the review finds a problem.
 */
export function useBitcoinPsbtReview(
  source: () => BitcoinPsbtReviewSource | null | undefined,
): { review: ShallowRef<PsbtReview | null>; blocked: ComputedRef<boolean> } {
  const review = shallowRef<PsbtReview | null>(null);
  let generation = 0;

  watch(
    () => {
      const s = source();
      return [s?.psbtHex, s?.options, s?.ignoreToSignInputs, s?.wallet?.publicKey, s?.wallet?.addressType, s?.wallet?.network, s?.utxos, s?.transactions] as const;
    },
    async ([psbtHex, options, ignoreToSignInputs, publicKey, addressType, network, utxos, transactions]) => {
      const mine = ++generation;
      review.value = null;
      if (!psbtHex || !network) return;
      // Loaded on demand: bitcoinjs-lib stays out of the views' initial chunk.
      const [{ bitcoinDerivedAddresses, bitcoinOwnAddresses, reviewBitcoinPsbt }, { bitcoinAddressUse, surelyWatchedDepth }] = await Promise.all([
        import('@/chains/bitcoin/psbtReview'), import('@/chains/bitcoin/bitcoinAddressUse'),
      ]);
      if (mine !== generation) return;
      const ownUtxos = (Array.isArray(utxos) ? utxos as Array<{ txHash?: unknown; index?: unknown; value?: unknown; address?: unknown }> : [])
        .filter((u) => typeof u?.txHash === 'string' && typeof u.index === 'number' && u.value !== undefined && u.value !== null)
        .map((u) => ({
          txHash: u.txHash as string,
          index: u.index as number,
          value: String(u.value),
          address: typeof u.address === 'string' ? u.address : undefined,
        }));
      // A fresh address (change, or one a dApp was given) comes after the used ones, so it can be
      // past every coin: derived too, or the wallet's own output would read as a payment
      const coins = coinDerivationDepth(utxos);
      const depth = { 0: coins, 1: coins };
      if (publicKey && Array.isArray(transactions)) {
        const account = { xpub: publicKey, network, addressType: (addressType || 'segwit').toLowerCase() as BitcoinAddressTypeName };
        const watched = surelyWatchedDepth(bitcoinAddressUse(account, transactions, ownUtxos.map((u) => u.address)).used);
        for (const chain of [0, 1] as const) depth[chain] = Math.max(coins, watched[chain]);
      }
      review.value = reviewBitcoinPsbt(psbtHex, {
        network,
        ownAddresses: bitcoinOwnAddresses(publicKey, addressType, network, ownUtxos, depth),
        ownUtxos,
        signOptions: ignoreToSignInputs ? undefined : options,
        // Outputs are the wallet's only by derivation, never by what a sync listed.
        derived: bitcoinDerivedAddresses(publicKey, addressType, network, depth),
      });
    },
    { immediate: true },
  );

  const blocked = computed(() => !review.value || review.value.problems.length > 0);
  return { review, blocked };
}
