import { computed, shallowRef, watch } from 'vue';
import { walletStore } from '@/stores/walletStore';
import { Blockchain } from '@/models/types';
import type { BitcoinAccountKey, BitcoinAddressUse } from '@/chains/bitcoin/bitcoinAddressUse';

interface AccountAddresses extends BitcoinAddressUse {
  /** How far the worker surely watches: no address past it may be shown (`surelyWatchedDepth`) */
  watched: BitcoinAddressUse['depth'];
  /** The receive addresses to offer, by index */
  receive: string[];
  /** The receive address to show: the first one after the last used */
  nextReceive: number;
}

/**
 * The logged Bitcoin wallet's own addresses and the one to receive on next, kept in step with its
 * history. Null until derived, for any other wallet and for a key that cannot be read; never the
 * addresses of the wallet open before. The Bitcoin code loads only for a Bitcoin wallet.
 */
export function useBitcoinAddressUse(active: () => boolean = () => true) {
  const derived = shallowRef<{ account: string; addresses: AccountAddresses } | null>(null);
  const account = computed<BitcoinAccountKey | null>(() => {
    const wallet = walletStore.loggedWallet;
    if (wallet?.chain !== Blockchain.BITCOIN || !wallet.publicKey) return null;
    return { xpub: wallet.publicKey, network: wallet.network, addressType: (wallet.addressType || 'segwit') as BitcoinAccountKey['addressType'] };
  });
  const accountId = computed(() => (account.value ? Object.values(account.value).join('|') : ''));

  watch(
    () => [active(), accountId.value, walletStore.transactions, walletStore.utxos],
    async (_now, _before, onCleanup) => {
      const key = account.value;
      if (!active() || !key) return;
      let current = true;
      onCleanup(() => { current = false; });
      const id = accountId.value;
      try {
        const { bitcoinAddressUse, nextUnusedBitcoinIndex, surelyWatchedDepth } = await import('@/chains/bitcoin/bitcoinAddressUse');
        if (!current) return;
        const use = bitcoinAddressUse(
          key,
          (walletStore.transactions ?? []) as unknown as Parameters<typeof bitcoinAddressUse>[1],
          ((walletStore.utxos ?? []) as Array<{ address?: string }>).map((utxo) => utxo?.address),
        );
        const watched = surelyWatchedDepth(use.used);
        const receive: string[] = [];
        for (const [address, at] of Object.entries(use.derivationMap)) if (at.chain === 0 && at.index < watched[0]) receive[at.index] = address;
        derived.value = { account: id, addresses: { ...use, watched, receive, nextReceive: nextUnusedBitcoinIndex(0, use.used, watched[0]) } };
      } catch (error) {
        console.error('Failed to derive Bitcoin addresses:', error);
        if (current) derived.value = null;
      }
    },
    { immediate: true },
  );

  return computed(() => (derived.value && derived.value.account === accountId.value ? derived.value.addresses : null));
}
