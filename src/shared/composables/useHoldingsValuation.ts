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
 * Each row comes from holdingRow() (shared with a vault's Assets tab, GV-96).
 * P&L enrichment stays with consumers.
 */
import { computed, toRefs } from 'vue';
import { holdingRow, sortHoldings, type HoldingContext, type HoldingInput, type RegistryToken } from '@/shared/utils/holdingRow';
import { stakedPartsByUnit, stakedLovelaceParts, stakedOnlyToken } from '@/shared/utils/dappStakedUnits';
import { walletStore, totalProgrammableLockedLovelace, totalListedLockedLovelace } from '@/stores/walletStore';
import { priceStore } from '@/stores/priceStore';
import { tokenMetadataStore } from '@/stores/tokenMetadataStore';
import { getBalance } from '@/chrome/serialization';
import type { Cardano } from '@cardano-sdk/core';
import { useMarketData, type MarketToken } from '@/modules/market/composables/useMarketData';
import { heldPricesWhileLoading, valuationAdaPrice } from '@/modules/market/utils/heldPrices';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { useTranslation } from '@/shared/composables/useTranslation';

export function useHoldingsValuation() {
  const { utxos, collateral, tokens: walletTokens, programmableTokens, dappStaked } = toRefs(walletStore);
  const { allTokens, getTokenByUnit } = useMarketData();
  const { usdToEurRate } = useCurrencyConverter();
  const { currencyName: nativeCurrencyName, currencyTicker: nativeCurrencyTicker } = useNativeCurrency();
  const { t } = useTranslation();

  // Until the price list arrives, the wallet's own units carry their last-known prices.
  const lastKnownHeldRows = computed(() =>
    heldPricesWhileLoading(allTokens.value, walletStore.loggedWallet?.stakeAddress));

  const availableLovelace = computed(() =>
    Number(getBalance(utxos.value as Cardano.Utxo[], collateral.value).coin()));
  const adaBalance = computed(() => availableLovelace.value / 1_000_000);

  // Price ADA and convert the portfolio back with the same quote. The worker's
  // ticker can be empty on reconnect or several ticks behind the market feed.
  const nativePriceUsd = computed(() =>
    valuationAdaPrice(getTokenByUnit('lovelace'), lastKnownHeldRows.value) || priceStore.adaUsd?.lastPrice || 0);

  /**
   * Holdings rows: wallet tokens enriched with market data. Valuation only —
   * P&L fields are left null for consumers that need them (PortfolioPage).
   */
  const holdings = computed<MarketToken[]>(() => {
    const tokens = walletTokens.value || {};
    const adaPriceUsd = nativePriceUsd.value;
    const dhTokens = tokenMetadataStore.tokens || {};
    const rows: MarketToken[] = [];

    // Programmable tokens live in their own store map so nothing that selects
    // transaction inputs can reach them; merged here because this composable is the
    // one place both the dashboard and mini-Gero read holdings from.
    const entries: HoldingInput[] = [
      ...Object.entries(tokens).map(([unit, token]) => ({ unit, token })),
      ...Object.entries(programmableTokens.value || {}).map(([unit, token]) => ({ unit, token, isProgrammable: true })),
    ];

    const nativeHolding = (quantity: number) => ({
      quantity,
      name: nativeCurrencyName.value,
      metadata: { name: nativeCurrencyName.value, ticker: nativeCurrencyTicker.value, decimals: 6 },
    });

    // The raw token map includes collateral and can arrive after the UTxOs.
    // Use the same spendable amount as the pinned ADA row and leave the store
    // untouched. Listed, locked and staked ADA are folded in separately below.
    if (Array.isArray(utxos.value?.[0])) {
      const native = entries.find(entry => entry.unit === 'lovelace' && !entry.isProgrammable);
      const quantity = availableLovelace.value;
      if (native) native.token = { ...native.token, quantity };
      else if (quantity > 0) entries.push({ unit: 'lovelace', token: nativeHolding(quantity) });
    }

    // Tokens and ADA staked in an allowlisted dApp are the user's but sit at the dApp's script: they
    // fold into the unit's spendable row (one row, available + staked, the parts kept apart; Send
    // and max size from walletStore.tokens and the UTxOs, which hold only the available part), or
    // make a plain row of their own when none is available. The staked ADA counts in the totals
    // through that row, at the native price. A CIP-113 row of the same unit stays its own row, and
    // so do the locked and listed ADA rows below.
    const stakedByUnit = stakedPartsByUnit(dappStaked.value);
    const stakedLovelace = stakedLovelaceParts(dappStaked.value);
    if (stakedLovelace.length > 0) stakedByUnit.set('lovelace', stakedLovelace);
    for (const entry of entries) {
      if (entry.isProgrammable) continue;
      const parts = stakedByUnit.get(entry.unit);
      if (!parts) continue;
      entry.stakedInDapps = parts;
      stakedByUnit.delete(entry.unit);
    }
    for (const [unit, parts] of stakedByUnit) {
      const token = unit === 'lovelace' ? nativeHolding(0) : stakedOnlyToken(unit);
      entries.push({ unit, token, stakedInDapps: parts });
    }

    // ADA riding along in the programmable UTxOs. It is the user's, but Gero cannot
    // spend it, so it gets its own locked row instead of joining adaBalance, keyed apart
    // from the spendable row via tokenRowKey() ('lovelace#locked'). Unlike locked CIP-113
    // tokens, this row keeps its real price and counts toward totals — see below. Both
    // owner conventions (stake key and payment key) land in this one row.
    const lockedLovelace = Number(totalProgrammableLockedLovelace());
    if (lockedLovelace > 0) {
      entries.push({ unit: 'lovelace', token: nativeHolding(lockedLovelace), isProgrammable: true });
    }

    // ADA held by the wallet's own Gero listings (their deposits): the user's as well, and just
    // as unspendable until the listing is bought or cancelled. Its own row ('lovelace#listed'),
    // kept apart from the spendable row and from the CIP-113 one, at the native price.
    const listedLovelace = Number(totalListedLockedLovelace());
    if (listedLovelace > 0) {
      entries.push({ unit: 'lovelace', token: nativeHolding(listedLovelace), isListed: true });
    }

    const context: HoldingContext = {
      marketToken: unit => getTokenByUnit(unit) ?? lastKnownHeldRows.value?.get(unit),
      registryToken: unit => (dhTokens as Record<string, RegistryToken | undefined>)[unit],
      adaPriceUsd,
      nativeName: nativeCurrencyName.value,
      nativeTicker: nativeCurrencyTicker.value,
      listedAdaName: t('nftMarket.holdings.listedAda'),
    };
    entries.forEach(entry => {
      const row = holdingRow(entry, context);
      if (row) rows.push(row);
    });

    return sortHoldings(rows);
  });

  /** Live portfolio totals derived from the holdings rows. */
  const totals = computed(() => {
    const totalUsd = holdings.value.reduce((sum, t) => sum + (t.value || 0), 0);
    const adaPriceUsd = nativePriceUsd.value;
    const totalAda = adaPriceUsd > 0
      ? totalUsd / adaPriceUsd
      : holdings.value.reduce((sum, row) => row.unit === 'lovelace' ? sum + row.balance : sum, 0);
    const totalEur = totalUsd * usdToEurRate.value;
    return { ada: totalAda, usd: totalUsd, eur: totalEur };
  });

  return { holdings, totals, nativePriceUsd, adaBalance };
}
