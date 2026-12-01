/**
 * Names, tickers, decimals and pictures of the units a vault holds (GV-96). The vault's assets are
 * not the wallet's, so the wallet's stores have no metadata for them: they come from the call the
 * asset sync makes (`POST /api/assets/info`, a signed response), mapped by the resolver the rest of
 * the wallet uses (token registry, CIP-25, CIP-68, IPFS gateway rewriting), as the NFT market does
 * for listings it does not hold (useListingNftMeta).
 *
 * Every unit has a name at once (decoded from its hex asset name); the lookup then improves it. A
 * failed lookup keeps the decoded names and the unit is asked again the next time it is wanted.
 * What an issuer wrote is never the truth about an asset: screens show the policy ID beside it.
 */
import { ref, watch, type Ref } from 'vue';
import { chunkArray } from 'array-chunk-by-size';
import { Api } from '@/api/api';
import { collectionFieldOf } from '@/modules/market/utils/lookalike';
import { resolveAssetWithRow } from '@/shared/utils/resolver';
import { decimalsFromAssetInfo } from '@/shared/utils/verifiedDecimals';
import { walletStore } from '@/stores/walletStore';
import { debugLog } from '@/utils/debug';
import networks from '@/utils/networks';

export interface VaultAssetMeta {
  /** The resolver's display name: a registry ticker or name, NFT metadata name, or the decoded asset name. */
  readonly name: string;
  readonly ticker?: string;
  /** From the signed asset row (decimalsFromAssetInfo); undefined without a row. */
  readonly decimals?: number;
  readonly image?: string;
  /** The collection or project the NFT's own metadata names, if it does. */
  readonly collection?: string;
  /** The token registry (or CIP-68 333) describes it: a fungible token, whatever its quantity. */
  readonly registry: boolean;
  /** The policy is on the wallet's blacklist. */
  readonly isScam: boolean;
}

const ASSET_INFO_BATCH_BYTES = 4000;

/** Unit metadata is the same for every wallet. Per network, by unit. */
const metaByNetwork = new Map<string, Map<string, VaultAssetMeta>>();
/** Units whose lookup answered; the others hold only a decoded fallback and are asked again. */
const resolvedByNetwork = new Map<string, Set<string>>();

const mapOf = <T>(all: Map<string, T>, network: string, make: () => T): T => {
  let value = all.get(network);
  if (!value) all.set(network, (value = make()));
  return value;
};

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** What the resolver makes of a unit and its asset-info row. Never throws. */
export function describeVaultUnit(unit: string, row: unknown): VaultAssetMeta {
  try {
    const resolved = resolveAssetWithRow({ unit }, row) as {
      name?: string; img?: string; isScam?: boolean; onchain_metadata?: unknown;
      metadata?: { ticker?: unknown; decimals?: unknown } | null;
    };
    const metadata = resolved.metadata ?? undefined;
    // The signed asset row's decimals, read as the wallet's own Send reads them (verifiedDecimals):
    // a row with none states 0, no row states nothing.
    const decimals = decimalsFromAssetInfo(unit, row) ?? undefined;
    const ticker = asText(metadata?.ticker);
    const collection = asText(collectionFieldOf(resolved.onchain_metadata));
    return {
      name: asText(resolved.name) ?? unit.slice(0, 16) + '...',
      ...(ticker ? { ticker } : {}),
      ...(decimals !== undefined ? { decimals } : {}),
      ...(asText(resolved.img) ? { image: resolved.img } : {}),
      ...(collection ? { collection } : {}),
      registry: !!metadata,
      isScam: resolved.isScam === true,
    };
  } catch (e) {
    debugLog('Vault assets: could not read the metadata of', unit, e);
    return row === undefined ? { name: unit.slice(0, 16) + '...', registry: false, isScam: false } : describeVaultUnit(unit, undefined);
  }
}

/** Metadata for `units`, filled in as lookups answer. */
export function useVaultAssetMeta(units: () => readonly string[]): { meta: Ref<ReadonlyMap<string, VaultAssetMeta>>; resolving: Ref<boolean> } {
  const meta = ref<ReadonlyMap<string, VaultAssetMeta>>(new Map());
  const resolving = ref(false);

  const publish = (network: string) => { meta.value = new Map(mapOf(metaByNetwork, network, () => new Map())); };

  async function resolve(wanted: string[], chain: string, network: string): Promise<void> {
    const api = new Api({ chain, network }, networks.resolveDefaultProvider(chain, network));
    const batches: string[][] = chunkArray({ input: wanted, bytesSize: ASSET_INFO_BATCH_BYTES });
    resolving.value = true;
    try {
      await Promise.all(batches.map(async (batch) => {
        try {
          const { status, data } = await api.getAssetsInfo(batch);
          if (status !== 200 || !Array.isArray(data)) return;
          const rows = new Map<string, unknown>();
          for (const row of data) {
            if (typeof row?.asset === 'string') rows.set(row.asset, row);
          }
          const known = mapOf(metaByNetwork, network, () => new Map());
          const resolved = mapOf(resolvedByNetwork, network, () => new Set<string>());
          for (const unit of batch) {
            known.set(unit, describeVaultUnit(unit, rows.get(unit)));
            resolved.add(unit);
          }
          if (walletStore.loggedWallet?.network === network) publish(network);
        } catch (e) {
          debugLog('Vault assets: the metadata lookup failed, keeping the decoded names', e);
        }
      }));
    } finally {
      resolving.value = false;
    }
  }

  watch(
    () => [...units()],
    (wanted) => {
      const wallet = walletStore.loggedWallet;
      if (!wallet) return;
      const known = mapOf(metaByNetwork, wallet.network, () => new Map<string, VaultAssetMeta>());
      let seeded = false;
      for (const unit of wanted) {
        if (!known.has(unit)) {
          known.set(unit, describeVaultUnit(unit, undefined));
          seeded = true;
        }
      }
      if (seeded || meta.value.size === 0) publish(wallet.network);
      const resolved = mapOf(resolvedByNetwork, wallet.network, () => new Set<string>());
      const unresolved = wanted.filter((unit) => !resolved.has(unit));
      if (unresolved.length > 0) void resolve(unresolved, wallet.chain, wallet.network);
    },
    { immediate: true },
  );

  return { meta, resolving };
}

/** Test seam: forget every name and what was asked. */
export function resetVaultAssetMeta(): void {
  metaByNetwork.clear();
  resolvedByNetwork.clear();
}
