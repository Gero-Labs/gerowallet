import { computed, ref, shallowRef } from 'vue';
import { Api } from '@/api/api';
import { Network } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { adaPriceUsd } from '@/shared/utils/adaDisplay';
import { displayCurrencyOf, displayCurrencySymbol, type DisplayCurrency } from '@/shared/utils/displayCurrency';

/**
 * After a failed read, or an answer without the chosen currency, amounts keep the rates they have (USD
 * without one); asked again no sooner than this.
 */
const RETRY_AFTER_MS = 60_000;
/** The backend holds the daily table for 4 hours, so a page left open asks again after as long. */
const REFRESH_AFTER_MS = 4 * 60 * 60_000;

/** Units per 1 USD, by lower-case code, as the backend answers them; empty until the first answer. */
const rates = shallowRef<Record<string, number>>({});
const loading = ref(false);
const error = ref<string | null>(null);
// Plain values: convertFiat runs inside computeds, which must not re-run when a request starts or fails.
let pending: Promise<void> | null = null;
let nextRequestAt = 0;

const usable = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

/** Units of a currency per 1 USD, or 0 while unknown. ADA has a live price; the daily table stands in. */
function rateOf(currency: DisplayCurrency, table = rates.value): number {
  if (currency === 'usd') return 1;
  if (currency === 'ada') {
    const price = adaPriceUsd();
    if (price > 0) return 1 / price;
  }
  const rate = table[currency];
  return usable(rate) ? rate : 0;
}

/** ADA/USD for every conversion between the two: the live price, else the daily table's; 0 while unknown. */
const adaUsdPrice = computed(() => {
  const adaPerUsd = rateOf('ada');
  return adaPerUsd > 0 ? 1 / adaPerUsd : 0;
});
/** 0 while unknown: a caller must not show a USD figure as EUR. */
const usdToEurRate = computed(() => rateOf('eur'));
const currentCurrency = computed<DisplayCurrency>(() => displayCurrencyOf(walletStore.config?.currency));
/**
 * The currency amounts are really in: the chosen one once its rate is known, USD until then. A
 * dollar figure must never carry another currency's symbol (a yen amount would be 160 times off).
 */
const shownCurrency = computed<DisplayCurrency>(() => (rateOf(currentCurrency.value) > 0 ? currentCurrency.value : 'usd'));
const shouldConvert = computed(() => shownCurrency.value !== 'usd');

export interface SecondFiat {
  code: DisplayCurrency;
  symbol: string;
  /** Units per 1 USD. */
  rate: number;
}

/**
 * The fiat the portfolio chart and the token drawer offer next to USD: the chosen one, else EUR.
 * Null while its rate is unknown: there is then nothing to offer but USD.
 */
const secondFiat = computed<SecondFiat | null>(() => {
  const chosen = shownCurrency.value;
  const code = chosen === 'usd' || chosen === 'ada' ? 'eur' : chosen;
  const rate = rateOf(code);
  return rate > 0 ? { code, symbol: displayCurrencySymbol(code), rate } : null;
});

async function requestRates(wallet: NonNullable<typeof walletStore.loggedWallet>): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    const answer: unknown = await new Api(wallet, wallet.provider).fetchFiatRates();
    const known = Object.entries(answer && typeof answer === 'object' ? answer : {}).filter(([, rate]) => usable(rate));
    if (!known.length) throw new Error('No exchange rates in the answer');
    // Keep old rates for display, but only the new answer can extend the refresh interval.
    const received = Object.fromEntries(known) as Record<string, number>;
    rates.value = { ...rates.value, ...received };
    nextRequestAt = Date.now() + (rateOf(currentCurrency.value, received) > 0 ? REFRESH_AFTER_MS : RETRY_AFTER_MS);
  } catch {
    error.value = 'Failed to load current exchange rate';
    nextRequestAt = Date.now() + RETRY_AFTER_MS;
  } finally {
    loading.value = false;
    pending = null;
  }
}

export function useCurrencyConverter() {
  const loadExchangeRate = async (): Promise<void> => {
    if (walletStore.loggedWallet?.network === Network.MUSASHI) return;
    if (pending) return pending;
    if (Date.now() < nextRequestAt || !walletStore.loggedWallet) return;
    pending = requestRates(walletStore.loggedWallet);
    await pending;
  };

  /** A USD amount in the shown currency; `toEur` converts to EUR whatever the setting (0 while unknown). */
  const convertFiat = (usdAmount: number, toEur: boolean = false): number => {
    if (!usdAmount) return 0;
    const currency = toEur ? 'eur' : currentCurrency.value;
    if (currency !== 'usd' && Date.now() >= nextRequestAt) void loadExchangeRate();
    return usdAmount * (toEur ? usdToEurRate.value : rateOf(shownCurrency.value));
  };

  const getCurrencySymbol = (): string => displayCurrencySymbol(shownCurrency.value);

  /** Ask for the rates again at the next conversion; the known ones stay in use meanwhile. */
  const resetRateLoaded = () => {
    nextRequestAt = 0;
  };

  const forceReloadRate = async () => {
    resetRateLoaded();
    await loadExchangeRate();
  };

  return {
    convertFiat,
    usdToEurRate,
    adaUsdPrice,
    secondFiat,
    loading,
    error,
    loadExchangeRate,
    currentCurrency,
    shownCurrency,
    shouldConvert,
    getCurrencySymbol,
    resetRateLoaded,
    forceReloadRate,
  };
}
