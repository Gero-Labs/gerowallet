/**
 * A vault's holdings, valued the way the dashboard values a wallet's (GV-96): the same holdingRow()
 * per asset, the same split between tokens and NFTs as the wallet's asset sync, and NFTs grouped by
 * policy. Pure: the composable (useVaultHoldings) feeds it the chain read, the metadata and the
 * market data. Nothing here is used to build or sign.
 */
import type { MarketToken } from '@/modules/market/composables/useMarketData';
import { holdingRow, sortHoldings, type HoldingContext } from '@/shared/utils/holdingRow';
import type { VaultBalance } from '@/modules/gerovault/detail/balance';
import type { VaultAssetMeta } from './vaultAssetMeta';

/** The ADA Handle policy (mainnet): an NFT under it is a handle that points at whoever holds it. */
export const ADA_HANDLE_POLICY_ID = 'f0ff48bbb7bbe9d59a40f1ce90e9e9d0ff5002ec48f232b49ca0fb9a';

export interface VaultNft {
  readonly unit: string;
  readonly policyId: string;
  readonly assetNameHex: string;
  readonly name: string;
  readonly image?: string;
  readonly quantity: bigint;
  readonly isScam: boolean;
}

export interface VaultNftCollection {
  readonly policyId: string;
  /** What the NFTs' own metadata call their collection; undefined when none says. */
  readonly name?: string;
  readonly isHandle: boolean;
  readonly items: readonly VaultNft[];
  /** NFTs held (an NFT held in quantity counts once per unit). */
  readonly count: number;
}

export interface VaultHoldings {
  /** ADA first, then tokens by value. */
  readonly tokens: readonly MarketToken[];
  readonly nfts: readonly VaultNftCollection[];
  readonly nftCount: number;
}

/**
 * The wallet's asset sync rule (walletBg `isCollectible`): fungibility, not metadata, decides. An
 * asset held in quantity above 1 is a token; a single unit is an NFT unless the token registry
 * describes it.
 */
export function isVaultNft(quantity: bigint, meta: VaultAssetMeta | undefined): boolean {
  if (quantity > 1n) return false;
  return !meta?.registry;
}

export function vaultHoldings(
  balance: Pick<VaultBalance, 'lovelace' | 'assets'>,
  meta: ReadonlyMap<string, VaultAssetMeta>,
  context: HoldingContext,
): VaultHoldings {
  const rows: MarketToken[] = [];
  const ada = holdingRow({
    unit: 'lovelace',
    token: { quantity: balance.lovelace.toString(), policy_id: '', name: context.nativeName, metadata: { name: context.nativeName, ticker: context.nativeTicker, decimals: 6 } },
  }, context);
  if (ada) rows.push(ada);

  const collections = new Map<string, VaultNft[]>();
  for (const asset of balance.assets) {
    const info = meta.get(asset.assetId);
    if (isVaultNft(asset.quantity, info)) {
      const items = collections.get(asset.policyId) ?? [];
      items.push({
        unit: asset.assetId,
        policyId: asset.policyId,
        assetNameHex: asset.assetName,
        name: info?.name ?? asset.assetId.slice(0, 16) + '...',
        ...(info?.image ? { image: info.image } : {}),
        quantity: asset.quantity,
        isScam: info?.isScam ?? false,
      });
      collections.set(asset.policyId, items);
      continue;
    }
    const row = holdingRow({
      unit: asset.assetId,
      token: {
        quantity: asset.quantity.toString(),
        policy_id: asset.policyId,
        name: info?.name,
        ...(info?.image ? { img: info.image } : {}),
        isScam: info?.isScam ?? false,
        ...(info?.registry ? { metadata: { ...(info.ticker ? { ticker: info.ticker } : {}), ...(info.decimals !== undefined ? { decimals: info.decimals } : {}) } } : {}),
      },
    }, context);
    if (row) rows.push(row);
  }

  const nfts: VaultNftCollection[] = [...collections.entries()].map(([policyId, items]) => {
    items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const name = items.map(item => meta.get(item.unit)?.collection).find(Boolean);
    return { policyId, ...(name ? { name } : {}), isHandle: policyId === ADA_HANDLE_POLICY_ID, items, count: items.length };
  });
  nfts.sort((a, b) => b.count - a.count || (a.name ?? '').localeCompare(b.name ?? '') || a.policyId.localeCompare(b.policyId));

  return { tokens: sortHoldings(rows), nfts, nftCount: nfts.reduce((sum, c) => sum + c.count, 0) };
}

export interface VaultValueTotals {
  /** USD value of every priced token, ADA included. NFT floors are never added. */
  readonly usd: number;
  /** The same in ADA, at the market's ADA price; null without one. */
  readonly ada: number | null;
  /** The total's change over 24 hours, in USD and percent; null without prices. */
  readonly change24hUsd: number | null;
  readonly change24hPercent: number | null;
  /** Tokens left out of the total because nothing prices them. */
  readonly unpriced: number;
  /** Whether any price was known: without one every value is unknown, not zero. */
  readonly priced: boolean;
}

export function vaultValueTotals(tokens: readonly MarketToken[], nativePriceUsd: number): VaultValueTotals {
  let usd = 0;
  let before = 0;
  let unpriced = 0;
  let priced = false;
  for (const row of tokens) {
    if (!row.price) {
      if (!row.isNative) unpriced++;
      continue;
    }
    priced = true;
    const value = row.value ?? 0;
    usd += value;
    const change = row.change24h || 0;
    before += change > -100 ? value / (1 + change / 100) : value;
  }
  if (!priced) return { usd: 0, ada: null, change24hUsd: null, change24hPercent: null, unpriced, priced };
  const change24hUsd = usd - before;
  return {
    usd,
    ada: nativePriceUsd > 0 ? usd / nativePriceUsd : null,
    change24hUsd,
    change24hPercent: before > 0 ? (change24hUsd / before) * 100 : null,
    unpriced,
    priced,
  };
}
