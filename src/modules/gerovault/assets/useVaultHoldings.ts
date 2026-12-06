/**
 * The vault's holdings with market data (GV-96): its chain read, the metadata of what it holds
 * (useVaultAssetMeta), the market's prices (the same useMarketData feed as the dashboard), and a
 * floor per NFT collection. Prices that fail leave every amount exact and every value unknown.
 */
import { computed, ref, watch, type Ref } from 'vue';
import marketApi from '@/api/market-api';
import { useMarketData } from '@/modules/market/composables/useMarketData';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { HoldingContext, RegistryToken } from '@/shared/utils/holdingRow';
import { priceStore } from '@/stores/priceStore';
import { tokenMetadataStore } from '@/stores/tokenMetadataStore';
import { walletStore } from '@/stores/walletStore';
import { Blockchain, Network } from '@/models/types';
import { debugLog } from '@/utils/debug';
import type { VaultBalance } from '@/modules/gerovault/detail/balance';
import { useVaultAssetMeta } from './vaultAssetMeta';
import { vaultHoldings, vaultValueTotals } from './vaultHoldings';

/** A floor is read again after this long. */
const FLOOR_FRESH_MS = 10 * 60_000;
/** A failed floor read is retried no sooner than this. */
const FLOOR_RETRY_MS = 60_000;

/** Floor per policy, in lovelace, or null when the market has none. Shared across vaults. */
const floors = new Map<string, { value: number | null; at: number; failed: boolean }>();
const floorReads = new Map<string, Promise<void>>();

function floorWanted(policyId: string, now: number): boolean {
  const known = floors.get(policyId);
  if (!known) return true;
  return now - known.at > (known.failed ? FLOOR_RETRY_MS : FLOOR_FRESH_MS);
}

async function readFloor(policyId: string): Promise<void> {
  try {
    const { floorPriceLovelace } = await marketApi.getNftFloorPrice(policyId);
    const value = typeof floorPriceLovelace === 'number' && Number.isFinite(floorPriceLovelace) && floorPriceLovelace > 0 ? floorPriceLovelace : null;
    floors.set(policyId, { value, at: Date.now(), failed: false });
  } catch (e) {
    debugLog('Vault assets: no floor for', policyId, e);
    floors.set(policyId, { value: null, at: Date.now(), failed: true });
  }
}

/** Test seam. */
export function resetVaultFloors(): void {
  floors.clear();
  floorReads.clear();
}

export function useVaultHoldings(balance: Ref<Pick<VaultBalance, 'lovelace' | 'assets'> | undefined>) {
  const { allTokens } = useMarketData();
  const { currencyName, currencyTicker } = useNativeCurrency();
  const { convertFiat, getCurrencySymbol } = useCurrencyConverter();
  const { t } = useTranslation();

  const { meta, resolving } = useVaultAssetMeta(() => balance.value?.assets.map(a => a.assetId) ?? []);

  const nativePriceUsd = computed(() => allTokens.value.find(token => token.unit === 'lovelace')?.price || 0);

  const holdings = computed(() => {
    const current = balance.value;
    if (!current) return null;
    const market = new Map(allTokens.value.map(token => [token.unit, token]));
    const registry = (tokenMetadataStore.tokens || {}) as Record<string, RegistryToken | undefined>;
    const context: HoldingContext = {
      marketToken: unit => market.get(unit),
      registryToken: unit => registry[unit],
      adaPriceUsd: priceStore.adaUsd?.lastPrice || 0,
      nativeName: currencyName.value,
      nativeTicker: currencyTicker.value,
      listedAdaName: t('nftMarket.holdings.listedAda'),
    };
    return vaultHoldings(current, meta.value, context);
  });

  const totals = computed(() => vaultValueTotals(holdings.value?.tokens ?? [], nativePriceUsd.value));

  /** Floors are a mainnet market: on a testnet no collection has one. */
  const onMainnet = computed(() => walletStore.loggedWallet?.chain === Blockchain.CARDANO && walletStore.loggedWallet?.network === Network.MAINNET);
  const floorVersion = ref(0);
  watch(() => (onMainnet.value ? holdings.value?.nfts.map(c => c.policyId) ?? [] : []), (policies) => {
    const now = Date.now();
    for (const policyId of policies) {
      if (!floorWanted(policyId, now) || floorReads.has(policyId)) continue;
      const read = readFloor(policyId).finally(() => {
        floorReads.delete(policyId);
        floorVersion.value++;
      });
      floorReads.set(policyId, read);
    }
  }, { immediate: true });

  /** The floor of a collection in lovelace, or null when the market has none (or none yet). */
  function floorOf(policyId: string): number | null {
    void floorVersion.value;
    return floors.get(policyId)?.value ?? null;
  }

  /** The wallet's Hide balances, as the dashboard reads it. */
  const hideBalances = computed(() => walletStore.config?.hideBalances || false);

  return { holdings, totals, meta, resolving, nativePriceUsd, floorOf, hideBalances, convertFiat, currencySymbol: getCurrencySymbol };
}
