import { computed, ref, shallowRef } from 'vue';
import { Api } from '@/api/api';
import { walletStore } from '@/stores/walletStore';
import { adaPriceUsd } from '@/shared/utils/adaDisplay';
import { displayCurrencyOf, displayCurrencySymbol, type DisplayCurrency } from '@/shared/utils/displayCurrency';

/** After a failed read, amounts stay in USD and the rates are asked for again no sooner than this. */
const RETRY_AFTER_MS = 60_000;

/** Units per 1 USD, by lower-case code, as the backend answers them; empty until the first answer. */
const rates = shallowRef<Record<string, number>>({});
const loading = ref(false);
const error = ref<string | null>(null);
// Plain values: convertFiat runs inside computeds, which must not re-run when a request starts or fails.
let requested = false;
let retryAt = 0;

const usable = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

/** Units of a currency per 1 USD, or 0 while unknown. ADA has a live price; the daily table stands in. */
function rateOf(currency: DisplayCurrency): number {
  if (currency === 'usd') return 1;
  if (currency === 'ada') {
    const price = adaPriceUsd();
    if (price > 0) return 1 / price;
  }
  const rate = rates.value[currency];
  return usable(rate) ? rate : 0;
}

const usdToEurRate = computed(() => rateOf('eur') || 1);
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

/** The fiat the portfolio chart and the token drawer offer next to USD: the chosen one, else EUR. */
const secondFiat = computed<SecondFiat>(() => {
  const chosen = shownCurrency.value;
  const code = chosen === 'usd' || chosen === 'ada' ? 'eur' : chosen;
  return { code, symbol: displayCurrencySymbol(code), rate: code === 'eur' ? usdToEurRate.value : rateOf(code) };
});

export function useCurrencyConverter() {
  const loadExchangeRate = async () => {
    if (requested || Date.now() < retryAt) return;
    if (!walletStore.loggedWallet) return;

    requested = true;
    loading.value = true;
    error.value = null;

    try {
      const api = new Api(walletStore.loggedWallet, walletStore.loggedWallet.provider);
      const answer: unknown = await api.fetchFiatRates();
      const known = Object.entries(answer && typeof answer === 'object' ? answer : {}).filter(([, rate]) => usable(rate));
      if (!known.length) throw new Error('No exchange rates in the answer');
      rates.value = Object.fromEntries(known) as Record<string, number>;
    } catch {
      error.value = 'Failed to load current exchange rate';
      requested = false;
      retryAt = Date.now() + RETRY_AFTER_MS;
    } finally {
      loading.value = false;
    }
  };

  /** A USD amount in the shown currency; `toEur` converts to EUR whatever the setting. */
  const convertFiat = (usdAmount: number, toEur: boolean = false): number => {
    if (!usdAmount) return 0;
    const currency = toEur ? 'eur' : currentCurrency.value;
    if (currency !== 'usd' && !rates.value[currency]) void loadExchangeRate();
    return usdAmount * (toEur ? usdToEurRate.value : rateOf(shownCurrency.value));
  };

  const getCurrencySymbol = (): string => displayCurrencySymbol(shownCurrency.value);

  /** Ask for the rates again at the next conversion; the known ones stay in use meanwhile. */
  const resetRateLoaded = () => {
    requested = false;
    retryAt = 0;
  };

  const forceReloadRate = async () => {
    resetRateLoaded();
    await loadExchangeRate();
  };

  return {
    convertFiat,
    usdToEurRate,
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
