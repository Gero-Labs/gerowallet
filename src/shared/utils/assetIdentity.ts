import { Buffer } from 'buffer';
import { Cardano } from '@cardano-sdk/core';

/** The CIP-14 fingerprint of a unit (policy id + hex asset name), or the unit itself when it is not one. */
export function assetFingerprint(unit: string): string {
  try {
    const id = Cardano.AssetId(unit);
    return String(Cardano.AssetFingerprint.fromParts(Cardano.AssetId.getPolicyId(id), Cardano.AssetId.getAssetName(id)));
  } catch {
    return unit;
  }
}

interface RegistryToken { name?: unknown; ticker?: unknown; verified?: unknown }

/** Invisible and bidirectional characters, which can sit inside a name unseen. */
const INVISIBLE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;
const normalize = (name: unknown): string =>
  typeof name === 'string' ? name.normalize('NFKC').replace(INVISIBLE, '').trim().toLowerCase() : '';

/** The name in the unit's own asset name, its CIP-67 label (`0…0`, 4 bytes) dropped. */
function nameInUnit(unit: string): string {
  const hex = unit.slice(56);
  const bare = hex.length > 8 && hex[0] === '0' && hex[7] === '0' ? hex.slice(8) : hex;
  return Buffer.from(bare, 'hex').toString('utf8');
}

/**
 * The verified token whose name or ticker this asset carries without being it, or null. Anyone can
 * mint a token called USDM; only the policy tells them apart. `label` is the name on screen, and the
 * unit's own name is checked too, for a screen that shows no name.
 */
export function lookalikeOf(unit: string, label: string, registry: Readonly<Record<string, unknown>>): string | null {
  const own = registry[unit] as RegistryToken | undefined;
  if (own?.verified === true) return null;
  const names = new Set([normalize(label), normalize(nameInUnit(unit))].filter(Boolean));
  for (const token of Object.values(registry) as (RegistryToken | undefined)[]) {
    if (token?.verified !== true) continue;
    for (const known of [token.ticker, token.name]) {
      if (names.has(normalize(known))) return String(known);
    }
  }
  return null;
}
