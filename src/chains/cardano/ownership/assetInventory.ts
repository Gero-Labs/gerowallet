// Pinned public data for the browser prover. The classic guard uses the same
// cache name and paths. No caller supplies a URL, cache key or asset version.
export const OWNERSHIP_CACHE = 'gero-ownership-mainnet-8471106-6eff-v1';
export const OWNERSHIP_ASSET_BASE = 'https://proof-assets.reclaim-proof.com/proof-assets/mainnet-8471106-6eff/';
export const OWNERSHIP_ASSET_BYTES = 101185815 + 1065962731;
export const OWNERSHIP_FILES = [
  { path: 'ownership-destination.ccs', size: 101185815 },
  ...Array.from({ length: 64 }, (_, index) => ({
    path: 'ownership.pk.part' + String(index).padStart(4, '0'),
    size: index === 63 ? 8998123 : 16777216,
  })),
];

export interface OwnershipAssetProgress {
  phase: 'checking' | 'downloading';
  completed: number;
  total: number;
}

// A quick inventory for the UI. Authorization must still wait for a full
// integrity check of every cached response in the preparation worker.
export async function hasOwnershipAssets(partial = false): Promise<boolean> {
  try {
    if (!await caches.has(OWNERSHIP_CACHE)) return false;
    const cache = await caches.open(OWNERSHIP_CACHE);
    const urls = new Set((await cache.keys()).map(request => request.url));
    const cached = (file: typeof OWNERSHIP_FILES[number]) => urls.has(OWNERSHIP_ASSET_BASE + file.path);
    return partial ? OWNERSHIP_FILES.some(cached) : OWNERSHIP_FILES.every(cached);
  } catch {
    return false;
  }
}

export async function clearOwnershipAssets(): Promise<void> {
  await caches.delete(OWNERSHIP_CACHE);
}
