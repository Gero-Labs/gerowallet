/**
 * The tokens (not ADA) a wallet has staked in allowlisted dApps, by unit: one part per dApp, in
 * raw on-chain quantities (deployments of the same dApp summed). The one fold every holdings surface reads, so the dashboard rows
 * (useHoldingsValuation) and the side panel's token list (listedTokens) never disagree.
 */
import type { DappStakedHoldings } from '@/chrome/dappStaked';
import type { StakedPart } from '@/shared/utils/holdingRow';
import { cip68Label } from '@/shared/utils/resolver';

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
      const same = parts.find(part => part.dappName === holding.dappName);
      if (same) same.quantity += quantity;
      else parts.push({ dappName: holding.dappName, quantity });
      byUnit.set(unit, parts);
    }
  }
  return byUnit;
}

/** The token record of a unit held only staked (none available): nothing spendable, its name decoded. */
export function stakedOnlyToken(unit: string): { quantity: number; policy_id: string; name?: string } {
  return { quantity: 0, policy_id: unit.slice(0, 56), name: assetNameText(unit) };
}
