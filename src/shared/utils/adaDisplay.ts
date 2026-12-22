/**
 * ADA as the display currency: the price that turns a USD value into ADA, and whether the user
 * asked for plain ADA.
 */
import { shallowRef } from 'vue';
import { priceStore } from '@/stores/priceStore';
import { walletStore } from '@/stores/walletStore';

const marketPrice = shallowRef<() => number>(() => 0);

/**
 * useMarketData hands in its ADA price. A registration, not an import: that module loads the
 * exchange rates through useCurrencyConverter, which reads this file.
 */
export function provideMarketAdaPrice(read: () => number): void {
  marketPrice.value = read;
}

/**
 * ADA/USD, 0 while unknown. The market list's price first, as in useHoldingsValuation: token
 * values are priced with it, so dividing by the same quote gives an ADA holding back exactly.
 */
export function adaPriceUsd(): number {
  return marketPrice.value() || priceStore.adaUsd?.lastPrice || 0;
}

/** The user chose plain ADA: an amount already in ADA gets no second line with its value. */
export function showsPlainAda(): boolean {
  return walletStore.config?.currency === 'ada';
}
