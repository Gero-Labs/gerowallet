/**
 * The tokens (not ADA) a wallet has staked in allowlisted dApps, by unit: one part per dApp, in
 * raw on-chain quantities (deployments of the same dApp summed). The one fold every holdings surface reads, so the dashboard rows
 * (useHoldingsValuation) and the side panel's token list (listedTokens) never disagree. The ADA
 * locked with the positions is `stakedLovelaceParts`.
 */
import type { DappStakedHoldings } from '@/chrome/dappStaked';
import type { StakedPart } from '@/shared/utils/holdingRow';
import { cip68Label, resolveAssetWithRow } from '@/shared/utils/resolver';
import { networkStore } from '@/stores/networkStore';
import { tokenMetadataStore } from '@/stores/tokenMetadataStore';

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

export function stakedPartsByUnit(holdings: DappStakedHoldings | null | undefined): Map<string, StakedPart[]> {
  const byUnit = new Map<string, StakedPart[]>();
  for (const holding of Object.values(holdings || {})) {
    for (const [unit, raw] of Object.entries(holding?.units || {})) {
      const quantity = Number(raw);
      if (unit === 'lovelace' || !Number.isFinite(quantity) || quantity <= 0) continue;
      // One part per dApp: two deployments of the same dApp add up, so a row never names it twice.
      const parts = byUnit.get(unit) ?? [];
      addPart(parts, holding.dappName, quantity);
      byUnit.set(unit, parts);
    }
  }
  return byUnit;
}

/** One part per dApp, adding up a dApp's deployments, the order of first appearance kept. */
function addPart(parts: StakedPart[], dappName: string, quantity: number): void {
  const same = parts.find(part => part.dappName === dappName);
  if (same) same.quantity += quantity;
  else parts.push({ dappName, quantity });
}

/**
 * The lovelace locked with the wallet's dApp staking positions, one part per dApp (deployments of
 * the same dApp summed), in lovelace. Folded into the spendable ADA row as a token's staked parts
 * fold into its row.
 */
export function stakedLovelaceParts(holdings: DappStakedHoldings | null | undefined): StakedPart[] {
  const parts: StakedPart[] = [];
  for (const holding of Object.values(holdings || {})) {
    const quantity = Number(holding?.lovelace);
    if (!Number.isFinite(quantity) || quantity <= 0) continue;
    addPart(parts, holding.dappName, quantity);
  }
  return parts;
}

/** Market data for a unit, as the market API reports it. */
export interface StakedOnlyMarket {
  decimals?: number;
  ticker?: string;
  name?: string;
  img?: string;
}

/**
 * Where a staked-only unit's metadata comes from, in the dashboard row's order: the asset row
 * `syncAssets` fetched for the staked unit (the network store), then market data, then the token
 * registry (tokenMetadataStore). Defaults read the two stores; there is no default market source.
 */
export interface StakedOnlySources {
  asset?: (unit: string) => unknown;
  market?: (unit: string) => StakedOnlyMarket | null | undefined;
  registry?: (unit: string) => { decimals?: number } | null | undefined;
}

/** The token record of a unit held only staked (none available). */
export interface StakedOnlyToken {
  quantity: number;
  unit: string;
  policy_id: string;
  name?: string;
  img?: string;
  metadata?: { name?: string; ticker?: string; decimals?: number; logo?: string };
}

function decimalsCount(value: unknown): number | undefined {
  const n = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

/**
 * The token record of a unit held only staked: nothing spendable, with the unit's metadata
 * (decimals, name, ticker, logo) from the sources the wallet already has, so every surface shows
 * whole units, not the raw on-chain quantity. The one builder the dashboard and side panel share.
 */
export function stakedOnlyToken(unit: string, sources: StakedOnlySources = {}): StakedOnlyToken {
  const assetRow = (sources.asset ?? ((u: string) => networkStore.assets?.[u]))(unit);
  const registry = (sources.registry
    ?? ((u: string) => (tokenMetadataStore.tokens as Record<string, { decimals?: number } | undefined>)?.[u]))(unit);
  const market = sources.market?.(unit) ?? undefined;
  const resolved = assetRow ? resolveAssetWithRow({ unit }, assetRow) : null;
  const own = (resolved?.metadata ?? {}) as { name?: string; ticker?: string; decimals?: unknown; logo?: string };

  const decimals = decimalsCount(own.decimals) ?? decimalsCount(market?.decimals) ?? decimalsCount(registry?.decimals);
  const ticker = own.ticker || market?.ticker || undefined;
  const fullName = own.name || market?.name || undefined;
  const metadata = Object.fromEntries(Object.entries({ name: fullName, ticker, decimals, logo: own.logo || undefined })
    .filter(([, value]) => value !== undefined)) as StakedOnlyToken['metadata'];
  const img = (resolved?.img as string | undefined) || market?.img || undefined;

  return {
    quantity: 0,
    unit,
    policy_id: unit.slice(0, 56),
    name: ticker || fullName || assetNameText(unit),
    ...(img ? { img } : {}),
    ...(Object.keys(metadata ?? {}).length > 0 ? { metadata } : {}),
  };
}
