import { computed } from 'vue';
import { walletStore } from '@/stores/walletStore';
import { priceStore } from '@/stores/priceStore';
import { Blockchain } from '@/models/types';
import { SATS_PER_BTC } from '@/shared/utils/format';

/** The Bitcoin row's unit in the panel's token list. No token carries it. */
export const BITCOIN_UNIT = 'bitcoin';

/**
 * The open Bitcoin wallet's coins, valued as the dashboard's BitcoinBalanceCard does. They are in
 * walletStore.bitcoinBalance; everything that counts ADA (useHoldingsValuation, useAdaLovelace)
 * reads Cardano UTxOs and sees none of them.
 */
export function useBitcoinHolding() {
  const isBitcoin = computed(() => walletStore.loggedWallet?.chain === Blockchain.BITCOIN);
  /** Everything the wallet holds, unconfirmed coins included. */
  const sats = computed(() => (isBitcoin.value ? BigInt(walletStore.bitcoinBalance?.total ?? 0) : 0n));
  /** The part that cannot be sent yet. */
  const unconfirmedSats = computed(() =>
    (isBitcoin.value ? sats.value - BigInt(walletStore.bitcoinBalance?.available ?? 0) : 0n));
  /** 0 until the first price arrives. */
  const priceUsd = computed(() => priceStore.btcUsd?.lastPrice ?? 0);
  const change24h = computed(() => priceStore.btcUsd?.priceChangePercentage ?? null);
  const valueUsd = computed(() => (Number(sats.value) / SATS_PER_BTC) * priceUsd.value);

  return { isBitcoin, sats, unconfirmedSats, priceUsd, change24h, valueUsd };
}
