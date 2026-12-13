import { describe, expect, it } from 'vitest';
import type { MarketToken } from '@/modules/market/composables/useMarketData';
import { holdingRow, type HoldingContext } from '@/shared/utils/holdingRow';
import type { AssetAmount } from '@/modules/gerovault/detail/balance';
import { ADA_HANDLE_POLICY_ID, isVaultNft, vaultHoldings, vaultValueTotals } from './vaultHoldings';
import type { VaultAssetMeta } from './vaultAssetMeta';

const TOKEN_POLICY = 'aa'.repeat(28);
const NFT_POLICY = 'bb'.repeat(28);
const TOKEN_UNIT = `${TOKEN_POLICY}534e454b`;
const UNPRICED_UNIT = `${TOKEN_POLICY}4f505342`;
const NFT_UNIT = `${NFT_POLICY}4b657930313432`;
const HANDLE_UNIT = `${ADA_HANDLE_POLICY_ID}7472656173757279`;

const asset = (assetId: string, quantity: bigint): AssetAmount => ({
  assetId, policyId: assetId.slice(0, 56), assetName: assetId.slice(56), quantity,
});

const market = (over: Partial<MarketToken>): MarketToken => ({
  unit: '', name: '', ticker: '', img: '', verified: true, price: 0, priceAda: 0, priceEur: 0,
  change1h: 0, change24h: 0, change7d: 0, volume24h: 0, mcap: null, tvl: null, liquidity: 0,
  holders: null, isNew: false, policyLocked: true, fingerprint: '', decimals: 0, ...over,
});

function context(prices: MarketToken[], adaPriceUsd: number): HoldingContext {
  const byUnit = new Map(prices.map(p => [p.unit, p]));
  return {
    marketToken: unit => byUnit.get(unit),
    registryToken: () => undefined,
    adaPriceUsd,
    nativeName: 'Cardano',
    nativeTicker: 'ADA',
    listedAdaName: 'Listed ADA',
  };
}

const META = new Map<string, VaultAssetMeta>([
  [TOKEN_UNIT, { name: 'SNEK', ticker: 'SNEK', decimals: 0, registry: true, isScam: false }],
  [UNPRICED_UNIT, { name: 'OPSB', registry: false, isScam: false }],
  [NFT_UNIT, { name: 'Harbor Keys #0142', image: 'https://img/1', collection: 'Harbor Keys', registry: false, isScam: false }],
  [HANDLE_UNIT, { name: 'treasury', registry: false, isScam: false }],
]);

const BALANCE = {
  lovelace: 18_104_370_000n,
  assets: [asset(TOKEN_UNIT, 1_250_000n), asset(UNPRICED_UNIT, 5_000n), asset(NFT_UNIT, 1n), asset(HANDLE_UNIT, 1n)],
};

const PRICES = [
  market({ unit: 'lovelace', price: 0.452 }),
  market({ unit: TOKEN_UNIT, name: 'Snek', ticker: 'SNEK', price: 0.0021, priceAda: 0.0046, change24h: 6.4, decimals: 0 }),
];

describe('vaultHoldings', () => {
  it('values a token exactly as the wallet path does', () => {
    const ctx = context(PRICES, 0.452);
    const fromVault = vaultHoldings(BALANCE, META, ctx).tokens.find(r => r.unit === TOKEN_UNIT);
    // The wallet's own record for the same token, as the asset sync builds it.
    const fromWallet = holdingRow({
      unit: TOKEN_UNIT,
      token: { quantity: '1250000', policy_id: TOKEN_POLICY, name: 'SNEK', isScam: false, metadata: { ticker: 'SNEK', decimals: 0 } },
    }, ctx);
    expect(fromVault).toEqual(fromWallet);
    expect(fromVault?.value).toBeCloseTo(2625, 6);
  });

  it('puts ADA first, then tokens by value', () => {
    const rows = vaultHoldings(BALANCE, META, context(PRICES, 0.452)).tokens;
    expect(rows.map(r => r.unit)).toEqual(['lovelace', TOKEN_UNIT, UNPRICED_UNIT]);
    expect(rows[0].balance).toBeCloseTo(18_104.37, 6);
  });

  it('splits single unregistered assets into NFT collections, by policy', () => {
    const { nfts, nftCount } = vaultHoldings(BALANCE, META, context(PRICES, 0.452));
    expect(nftCount).toBe(2);
    const keys = nfts.find(c => c.policyId === NFT_POLICY);
    expect(keys).toMatchObject({ name: 'Harbor Keys', isHandle: false, count: 1 });
    expect(keys?.items[0]).toMatchObject({ unit: NFT_UNIT, name: 'Harbor Keys #0142', image: 'https://img/1' });
    expect(nfts.find(c => c.policyId === ADA_HANDLE_POLICY_ID)?.isHandle).toBe(true);
  });

  it('treats a registry token of quantity 1 as a token, and anything above 1 as a token', () => {
    expect(isVaultNft(1n, { name: 'x', registry: true, isScam: false })).toBe(false);
    expect(isVaultNft(2n, undefined)).toBe(false);
    expect(isVaultNft(1n, undefined)).toBe(true);
  });
});

describe('vaultValueTotals', () => {
  it('lists an unpriced token and leaves it out of the total', () => {
    const rows = vaultHoldings(BALANCE, META, context(PRICES, 0.452)).tokens;
    const totals = vaultValueTotals(rows, 0.452);
    expect(totals.unpriced).toBe(1);
    expect(totals.usd).toBeCloseTo(18_104.37 * 0.452 + 2625, 4);
    expect(totals.ada).toBeCloseTo(totals.usd / 0.452, 4);
    expect(totals.change24hPercent).toBeGreaterThan(0);
  });

  it('keeps exact amounts and no value when every price read failed', () => {
    const rows = vaultHoldings(BALANCE, META, context([], 0)).tokens;
    expect(rows.find(r => r.unit === TOKEN_UNIT)?.balance).toBe(1_250_000);
    expect(rows.every(r => !r.price)).toBe(true);
    expect(vaultValueTotals(rows, 0)).toMatchObject({ priced: false, ada: null, change24hUsd: null });
  });
});
