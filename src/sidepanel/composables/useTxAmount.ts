import { computed } from 'vue';
import { walletStore } from '@/stores/walletStore';
import { Blockchain } from '@/models/types';
import { TransactionType } from '@/chains/bitcoin/bitcoinTransactionParser';
import filters from '@/shared/utils/filters';
import { formatBtc } from '@/shared/utils/format';
import networks from '@/utils/networks';

type Units = number | string | bigint;

/**
 * Amounts of the rows in walletStore.transactions. Bitcoin records share that list and its `ada`
 * field with Cardano, but count satoshis: read as lovelace, 0.0025 BTC became "₳0.25".
 */
export function useTxAmount() {
  const isBitcoin = computed(() => walletStore.loggedWallet?.chain === Blockchain.BITCOIN);
  const ticker = computed(() =>
    networks.resolveCurrencyTicker(walletStore.loggedWallet?.chain ?? '', walletStore.loggedWallet?.network ?? ''));

  /** An amount without a sign, such as a fee. */
  function formatTxValue(units: Units): string {
    const value = Number(units);
    return isBitcoin.value ? `${formatBtc(Math.abs(value))} ${ticker.value}` : filters.toCurrency(value);
  }

  /** What a transaction moved. A Cardano send has no minus: its color tells it apart. */
  function formatTxAmount(units: Units): string {
    const value = Number(units);
    const minus = isBitcoin.value && value < 0 ? '−' : '';
    return `${value > 0 ? '+' : minus}${formatTxValue(value)}`;
  }

  /** A Bitcoin transfer between the wallet's own addresses: only the fee left it. */
  function isSelfTransfer(tx: object): boolean {
    return isBitcoin.value && (tx as { type?: unknown }).type === TransactionType.SELF;
  }

  return { isBitcoin, formatTxValue, formatTxAmount, isSelfTransfer };
}
