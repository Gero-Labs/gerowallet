/**
 * The Solana NFTs the logged account still holds, as the dashboard shows them: token NFTs
 * (Gero Sync's tokens) whose metadata Nexus confirmed, then the compressed and Core NFTs
 * Nexus's DAS index lists for the account. One reading for the Collectibles view and the
 * portfolio card's count, so both say the same.
 */
import { computed } from 'vue';
import { walletStore } from '@/stores/walletStore';
import { solanaNftCandidates, solanaNftCollections, type SolanaNft } from '@/chains/solana/solanaNfts';

export function useSolanaNfts() {
  const nfts = computed<SolanaNft[]>(() => {
    const known = walletStore.solanaNfts ?? {};
    const tokenNfts = solanaNftCandidates(walletStore.solana?.tokens).flatMap((mint) => (known[mint] ? [known[mint] as SolanaNft] : []));
    return [...tokenNfts, ...(walletStore.solanaAssets ?? [])];
  });
  const collections = computed(() => solanaNftCollections(nfts.value));
  const count = computed(() => nfts.value.length);
  return { nfts, collections, count };
}
