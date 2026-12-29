import { computed } from 'vue';
import { Buffer } from 'buffer';
import { useTranslation } from '@/shared/composables/useTranslation';
import { tokenMetadataStore } from '@/stores/tokenMetadataStore';

export interface ApprovalAssetInfo {
  name: string;
  decimals: number;
}

interface HeldToken { metadata?: { ticker?: string; name?: string; decimals?: number } }
interface RegistryToken { name?: unknown; ticker?: unknown; decimals?: unknown; verified?: unknown }
interface HeldCollection { items?: { unit?: string; name?: string }[] }

/** The parts of the wallet store the names come from. */
export interface ApprovalAssetSource {
  tokens?: unknown;
  programmableTokens?: unknown;
  collections?: unknown;
}

/** A "name" that is only an unresolved hex asset name (a metadata cache miss). */
const looksLikeHex = (name: string): boolean => name.length >= 6 && /^[0-9a-f]+$/i.test(name);

/**
 * The printable ASCII text in a hex asset name, or null. A CIP-67 label (`0…0`, 4 bytes, as on
 * USDM) is dropped first.
 */
function decodeAssetName(assetNameHex: string): string | null {
  const labelled = assetNameHex.length > 8 && assetNameHex[0] === '0' && assetNameHex[7] === '0';
  for (const hex of labelled ? [assetNameHex.slice(8), assetNameHex] : [assetNameHex]) {
    const decoded = Buffer.from(hex, 'hex').toString('utf8');
    if (/^[\x20-\x7e]+$/.test(decoded) && decoded.trim()) return decoded;
  }
  return null;
}

function heldAssets(source: ApprovalAssetSource): Map<string, ApprovalAssetInfo> {
  const map = new Map<string, ApprovalAssetInfo>();
  // CIP-113 holdings live in a map of their own, and need their decimals as much as the rest.
  for (const held of [source.tokens, source.programmableTokens]) {
    for (const [unit, token] of Object.entries((held ?? {}) as Record<string, HeldToken | undefined>)) {
      const name = [token?.metadata?.ticker, token?.metadata?.name].find((n) => !!n && !looksLikeHex(n));
      const decimals = token?.metadata?.decimals;
      if (name) map.set(unit, { name, decimals: typeof decimals === 'number' ? decimals : 0 });
    }
  }
  for (const collection of Object.values((source.collections ?? {}) as Record<string, HeldCollection | undefined>)) {
    for (const item of collection?.items ?? []) {
      if (item.unit && item.name && !looksLikeHex(item.name)) map.set(item.unit, { name: item.name, decimals: 0 });
    }
  }
  return map;
}

/**
 * The registry's entry for exactly this unit, when verified: a token the wallet does not hold yet
 * (what a swap pays out) would otherwise show its raw amount beside its name, 10^decimals too large.
 */
function verifiedAsset(unit: string): ApprovalAssetInfo | null {
  const token = (tokenMetadataStore.tokens as Record<string, RegistryToken | undefined>)[unit];
  const decimals = token?.decimals;
  if (token?.verified !== true || typeof decimals !== 'number' || !Number.isInteger(decimals) || decimals < 0) return null;
  const name = [token.ticker, token.name].find((n): n is string => typeof n === 'string' && !!n && !looksLikeHex(n));
  return name ? { name, decimals } : null;
}

/**
 * The name and decimals of each asset in a dApp signing approval, the same in the side panel and
 * the popup: what the wallet holds, then the verified registry, then the text in the asset name,
 * then "Unknown token". Never raw hex. The name is the minter's choice, so show it with `AssetIdentity`.
 */
export function useApprovalAssetInfo(source: () => ApprovalAssetSource): (unit: string) => ApprovalAssetInfo {
  const { t } = useTranslation();
  const held = computed(() => heldAssets(source()));

  return (unit) => {
    const known = held.value.get(unit) ?? verifiedAsset(unit);
    if (known) return known;

    const decoded = decodeAssetName(unit.slice(56));
    if (decoded && looksLikeHex(decoded)) {
      // Some backends hex-encode the asset name twice: the decoded text is then the real one.
      const recovered = held.value.get(unit.slice(0, 56) + decoded);
      if (recovered) return recovered;
      const inner = decodeAssetName(decoded);
      if (inner && !looksLikeHex(inner)) return { name: inner, decimals: 0 };
    }
    return { name: decoded ?? t('midnight.unknownToken'), decimals: 0 };
  };
}
