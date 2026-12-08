/**
 * Shared holdings valuation — the ONE place wallet balances × market prices
 * become a portfolio value.
 *
 * WHY: the dashboard (PortfolioPage) and mini-Gero (sidepanel BalanceSection)
 * each computed their own total and drifted: the sidepanel copy lacked the
 * token-registry price fallback, so any token priced only there silently dropped
 * out of the sidepanel's number (user-visible: ₳22,421 on the dashboard vs
 * ₳22,411 in mini-Gero). House rule: mini-Gero must mirror the dashboard's
 * exact logic — so both now consume THIS composable.
 *
 * Each row comes from holdingRow() (shared with a vault's Assets tab, GV-96). The valuation logic was extracted verbatim from PortfolioPage.myHoldings /
 * currentPortfolioValues (including their two deliberately-different ADA
 * price expressions). P&L enrichment stays with consumers — it's a
 * mainnet-Cardano page concern, not part of valuation.
 */
import { computed, toRefs } from 'vue';
import { holdingRow, sortHoldings, type HoldingContext, type RegistryToken } from '@/shared/utils/holdingRow';
import { walletStore, totalProgrammableLockedLovelace, totalListedLockedLovelace } from '@/stores/walletStore';
import { priceStore } from '@/stores/priceStore';
import { tokenMetadataStore } from '@/stores/tokenMetadataStore';
import { getBalance } from '@/chrome/serialization';
import type { Cardano } from '@cardano-sdk/core';
import { useMarketData, type MarketToken } from '@/modules/market/composables/useMarketData';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { useTranslation } from '@/shared/composables/useTranslation';

export function useHoldingsValuation() {
  const { utxos, collateral, tokens: walletTokens, programmableTokens } = toRefs(walletStore);
  const { allTokens } = useMarketData();
  const { usdToEurRate } = useCurrencyConverter();
  const { currencyName: nativeCurrencyName, currencyTicker: nativeCurrencyTicker } = useNativeCurrency();
  const { t } = useTranslation();

  /** ADA (or native) balance from the UTxO set, in whole coins. */
  const adaBalance = computed(() => {
    // walletStore.utxos is a Cardano/Bitcoin union; this valuation only runs
    // for Cardano-family chains (Midnight/Bitcoin render their own views).
    return Number(getBalance(utxos.value as Cardano.Utxo[], collateral.value as Cardano.Utxo).coin().toString()) / 1000000;
  });

  /**
   * Native price used for the USD→ADA conversion of TOTALS
   * (market-API lovelace price first — same source as holdings rows).
   */
  const nativePriceUsd = computed(() => {
    const marketAdaPrice = allTokens.value.find(t => t.unit === 'lovelace')?.price;
    return marketAdaPrice || 0;
  });

  /**
   * Holdings rows: wallet tokens enriched with market data. Valuation only —
   * P&L fields are left null for consumers that need them (PortfolioPage).
   */
  const holdings = computed<MarketToken[]>(() => {
    const tokens = walletTokens.value || {};
    const adaPriceUsd = priceStore.adaUsd?.lastPrice || 0;
    const dhTokens = tokenMetadataStore.tokens || {};
    const rows: MarketToken[] = [];

    // Programmable tokens live in their own store map so nothing that selects
    // transaction inputs can reach them; merged here because this composable is the
    // one place both the dashboard and mini-Gero read holdings from.
    type HoldingEntry = [string, { quantity?: number | string; amount?: string; name?: string; policy_id?: string; metadata?: { name?: string; ticker?: string; decimals?: number } }, boolean, boolean?];
    const entries: HoldingEntry[] = [
      ...Object.entries(tokens).map(([unit, token]) => [unit, token, false] as HoldingEntry),
      ...Object.entries(programmableTokens.value || {}).map(([unit, token]) => [unit, token, true] as HoldingEntry),
    ];

    // ADA riding along in the programmable UTxOs. It is the user's, but Gero cannot
    // spend it, so it gets its own locked row instead of joining adaBalance, keyed apart
    // from the spendable row via tokenRowKey() ('lovelace#locked'). Unlike locked CIP-113
    // tokens, this row keeps its real price and counts toward totals — see below. Both
    // owner conventions (stake key and payment key) land in this one row.
    const lockedLovelace = Number(totalProgrammableLockedLovelace());
    if (lockedLovelace > 0) {
      entries.push(['lovelace', {
        quantity: lockedLovelace,
        name: nativeCurrencyName.value,
        metadata: { name: nativeCurrencyName.value, ticker: nativeCurrencyTicker.value, decimals: 6 },
      }, true] as HoldingEntry);
    }

    // ADA held by the wallet's own Gero listings (their deposits): the user's as well, and just
    // as unspendable until the listing is bought or cancelled. Its own row ('lovelace#listed'),
    // kept apart from the spendable row and from the CIP-113 one, at the native price.
    const listedLovelace = Number(totalListedLockedLovelace());
    if (listedLovelace > 0) {
      entries.push(['lovelace', {
        quantity: listedLovelace,
        name: nativeCurrencyName.value,
        metadata: { name: nativeCurrencyName.value, ticker: nativeCurrencyTicker.value, decimals: 6 },
      }, false, true] as HoldingEntry);
    }

    const context: HoldingContext = {
      marketToken: unit => allTokens.value.find(t => t.unit === unit),
      registryToken: unit => (dhTokens as Record<string, RegistryToken | undefined>)[unit],
      adaPriceUsd,
      nativeName: nativeCurrencyName.value,
      nativeTicker: nativeCurrencyTicker.value,
      listedAdaName: t('nftMarket.holdings.listedAda'),
    };
    entries.forEach(([unit, token, isProgrammable, isListed = false]: HoldingEntry) => {
      const row = holdingRow({ unit, token, isProgrammable, isListed }, context);
      if (row) rows.push(row);
    });

    return sortHoldings(rows);
  });

  /** Live portfolio totals derived from the holdings rows. */
  const totals = computed(() => {
    const totalUsd = holdings.value.reduce((sum, t) => sum + (t.value || 0), 0);
    const adaPriceUsd = nativePriceUsd.value;
    const totalAda = adaPriceUsd > 0 ? totalUsd / adaPriceUsd : adaBalance.value;
    const totalEur = totalUsd * usdToEurRate.value;
    return { ada: totalAda, usd: totalUsd, eur: totalEur };
  });

  return { holdings, totals, nativePriceUsd, adaBalance };
}
