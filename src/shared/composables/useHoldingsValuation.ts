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
import { holdingRow, sortHoldings, type HoldingContext, type HoldingInput, type RegistryToken, type StakedPart } from '@/shared/utils/holdingRow';
import { walletStore, totalProgrammableLockedLovelace, totalListedLockedLovelace } from '@/stores/walletStore';
import { priceStore } from '@/stores/priceStore';
import { tokenMetadataStore } from '@/stores/tokenMetadataStore';
import { getBalance } from '@/chrome/serialization';
import { cip68Label } from '@/shared/utils/resolver';
import type { Cardano } from '@cardano-sdk/core';
import { useMarketData, type MarketToken } from '@/modules/market/composables/useMarketData';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { useTranslation } from '@/shared/composables/useTranslation';

const ASSET_NAME_DECODER = new TextDecoder('utf-8', { fatal: true });

/** A staked-only unit has no wallet token record: its asset name as text when it is printable. */
function assetNameText(unit: string): string | undefined {
  const name = unit.slice(56);
  const hex = cip68Label(name) === null ? name : name.slice(8);
  if (!hex || hex.length % 2 !== 0) return undefined;
  try {
    const text = ASSET_NAME_DECODER.decode(Uint8Array.from(hex.match(/../g)!.map(b => parseInt(b, 16))));
    // eslint-disable-next-line no-control-regex
    return /^[^\u0000-\u001f\u007f]+$/.test(text) ? text : undefined;
  } catch {
    return undefined;
  }
}

export function useHoldingsValuation() {
  const { utxos, collateral, tokens: walletTokens, programmableTokens, dappStaked } = toRefs(walletStore);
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
    const entries: HoldingInput[] = [
      ...Object.entries(tokens).map(([unit, token]) => ({ unit, token })),
      ...Object.entries(programmableTokens.value || {}).map(([unit, token]) => ({ unit, token, isProgrammable: true })),
    ];

    // Tokens staked in an allowlisted dApp are the user's but sit at the dApp's script: they fold
    // into the unit's spendable row (one row, available + staked, the parts kept apart so Send
    // and max read only the available one), or make a plain row of their own when none is
    // available. A CIP-113 row of the same unit stays its own row.
    const stakedHoldings = Object.values(dappStaked.value || {});
    const stakedByUnit = new Map<string, StakedPart[]>();
    for (const holding of stakedHoldings) {
      for (const [unit, raw] of Object.entries(holding?.units || {})) {
        const quantity = Number(raw);
        if (unit === 'lovelace' || !Number.isFinite(quantity) || quantity <= 0) continue;
        const parts = stakedByUnit.get(unit) ?? [];
        parts.push({ dappName: holding.dappName, quantity });
        stakedByUnit.set(unit, parts);
      }
    }
    for (const entry of entries) {
      if (entry.isProgrammable) continue;
      const parts = stakedByUnit.get(entry.unit);
      if (!parts) continue;
      entry.stakedInDapps = parts;
      stakedByUnit.delete(entry.unit);
    }
    for (const [unit, parts] of stakedByUnit) {
      entries.push({ unit, token: { quantity: 0, policy_id: unit.slice(0, 56), name: assetNameText(unit) }, stakedInDapps: parts });
    }

    // ADA riding along in the programmable UTxOs. It is the user's, but Gero cannot
    // spend it, so it gets its own locked row instead of joining adaBalance, keyed apart
    // from the spendable row via tokenRowKey() ('lovelace#locked'). Unlike locked CIP-113
    // tokens, this row keeps its real price and counts toward totals — see below. Both
    // owner conventions (stake key and payment key) land in this one row.
    const lockedLovelace = Number(totalProgrammableLockedLovelace());
    const nativeHolding = (quantity: number) => ({
      quantity,
      name: nativeCurrencyName.value,
      metadata: { name: nativeCurrencyName.value, ticker: nativeCurrencyTicker.value, decimals: 6 },
    });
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

    // ADA staked in a dApp: the user's, not spendable until unstaked there. One row per dApp
    // ('lovelace#dapp:<deploymentId>'), at the native price, so it counts in the totals like the
    // two above.
    for (const [deploymentId, holding] of Object.entries(dappStaked.value || {})) {
      const lovelace = Number(holding?.lovelace);
      if (!Number.isFinite(lovelace) || lovelace <= 0) continue;
      entries.push({
        unit: 'lovelace',
        token: nativeHolding(lovelace),
        dappStakedAda: { name: t('dappStaked.adaRow', { dapp: holding.dappName }), deploymentId },
      });
    }

    const context: HoldingContext = {
      marketToken: unit => allTokens.value.find(t => t.unit === unit),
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
    const totalAda = adaPriceUsd > 0 ? totalUsd / adaPriceUsd : adaBalance.value;
    const totalEur = totalUsd * usdToEurRate.value;
    return { ada: totalAda, usd: totalUsd, eur: totalEur };
  });

  return { holdings, totals, nativePriceUsd, adaBalance };
}
