/**
 * One holdings row: an asset and its quantity, valued with the market data. The ONE rule the
 * dashboard, mini-Gero (through useHoldingsValuation) and a vault's Assets tab (GV-96) share, so a
 * vault holding the same tokens as a wallet shows the same prices, decimals and values.
 *
 * Moved verbatim from useHoldingsValuation's row loop; the comments below are its own.
 */
import type { MarketToken } from '@/modules/market/composables/useMarketData';
import { isRealFiAsset } from '@/modules/realfi/assets';
import { tokenRowKey } from '@/shared/utils/tokenRowKey';

/** What a holding carries: a wallet token record, or the same shape built from a vault's UTxOs. */
export interface HoldingToken {
  quantity?: number | string;
  amount?: string;
  name?: string;
  policy_id?: string;
  img?: string;
  isScam?: boolean;
  cip113Registered?: boolean;
  metadata?: { name?: string; ticker?: string; decimals?: number };
}

/** The token registry's entry for a unit (tokenMetadataStore). */
export interface RegistryToken {
  decimals?: number;
  price?: number;
  verified?: boolean;
  holders?: number | null;
  fingerprint?: string;
}

export interface HoldingContext {
  marketToken(unit: string): MarketToken | undefined;
  registryToken(unit: string): RegistryToken | undefined;
  /** USD per ADA from the price store. 0 when unknown. */
  adaPriceUsd: number;
  nativeName: string;
  nativeTicker: string;
  /** The name of the ADA row held by the wallet's own Gero listings. */
  listedAdaName: string;
}

/** A raw on-chain quantity of the unit staked in one dApp. */
export interface StakedPart {
  dappName: string;
  quantity: number;
}

export interface HoldingInput {
  unit: string;
  token: HoldingToken;
  isProgrammable?: boolean;
  isListed?: boolean;
  /** The ADA staked in one dApp deployment: its own row, named `name`, nothing of it spendable. */
  dappStakedAda?: { name: string; deploymentId: string; dappName: string };
  /** Raw quantities of this unit staked in dApps, folded into the row beside `token.quantity`
   *  (the available part, possibly 0). */
  stakedInDapps?: StakedPart[];
}

/** The row, or null for a holding of nothing. */
export function holdingRow(input: HoldingInput, context: HoldingContext): MarketToken | null {
  const { unit, token, isProgrammable = false, isListed = false, dappStakedAda } = input;
  const staked = (input.stakedInDapps ?? []).filter(part => Number.isFinite(part.quantity) && part.quantity > 0);
  const availableRaw = Number(token.quantity) > 0 ? Number(token.quantity) : 0;
  const stakedRaw = staked.reduce((sum, part) => sum + part.quantity, 0);
  if (staked.length === 0 && (!token.quantity || Number(token.quantity) <= 0)) return null;
  const isDappStaked = dappStakedAda !== undefined;

  // Find in market data for enrichment
  const marketToken = context.marketToken(unit);
  const dhToken = context.registryToken(unit);

  // Decimals: registry metadata first, then market/registry fallbacks —
  // on a fresh profile the wallet token can be built before the registry
  // cache exists, and pricing the raw quantity inflates the portfolio by
  // 10^decimals. The same value feeds `decimals` below so balance and
  // formatting can never disagree. When none of the three sources know
  // the decimals, fall back to 0 (raw units) but flag the row via
  // `decimalsUnknown` instead of silently presenting a wrong balance
  // (issue 1003).
  const decimalsResolved = token.metadata?.decimals ?? marketToken?.decimals ?? dhToken?.decimals;
  const decimals = decimalsResolved ?? 0;
  const toWhole = (raw: number) => (decimals > 0 ? raw / Math.pow(10, decimals) : raw);
  const rawQuantity = staked.length > 0 ? availableRaw + stakedRaw : Number(token.quantity);
  const quantity = toWhole(rawQuantity);

  // Price: prefer market API data, then token-registry fallback
  let priceUsd = marketToken?.price || 0;
  let priceAda = marketToken?.priceAda || 0;

  const isNativeToken = unit === 'lovelace' || token.policy_id === '';
  const cip113Registered = isProgrammable && !isNativeToken && token.cip113Registered === true;
  if (isNativeToken) {
    priceUsd = context.adaPriceUsd;
    priceAda = 1;
  } else if (!priceUsd && dhToken?.price) {
    priceAda = dhToken.price;
    priceUsd = priceAda * context.adaPriceUsd;
  }

  // Locked CIP-113 TOKENS stay unpriced: sitting at the programmable address is not
  // evidence the token is registered or legitimate (anyone can send an asset there),
  // so there is no price source worth trusting and a wrong one is worse than none.
  //
  // Locked ADA is different. It is the native currency at the native price, and it is
  // genuinely the user's — it just cannot be spent through Gero. Zeroing it would
  // understate what they hold, so it keeps its real price and counts toward the
  // portfolio total. Spendable figures are unaffected: `adaBalance` is derived from
  // walletStore.utxos, which programmable UTxOs never enter.
  if (isProgrammable && !isNativeToken) {
    priceUsd = 0;
    priceAda = 0;
  }

  const value = quantity * priceUsd;

  // The partition fields appear only on rows that have them, so every other row is unchanged.
  const partition: Partial<MarketToken> = {};
  if (isDappStaked) {
    partition.isDappStaked = true;
    partition.dappDeploymentId = dappStakedAda.deploymentId;
    partition.availableBalance = 0;
    // The whole row is staked in that dApp, so it carries the same chip as a token's staked part
    // (without it the row reads as a second spendable ADA row beside the real one).
    partition.stakedInDapps = [{ dappName: dappStakedAda.dappName, balance: quantity, value }];
  } else if (staked.length > 0) {
    partition.availableBalance = toWhole(availableRaw);
    partition.stakedInDapps = staked.map(part => {
      const balance = toWhole(part.quantity);
      return { dappName: part.dappName, balance, value: balance * priceUsd };
    });
  }

  return {
    unit,
    // The ADA in the wallet's own listings (or staked in a dApp) is a second ADA row beside the
    // spendable one: it says what it is, wherever a holdings row renders its name.
    name: dappStakedAda
      ? dappStakedAda.name
      : isListed
      ? context.listedAdaName
      : marketToken?.name || token.name || token.metadata?.name || (isNativeToken ? context.nativeName : unit),
    // The table renders `ticker` as the row label, so an empty one leaves a
    // nameless row. Tokens with no registry entry and no market data have none,
    // so fall back to the asset name resolveAsset() already decoded.
    ticker: marketToken?.ticker
      || token.metadata?.ticker
      || (isNativeToken ? context.nativeTicker : '')
      || token.name
      || '',
    img: marketToken?.img || token.img || '',
    // RealFi's USDrf/sUSDrf are canonical but new, so neither the market API nor
    // DexHunter vouches for them yet — without this, verified-only (the mainnet
    // default) hides a user's staked balance from their own portfolio.
    // A token locked at the PLB address under a policy the CIP-113 registry doesn't list is
    // shown as unverified whatever its metadata says (issue 1267).
    verified: isProgrammable && !isNativeToken && !cip113Registered
      ? false
      : (marketToken?.verified ?? dhToken?.verified ?? isNativeToken) || isRealFiAsset(unit),
    // Graduated snek.fun tokens are unverified but legit — carry the market
    // flag through so the verified-only filter exempts them and the snek
    // badge renders (mirrors the market list). Missing here = held snek
    // tokens silently stripped by verified-only.
    isSnekFun: marketToken?.isSnekFun ?? false,
    // Same for Solada graduates.
    isSolada: marketToken?.isSolada ?? false,
    // The issuer is winding it down (issue 1780): the row shows the badge and the notice.
    sunset: marketToken?.sunset ?? null,
    isProgrammable,
    isListed,
    cip113Registered,
    rowKey: tokenRowKey(unit, isProgrammable, isListed, dappStakedAda?.deploymentId),
    isScam: token.isScam ?? false,
    price: priceUsd,
    priceAda,
    priceEur: marketToken?.priceEur ?? 0,
    change1h: marketToken?.change1h || 0,
    change24h: marketToken?.change24h || 0,
    change7d: marketToken?.change7d || 0,
    change30d: marketToken?.change30d || 0,
    volume24h: marketToken?.volume24h || 0,
    volume7d: marketToken?.volume7d || 0,
    txnCount24h: marketToken?.txnCount24h ?? null,
    makerCount24h: marketToken?.makerCount24h ?? null,
    totalSupply: marketToken?.totalSupply ?? null,
    sparkline: marketToken?.sparkline ?? [],
    mcap: marketToken?.mcap ?? null,
    tvl: marketToken?.tvl || null,
    liquidity: marketToken?.liquidity || 0,
    holders: marketToken?.holders ?? dhToken?.holders ?? null,
    isNew: false,
    policyLocked: true,
    fingerprint: marketToken?.fingerprint || dhToken?.fingerprint || '',
    decimals,
    decimalsUnknown: !isNativeToken && decimalsResolved === undefined,
    balance: quantity,
    value,
    allocation: value,
    avgCostBasis: null,
    totalPnl: null,
    realizedPnl: null,
    unrealizedPnl: null,
    isNative: isNativeToken,
    ...partition,
  };
}

/** Native token pinned to top, then by value descending. Sorts in place and returns the array. */
export function sortHoldings(rows: MarketToken[]): MarketToken[] {
  rows.sort((a, b) => {
    if (a.unit === 'lovelace' || a.isNative) return -1;
    if (b.unit === 'lovelace' || b.isNative) return 1;
    return (b.value || 0) - (a.value || 0);
  });
  return rows;
}
